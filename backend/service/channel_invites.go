package service

import (
	"context"
	"errors"
	"slices"
	"time"

	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// InvitePreview is what a user sees before joining.
type InvitePreview struct {
	Token       string     `json:"token"`
	ChatID      string     `json:"chatId"`
	Name        string     `json:"name"`
	Description string     `json:"description,omitempty"`
	AvatarURL   string     `json:"avatarUrl,omitempty"`
	MemberCount int        `json:"memberCount"`
	ExpiresAt   *time.Time `json:"expiresAt,omitempty"`
}

// CreateInvite validates the channel and the actor, then mints an invite.
func (s *Service) CreateInvite(
	ctx context.Context,
	actorID, chatID string,
	expiresIn *time.Duration,
	maxUses *int,
) (*model.ChatInvite, error) {

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}
	if chat.Type != chatTypeChannel {
		return nil, ErrNotChannel
	}
	if !CanManage(chat, actorID) {
		return nil, ErrChannelRoleForbidden
	}

	if expiresIn != nil && *expiresIn <= 0 {
		return nil, ErrInviteInvalid
	}
	if maxUses != nil && *maxUses < 0 {
		return nil, ErrInviteInvalid
	}

	var expiresAt *time.Time
	if expiresIn != nil {
		t := time.Now().UTC().Add(*expiresIn)
		expiresAt = &t
	}

	invite, err := s.repos.Invites.CreateInvite(ctx, chatID, actorID, expiresAt, maxUses)
	if err != nil {
		return nil, err
	}

	return invite, nil
}

// ListInvites returns a channel's invites. Only managers may list them.
func (s *Service) ListInvites(ctx context.Context, actorID, chatID string) ([]model.ChatInvite, error) {
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}
	if chat.Type != chatTypeChannel {
		return nil, ErrNotChannel
	}
	if !CanManage(chat, actorID) {
		return nil, ErrChannelRoleForbidden
	}

	return s.repos.Invites.ListInvites(ctx, chatID)
}

// RevokeInvite disables an invite. Only managers may revoke.
func (s *Service) RevokeInvite(ctx context.Context, actorID, token string) error {
	invite, err := s.repos.Invites.GetInviteE(ctx, token)
	if err != nil {
		return err
	}
	if invite == nil {
		return store.ErrInviteNotFound
	}

	chat, err := s.repos.Chats.GetChatE(ctx, invite.ChatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}
	if !CanManage(chat, actorID) {
		return ErrChannelRoleForbidden
	}

	return s.repos.Invites.RevokeInvite(ctx, token)
}

// PreviewInvite returns the public card for a token without joining.
func (s *Service) PreviewInvite(ctx context.Context, token string) (InvitePreview, error) {
	invite, err := s.repos.Invites.GetInviteE(ctx, token)
	if err != nil {
		return InvitePreview{}, err
	}
	if invite == nil {
		return InvitePreview{}, store.ErrInviteNotFound
	}

	chat, err := s.repos.Chats.GetChatE(ctx, invite.ChatID)
	if err != nil {
		return InvitePreview{}, err
	}
	if chat == nil {
		return InvitePreview{}, ErrChatNotFound
	}

	if invite.RevokedAt != nil {
		return InvitePreview{}, store.ErrInviteRevoked
	}
	if invite.ExpiresAt != nil && time.Now().UTC().After(*invite.ExpiresAt) {
		return InvitePreview{}, store.ErrInviteExpired
	}
	if invite.MaxUses != nil && invite.Uses >= *invite.MaxUses {
		return InvitePreview{}, store.ErrInviteExhausted
	}

	view := s.ChatViewFor(ctx, chat, "")
	preview := InvitePreview{
		Token:       token,
		ChatID:      chat.ID,
		Name:        chat.Name,
		Description: chat.Description,
		MemberCount: len(chat.Members),
		ExpiresAt:   invite.ExpiresAt,
	}
	if view.AvatarURL != "" {
		preview.AvatarURL = view.AvatarURL
	}

	return preview, nil
}

// JoinInvite adds the user as a subscriber and returns the chat view.
func (s *Service) JoinInvite(ctx context.Context, userID, token string) (ChatView, error) {
	invite, err := s.repos.Invites.GetInviteE(ctx, token)
	if err != nil {
		return ChatView{}, err
	}
	if invite == nil {
		return ChatView{}, store.ErrInviteNotFound
	}

	chat, err := s.repos.Chats.GetChatE(ctx, invite.ChatID)
	if err != nil {
		return ChatView{}, err
	}
	if chat == nil {
		return ChatView{}, ErrChatNotFound
	}
	if chat.Type != chatTypeChannel {
		return ChatView{}, ErrNotChannel
	}

	// Membership wins over the state of the link: someone who is already in
	// the channel lands in it even when the invite is used up or revoked,
	// and the dead link must not report an error for them.
	if slices.Contains(chat.Members, userID) {
		return s.ChatViewFor(ctx, chat, userID), nil
	}

	if invite.RevokedAt != nil {
		return ChatView{}, store.ErrInviteRevoked
	}
	if invite.ExpiresAt != nil && time.Now().UTC().After(*invite.ExpiresAt) {
		return ChatView{}, store.ErrInviteExpired
	}
	if invite.MaxUses != nil && invite.Uses >= *invite.MaxUses {
		return ChatView{}, store.ErrInviteExhausted
	}

	// Validation, block check, member cap, invite use and membership insert
	// are one transaction: a failure can no longer consume the invite or leave
	// a subscriber untracked.
	if _, err := s.repos.Invites.AcceptInvite(ctx, token, userID, channelSubscriberLimit); err != nil {
		switch {
		case errors.Is(err, store.ErrInviteUserBlocked):
			return ChatView{}, ErrUserBlocked
		case errors.Is(err, store.ErrTooManyMembers):
			return ChatView{}, ErrChannelFull
		default:
			return ChatView{}, err
		}
	}

	updated, err := s.repos.Chats.GetChatE(ctx, invite.ChatID)
	if err != nil {
		return ChatView{}, err
	}
	if updated == nil {
		return ChatView{}, ErrChatNotFound
	}

	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatCreated, Data: eventView})
	}

	return s.ChatViewFor(ctx, updated, userID), nil
}
