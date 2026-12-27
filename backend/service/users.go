package service

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

const (
	// MaxDisplayNameRunes bounds a profile or bot display name. The name is
	// copied into every chat list and message author line, so it must stay
	// short.
	MaxDisplayNameRunes = 64
	// eventUserUpdated announces a profile change to everyone who shares a
	// chat with the account, so other clients drop their cached name.
	eventUserUpdated = "user_updated"
)

// ErrDisplayNameInvalid reports a display name that breaks the profile rule:
// empty, overlong, or carrying characters that would corrupt the author line.
var ErrDisplayNameInvalid = errors.New("display name must be 1-64 characters without control characters")

// normalizeDisplayName trims and validates a display name. The username is
// never derived from it, so trimming is the only normalisation applied.
func normalizeDisplayName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > MaxDisplayNameRunes {
		return "", ErrDisplayNameInvalid
	}
	for _, r := range name {
		if forbiddenDisplayRune(r) {
			return "", ErrDisplayNameInvalid
		}
	}

	return name, nil
}

// forbiddenDisplayRune reports characters that would break the author line or
// fake another identity: control codes (a newline can inject a whole fake
// system line into a bubble) and the bidi overrides that reorder the
// surrounding text.
func forbiddenDisplayRune(r rune) bool {
	switch {
	case r < 0x20, r == 0x7f:
		return true
	case r >= 0x202a && r <= 0x202e:
		return true
	case r >= 0x2066 && r <= 0x2069:
		return true
	}

	return false
}

// UpdateDisplayName changes the profile name of an account and notifies the
// people who share a chat with it.
func (s *Service) UpdateDisplayName(ctx context.Context, userID, name string) (model.PublicUser, error) {
	name, err := normalizeDisplayName(name)
	if err != nil {
		return model.PublicUser{}, err
	}

	user, err := s.repos.Users.GetUserByIDE(ctx, userID)
	if err != nil {
		return model.PublicUser{}, err
	}
	if user == nil {
		return model.PublicUser{}, ErrUserNotFound
	}
	// A rename to the value already stored would still fan an SSE event out
	// to every co-member, and each of them rewrites its cached chats on that
	// event. Cheap request, expensive fan-out: skip it.
	if user.DisplayName == name {
		public := user.Public()
		public.Online = s.repos.Presence.IsOnline(userID)

		return public, nil
	}

	if err := s.repos.Users.UpdateUserDisplayName(ctx, userID, name); err != nil {
		if errors.Is(err, store.ErrUserNotFound) {
			return model.PublicUser{}, ErrUserNotFound
		}

		return model.PublicUser{}, err
	}

	user, err = s.repos.Users.GetUserByIDE(ctx, userID)
	if err != nil {
		return model.PublicUser{}, err
	}
	if user == nil {
		return model.PublicUser{}, ErrUserNotFound
	}

	s.publishUserUpdate(ctx, user)

	return user.Public(), nil
}

// publishUserUpdate fans the new profile out to the account itself and to
// every member of every chat it takes part in. The list is deduplicated and
// ordered, so a client in several shared chats receives the event once.
func (s *Service) publishUserUpdate(ctx context.Context, user *model.User) {
	public := user.Public()
	// The row carries no presence: Online is a live in-memory fact. Sending
	// the stored false would tell every client the user just went offline.
	public.Online = s.repos.Presence.IsOnline(user.ID)
	recipients := []string{user.ID}
	seen := map[string]struct{}{user.ID: {}}

	for _, chat := range s.repos.Users.GetUserChats(ctx, user.ID) {
		for _, memberID := range chat.Members {
			if _, ok := seen[memberID]; ok {
				continue
			}
			seen[memberID] = struct{}{}
			recipients = append(recipients, memberID)
		}
	}

	for _, memberID := range recipients {
		s.sendEvent(memberID, sse.Event{Event: eventUserUpdated, Data: public})
	}
}
