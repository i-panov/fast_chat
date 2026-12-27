package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/internal/ids"
	"fast_chat/model"
	"fast_chat/sse"
)

// ErrChannelRemoteUnavailable reports that a remote channel could not be
// reached to resolve or subscribe to it.
var ErrChannelRemoteUnavailable = errors.New("remote channel is unavailable")

// FederatedChannelCard is the public card a remote server returns for a
// channel handle. It deliberately carries no roster.
type FederatedChannelCard struct {
	ChatID         string    `json:"chatId"`
	Name           string    `json:"name"`
	Description    string    `json:"description,omitempty"`
	EncryptionMode string    `json:"encryptionMode"`
	Username       string    `json:"username"`
	OwnerID        string    `json:"ownerId"`
	MemberCount    int       `json:"memberCount"`
	CreatedAt      time.Time `json:"createdAt"`
}

// FederatedChannelSnapshot carries the full channel state a peer needs to
// create or refresh its local replica after a subscription.
type FederatedChannelSnapshot struct {
	ChatID         string    `json:"chatId"`
	Name           string    `json:"name"`
	OwnerID        string    `json:"ownerId"`
	Description    string    `json:"description,omitempty"`
	EncryptionMode string    `json:"encryptionMode"`
	Username       string    `json:"username"`
	Members        []string  `json:"members"`
	CreatedAt      time.Time `json:"createdAt"`
}

// parseChannelHandle splits a local handle or a federated @handle@domain
// reference. The returned domain is empty for a local handle.
func (s *Service) parseChannelHandle(handle string) (string, string, error) {
	trimmed := strings.TrimSpace(handle)
	trimmed = strings.TrimPrefix(trimmed, "@")
	if trimmed == "" {
		return "", "", ErrChannelHandleInvalid
	}
	name, domain, hasDomain := strings.Cut(trimmed, "@")
	if !validHandle(name) {
		return "", "", ErrChannelHandleInvalid
	}
	if !hasDomain {
		return name, "", nil
	}
	if domain == "" || !s.validRemoteDomain(domain) {
		return "", "", ErrChannelHandleInvalid
	}
	if s.cfg != nil && domain == s.cfg.Server.Domain {
		return name, "", nil
	}

	return name, domain, nil
}

func (s *Service) validRemoteDomain(domain string) bool {
	if s.cfg != nil && domain == s.cfg.Server.Domain {
		return true
	}

	return IsValidRemoteDomainFor(domain, s.cfg != nil && s.cfg.Federation.AllowPrivateAddresses)
}

func channelSnapshot(chat *model.Chat) FederatedChannelSnapshot {
	return FederatedChannelSnapshot{
		ChatID:         chat.ID,
		Name:           chat.Name,
		OwnerID:        chat.OwnerID,
		Description:    chat.Description,
		EncryptionMode: chat.EncryptionMode,
		Username:       chat.Username,
		Members:        append([]string(nil), chat.Members...),
		CreatedAt:      chat.CreatedAt,
	}
}

func (s *Service) channelCard(chat *model.Chat) FederatedChannelCard {
	return FederatedChannelCard{
		ChatID:         chat.ID,
		Name:           chat.Name,
		Description:    chat.Description,
		EncryptionMode: chat.EncryptionMode,
		Username:       chat.Username,
		OwnerID:        chat.OwnerID,
		MemberCount:    len(chat.Members),
		CreatedAt:      chat.CreatedAt,
	}
}

// FederatedChannelCard resolves a public local channel for a peer server.
func (s *Service) FederatedChannelCard(ctx context.Context, handle string) (FederatedChannelCard, error) {
	if !validHandle(handle) {
		return FederatedChannelCard{}, ErrChannelHandleInvalid
	}
	chat, err := s.repos.Chats.GetChannelByUsername(ctx, handle)
	if err != nil || chat.Type != chatTypeChannel || chat.RemoteServer != "" {
		return FederatedChannelCard{}, ErrChatNotFound
	}

	return s.channelCard(chat), nil
}

// SubscribeFederatedChannel adds a remote server's user to a local public
// channel and returns the authoritative snapshot for its replica.
func (s *Service) SubscribeFederatedChannel(
	ctx context.Context,
	peer, handle, userID string,
) (FederatedChannelSnapshot, error) {

	if peer == "" || !UserIDBelongsToServer(userID, peer) {
		return FederatedChannelSnapshot{}, ErrFederatedMembersNotValid
	}
	if !validHandle(handle) {
		return FederatedChannelSnapshot{}, ErrChannelHandleInvalid
	}
	chat, err := s.repos.Chats.GetChannelByUsername(ctx, handle)
	if err != nil || chat.Type != chatTypeChannel || chat.RemoteServer != "" {
		return FederatedChannelSnapshot{}, ErrChatNotFound
	}
	if !IsMember(chat, userID) {
		if len(chat.Members) >= channelSubscriberLimit {
			return FederatedChannelSnapshot{}, ErrChannelFull
		}
		if _, err := s.AddChatMember(ctx, chat.ID, userID); err != nil {
			return FederatedChannelSnapshot{}, err
		}
	}
	updated, err := s.repos.Chats.GetChatE(ctx, chat.ID)
	if err != nil {
		return FederatedChannelSnapshot{}, err
	}
	if updated == nil {
		return FederatedChannelSnapshot{}, ErrChatNotFound
	}

	return channelSnapshot(updated), nil
}

// CreateFederatedChannel stores or refreshes the owner-server replica of a
// channel on a subscriber server.
func (s *Service) CreateFederatedChannel(
	ctx context.Context,
	snapshot *FederatedChannelSnapshot,
	ownerServer, localServer string,
) (ChatView, bool, error) {

	name, fullHandle, err := s.validateFederatedChannelSnapshot(ctx, snapshot, ownerServer, localServer)
	if err != nil {
		return ChatView{}, false, err
	}

	existing, err := s.repos.Chats.GetChatE(ctx, snapshot.ChatID)
	if err != nil {
		return ChatView{}, false, err
	}
	if existing != nil {
		if existing.Type != chatTypeChannel || existing.RemoteServer != ownerServer || existing.OwnerID != snapshot.OwnerID {
			return ChatView{}, false, ErrFederatedMembersNotValid
		}
		if err := s.repos.Chats.UpdateChannelMetadata(ctx, existing.ID, name, snapshot.Description, snapshot.EncryptionMode, fullHandle); err != nil {
			return ChatView{}, false, err
		}
		updated, err := s.repos.Chats.GetChatE(ctx, existing.ID)
		if err != nil {
			return ChatView{}, false, err
		}
		if updated == nil {
			return ChatView{}, false, ErrChatNotFound
		}
		if !sameMemberSet(updated.Members, snapshot.Members) {
			if !s.syncRemoteChatMembers(ctx, ownerServer, updated, &FederatedChatDTO{
				ID:      snapshot.ChatID,
				Members: snapshot.Members,
			}) {

				return ChatView{}, false, ErrFederatedChatInvalid
			}
		}
		return ChatView{}, true, nil
	}

	chat := &model.Chat{
		ID:             snapshot.ChatID,
		Type:           chatTypeChannel,
		Name:           name,
		OwnerID:        snapshot.OwnerID,
		Members:        snapshot.Members,
		Description:    snapshot.Description,
		EncryptionMode: snapshot.EncryptionMode,
		Username:       fullHandle,
		CreatedAt:      snapshot.CreatedAt,
		RemoteServer:   ownerServer,
	}
	if chat.CreatedAt.IsZero() {
		chat.CreatedAt = time.Now().UTC()
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		return ChatView{}, false, err
	}
	reloaded, err := s.repos.Chats.GetChatE(ctx, chat.ID)
	if err != nil {
		return ChatView{}, false, err
	}
	if reloaded != nil {
		chat = reloaded
	}
	s.announceRemoteChat(ctx, chat)

	return s.ChatViewFor(ctx, chat, chat.OwnerID), false, nil
}

func (s *Service) validateFederatedChannelSnapshot(
	ctx context.Context,
	snapshot *FederatedChannelSnapshot,
	ownerServer, localServer string,
) (string, string, error) {

	if snapshot == nil || snapshot.ChatID == "" || snapshot.Name == "" || snapshot.OwnerID == "" || len(snapshot.Members) == 0 {
		return "", "", ErrFederatedMembersNotValid
	}
	if !ids.ValidOpaqueID(snapshot.ChatID) {
		return "", "", ErrFederatedIDInvalid
	}
	name := strings.TrimSpace(snapshot.Name)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return "", "", ErrGroupNameInvalid
	}
	if !UserIDBelongsToServer(snapshot.OwnerID, ownerServer) || !containsMember(snapshot.Members, snapshot.OwnerID) {
		return "", "", ErrFederatedMembersNotValid
	}
	if snapshot.EncryptionMode != ChannelModeServer && snapshot.EncryptionMode != ChannelModeE2EE {
		return "", "", ErrChannelModeInvalid
	}
	if snapshot.Username != "" && !validHandle(snapshot.Username) {
		return "", "", ErrChannelHandleInvalid
	}
	local := false
	for _, memberID := range snapshot.Members {
		if !ids.ValidUserID(memberID) {
			return "", "", ErrFederatedMembersNotValid
		}
		if UserIDBelongsToServer(memberID, localServer) {
			local = true
			user, err := s.repos.Users.GetUserByIDE(ctx, memberID)
			if err != nil {
				return "", "", err
			}
			if user == nil {
				return "", "", ErrFederatedMembersNotValid
			}
		}
	}
	if !local {
		return "", "", ErrFederatedMembersNotValid
	}
	fullHandle := snapshot.Username
	if fullHandle != "" && !strings.Contains(fullHandle, "@") {
		fullHandle += "@" + ownerServer
	}

	return name, fullHandle, nil
}

// UpdateFederatedChannel applies an owner profile update to a channel
// replica.
func (s *Service) UpdateFederatedChannel(
	ctx context.Context,
	chatID, name string,
	description, username, encryptionMode *string,
) (ChatView, error) {

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if chat == nil {
		return ChatView{}, ErrChatNotFound
	}
	if chat.Type != chatTypeChannel || chat.RemoteServer == "" {
		return ChatView{}, ErrNotChannel
	}
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, ErrGroupNameInvalid
	}
	nextDescription := chat.Description
	if description != nil {
		nextDescription = strings.TrimSpace(*description)
		if utf8.RuneCountInString(nextDescription) > channelDescriptionMaxLen {
			return ChatView{}, ErrChannelDescriptionInvalid
		}
	}
	nextMode := chat.EncryptionMode
	if encryptionMode != nil {
		if *encryptionMode != ChannelModeServer && *encryptionMode != ChannelModeE2EE {
			return ChatView{}, ErrChannelModeInvalid
		}
		nextMode = *encryptionMode
	}
	nextUsername := chat.Username
	if username != nil {
		trimmed := strings.TrimSpace(*username)
		if trimmed != "" && !strings.Contains(trimmed, "@") {
			trimmed += "@" + chat.RemoteServer
		}
		if trimmed != "" && !validFederatedChannelUsername(trimmed) {
			return ChatView{}, ErrChannelHandleInvalid
		}
		nextUsername = trimmed
	}
	if err := s.repos.Chats.UpdateChannelMetadata(ctx, chatID, name, nextDescription, nextMode, nextUsername); err != nil {
		return ChatView{}, err
	}
	updated, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if updated == nil {
		return ChatView{}, ErrChatNotFound
	}
	view := s.ChatViewFor(ctx, updated, updated.OwnerID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: eventView})
	}

	return view, nil
}

// GetChannelByHandle resolves a local public channel, a subscribed replica,
// or a remote channel card addressed as handle@domain.
func (s *Service) GetChannelByHandle(ctx context.Context, viewerID, handle string) (ChatView, error) {
	name, domain, err := s.parseChannelHandle(handle)
	if err != nil {
		return ChatView{}, err
	}
	if domain == "" {
		chat, err := s.repos.Chats.GetChannelByUsername(ctx, name)
		if err != nil {
			return ChatView{}, ErrChatNotFound
		}
		return s.channelViewForHandle(ctx, chat, viewerID), nil
	}
	fullHandle := name + "@" + domain
	if chat, err := s.repos.Chats.GetChannelByUsername(ctx, fullHandle); err == nil {
		return s.channelViewForHandle(ctx, chat, viewerID), nil
	}
	if s.fed == nil {
		return ChatView{}, ErrChannelRemoteUnavailable
	}
	if viewerID != "" && !s.allowChannelSearch(viewerID) {
		return ChatView{}, ErrChannelRemoteUnavailable
	}
	urlStr := s.fed.URL(domain, federation.Path("channels", "by-handle", name))
	data, err := s.fed.Request(ctx, http.MethodGet, urlStr, nil)
	if err != nil {
		if statusErr, ok := errors.AsType[*federation.StatusError](err); ok && statusErr.Status == http.StatusNotFound {
			return ChatView{}, ErrChatNotFound
		}
		return ChatView{}, fmt.Errorf("%w: %w", ErrChannelRemoteUnavailable, err)
	}
	var out struct {
		Channel FederatedChannelCard `json:"channel"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return ChatView{}, ErrChannelRemoteUnavailable
	}
	card := out.Channel
	if card.ChatID == "" || card.Name == "" || card.OwnerID == "" {
		return ChatView{}, ErrChannelRemoteUnavailable
	}

	return ChatView{
		ID:             card.ChatID,
		Type:           chatTypeChannel,
		Name:           card.Name,
		OwnerID:        card.OwnerID,
		Description:    card.Description,
		EncryptionMode: card.EncryptionMode,
		Username:       fullHandle,
		CreatedAt:      card.CreatedAt,
		HostedRemotely: true,
	}, nil
}

func (s *Service) channelViewForHandle(ctx context.Context, chat *model.Chat, viewerID string) ChatView {
	view := s.ChatViewFor(ctx, chat, viewerID)
	if view.MyRole == "" {
		view.Members = nil
	}

	return view
}

// SubscribeChannelByHandle subscribes the local user to a public channel,
// locally or on its owner server.
func (s *Service) SubscribeChannelByHandle(ctx context.Context, userID, handle string) (ChatView, error) {
	name, domain, err := s.parseChannelHandle(handle)
	if err != nil {
		return ChatView{}, err
	}
	if domain == "" {
		chat, err := s.repos.Chats.GetChannelByUsername(ctx, name)
		if err != nil || chat.Type != chatTypeChannel || chat.RemoteServer != "" {
			return ChatView{}, ErrChatNotFound
		}
		if IsMember(chat, userID) {
			return s.ChatViewFor(ctx, chat, userID), nil
		}
		if len(chat.Members) >= channelSubscriberLimit {
			return ChatView{}, ErrChannelFull
		}
		if _, err := s.AddChatMember(ctx, chat.ID, userID); err != nil {
			return ChatView{}, err
		}
		updated, err := s.repos.Chats.GetChatE(ctx, chat.ID)
		if err != nil {
			return ChatView{}, err
		}
		if updated == nil {
			return ChatView{}, ErrChatNotFound
		}

		return s.ChatViewFor(ctx, updated, userID), nil
	}
	return s.subscribeRemoteChannel(ctx, userID, name, domain)
}

func (s *Service) subscribeRemoteChannel(
	ctx context.Context,
	userID, name, domain string,
) (ChatView, error) {

	if s.fed == nil {
		return ChatView{}, ErrChannelRemoteUnavailable
	}
	urlStr := s.fed.URL(domain, federation.Path("channels", "subscribe"))
	data, err := s.fed.Request(ctx, http.MethodPost, urlStr, map[string]any{
		"handle":  name,
		keyUserID: userID,
	})
	if err != nil {
		if statusErr, ok := errors.AsType[*federation.StatusError](err); ok {
			switch statusErr.Status {
			case http.StatusNotFound:
				return ChatView{}, ErrChatNotFound
			case http.StatusConflict:
				return ChatView{}, ErrChannelFull
			}
		}
		return ChatView{}, fmt.Errorf("%w: %w", ErrChannelRemoteUnavailable, err)
	}
	var out struct {
		Channel FederatedChannelSnapshot `json:"channel"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return ChatView{}, ErrChannelRemoteUnavailable
	}
	snapshot := out.Channel
	if !containsMember(snapshot.Members, userID) {
		return ChatView{}, ErrChannelRemoteUnavailable
	}
	if _, _, err := s.CreateFederatedChannel(ctx, &snapshot, domain, s.ServerDomain()); err != nil {
		return ChatView{}, err
	}
	chat, err := s.repos.Chats.GetChatE(ctx, snapshot.ChatID)
	if err != nil {
		return ChatView{}, err
	}
	if chat == nil {
		return ChatView{}, ErrChatNotFound
	}

	return s.ChatViewFor(ctx, chat, userID), nil
}
