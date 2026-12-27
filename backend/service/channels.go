package service

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/sse"
	"fast_chat/store"
)

// Channel encryption modes. A public channel is plaintext by design: its posts
// are meant to be readable by anyone who joins, so E2EE would only hide them
// from the server while every subscriber could still read them. A private
// channel keeps the regular E2EE path.
const (
	ChannelModeServer = "server"
	ChannelModeE2EE   = "e2ee"
)

const (
	channelDescriptionMaxLen = 255
	channelSubscriberLimit   = 500
)

var (
	ErrChannelNameInvalid        = errors.New("channel name must be 1-60 characters")
	ErrChannelDescriptionInvalid = errors.New("channel description must be at most 255 characters")
	ErrChannelModeInvalid        = errors.New("channel encryption mode must be server or e2ee")
	ErrChannelPlaintextRequired  = errors.New("public channel posts must be plaintext")
	ErrChannelRoleInvalid        = errors.New("role must be admin or subscriber")
	ErrChannelRoleForbidden      = errors.New("only the channel owner can change roles")
	ErrChannelFull               = errors.New("channel has reached its subscriber limit")
	ErrNotChannel                = errors.New("not a channel")
	ErrChannelOwnerImmutable     = errors.New("the channel owner's role cannot be changed")
	ErrInviteInvalid             = errors.New("invite expiry and max-uses must be positive")
	ErrChannelHandleInvalid      = errors.New("channel handle must be 3-32 lowercase letters, digits or underscores")
	ErrHandleTaken               = errors.New("handle is already taken")
)

// CreateChannel validates and creates a channel owned by ownerID. Subscribers
// join later through an invite or the public handle, so creation only seats the
// owner as the first admin.
func (s *Service) CreateChannel(
	ctx context.Context,
	ownerID, name, description, encryptionMode, username string,
) (ChatView, error) {

	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, ErrChannelNameInvalid
	}

	description = strings.TrimSpace(description)
	if utf8.RuneCountInString(description) > channelDescriptionMaxLen {
		return ChatView{}, ErrChannelDescriptionInvalid
	}

	username = strings.TrimSpace(username)
	if username != "" {
		if !validHandle(username) {
			return ChatView{}, ErrChannelHandleInvalid
		}
		reserved, err := s.channelHandleReserved(ctx, username, "")
		if err != nil {
			return ChatView{}, err
		}
		if reserved {
			return ChatView{}, ErrHandleTaken
		}
	}

	if encryptionMode != ChannelModeServer && encryptionMode != ChannelModeE2EE {
		return ChatView{}, ErrChannelModeInvalid
	}

	chat, err := s.repos.Chats.CreateChannel(ctx, name, ownerID, description, encryptionMode, username)
	if err != nil {
		if errors.Is(err, store.ErrHandleTaken) {
			return ChatView{}, ErrHandleTaken
		}
		return ChatView{}, err
	}

	view := s.ChatViewFor(ctx, chat, ownerID)
	s.sendEvent(ownerID, sse.Event{Event: eventChatCreated, Data: s.EnrichChat(ctx, chat)})

	return view, nil
}

// SetMemberRole promotes a subscriber to admin or demotes an admin back to
// subscriber. Only the channel owner may do it, and the owner's own role is
// immutable: handing the channel over is a separate operation.
func (s *Service) SetMemberRole(ctx context.Context, chatID, actorID, targetID, role string) (ChatView, error) {
	if role != store.RoleAdmin && role != store.RoleSubscriber {
		return ChatView{}, ErrChannelRoleInvalid
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if chat == nil {
		return ChatView{}, ErrChatNotFound
	}
	if chat.Type != chatTypeChannel {
		return ChatView{}, ErrNotChannel
	}
	if !CanManageAdmins(chat, actorID) {
		return ChatView{}, ErrChannelRoleForbidden
	}
	if targetID == chat.OwnerID {
		return ChatView{}, ErrChannelOwnerImmutable
	}
	if !IsMember(chat, targetID) {
		return ChatView{}, store.ErrNotMember
	}

	if err := s.repos.Chats.SetMemberRole(ctx, chatID, targetID, role); err != nil {
		return ChatView{}, err
	}
	if role == store.RoleSubscriber {
		s.demoteOwnedChannelBots(ctx, chat, targetID)
		if chat.EncryptionMode == ChannelModeE2EE && RoleOf(chat, targetID) == store.RoleAdmin {
			if err := s.repos.Chats.SetChannelKeyRotationRequired(ctx, chatID, true); err != nil {
				log().Warn("failed to mark channel key rotation required", "chatID", chatID, "err", err)
			}
		}
	}

	// Refresh the projection so the returned view carries the new role.
	updated, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if updated == nil {
		return ChatView{}, ErrChatNotFound
	}

	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: eventView})
	}

	return s.ChatViewFor(ctx, updated, actorID), nil
}

// validHandle checks the shape of a channel handle. Mirrors the nickname rules
// so a handle can be typed and searched the same way a nick is.
func validHandle(h string) bool {
	if utf8.RuneCountInString(h) < 3 || utf8.RuneCountInString(h) > 32 {
		return false
	}
	for i, r := range h {
		ok := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_'
		if i == 0 && (r >= '0' && r <= '9') {
			ok = false
		}
		if !ok {
			return false
		}
	}
	return true
}

// ChannelSubscriberKeys is the device-key bundle of one subscriber.
type ChannelSubscriberKeys struct {
	UserID string      `json:"userId"`
	Keys   []DeviceKey `json:"keys"`
}

// ListBotChannels returns the channels where botID is an admin.
func (s *Service) ListBotChannels(ctx context.Context, botID string) []ChatView {
	var out []ChatView
	for _, c := range s.repos.Users.GetUserChats(ctx, botID) {
		chat, err := s.repos.Chats.GetChatE(ctx, c.ID)
		if err != nil {
			log().Warn("failed to load bot channel", "chatID", c.ID, "err", err)

			continue
		}
		if chat == nil || chat.Type != chatTypeChannel {
			continue
		}
		if chat.Roles[botID] != store.RoleAdmin && chat.Roles[botID] != store.RoleOwner {
			continue
		}
		out = append(out, s.ChatViewFor(ctx, chat, botID))
	}

	return out
}

// ChannelSubscriberDeviceKeys returns the public keys of every subscriber of a
// channel. The bot uses them to seal an encrypted post. Only the channel's
// admins may call it.
func (s *Service) ChannelSubscriberDeviceKeys(ctx context.Context, botID, chatID string) ([]ChannelSubscriberKeys, error) {
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil || chat.Type != chatTypeChannel {
		return nil, ErrNotChannel
	}
	if chat.Roles[botID] != store.RoleAdmin && chat.Roles[botID] != store.RoleOwner {
		return nil, ErrChannelRoleForbidden
	}

	out := make([]ChannelSubscriberKeys, 0, len(chat.Members))
	for _, memberID := range chat.Members {
		keys, err := s.ListUserDeviceKeys(ctx, memberID)
		if err != nil {
			continue
		}
		out = append(out, ChannelSubscriberKeys{UserID: memberID, Keys: keys})
	}

	return out, nil
}

// UpdateChannelProfile changes the description and the public handle. Only the
// owner and admins may edit it; the handle keeps the shared namespace with
// user nicknames.
func (s *Service) UpdateChannelProfile(
	ctx context.Context,
	actorID, chatID string,
	description, username *string,
) (ChatView, error) {

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if chat == nil {
		return ChatView{}, ErrChatNotFound
	}
	if chat.Type != chatTypeChannel {
		return ChatView{}, ErrNotChannel
	}
	if !CanManage(chat, actorID) {
		return ChatView{}, ErrChannelRoleForbidden
	}

	if description != nil {
		trimmed := strings.TrimSpace(*description)
		if utf8.RuneCountInString(trimmed) > channelDescriptionMaxLen {
			return ChatView{}, ErrChannelDescriptionInvalid
		}

		description = &trimmed
	}

	if username != nil {
		trimmed, err := s.validateChannelHandle(ctx, chatID, chat.Username, *username)
		if err != nil {
			return ChatView{}, err
		}

		username = &trimmed
	}

	if err := s.repos.Chats.UpdateChannelProfile(ctx, chatID, description, username); err != nil {
		if errors.Is(err, store.ErrHandleTaken) {
			return ChatView{}, ErrHandleTaken
		}
		return ChatView{}, err
	}

	if username != nil && chat.Username != *username {
		if chat.Username != "" {
			if err := s.repos.Invites.ReserveChannelHandle(ctx, chat.Username, chatID, time.Now().UTC()); err != nil {
				return ChatView{}, err
			}
		}
		if *username != "" {
			if err := s.repos.Invites.DeleteChannelHandleReservation(ctx, *username); err != nil {
				return ChatView{}, err
			}
		}
	}

	updated, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if updated == nil {
		return ChatView{}, ErrChatNotFound
	}

	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: eventView})
	}
	if updated.RemoteServer == "" && s.fed != nil {
		path := federation.Path("groups", updated.ID)
		body := map[string]any{
			groupNameField: updated.Name,
			keyDescription: updated.Description,
			keyUsername:    updated.Username,
		}
		for _, domain := range s.RelayDomains(updated) {
			s.queueFederation(ctx, domain, "PATCH", path, body)
		}
	}

	return s.ChatViewFor(ctx, updated, actorID), nil
}

// validateChannelHandle trims and checks a new handle against the shared
// namespace. current is the handle the channel already carries: re-saving it
// must not collide with itself.
func (s *Service) validateChannelHandle(ctx context.Context, chatID, current, next string) (string, error) {
	trimmed := strings.TrimSpace(next)
	if trimmed == "" {
		return "", nil
	}
	if !validHandle(trimmed) {
		return "", ErrChannelHandleInvalid
	}
	if trimmed == current {
		return trimmed, nil
	}
	reserved, err := s.channelHandleReserved(ctx, trimmed, chatID)
	if err != nil {
		return "", err
	}
	if reserved {
		return "", ErrHandleTaken
	}

	return trimmed, nil
}
