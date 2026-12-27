package service

import (
	"context"
	"errors"
	"strings"

	"fast_chat/model"
	"fast_chat/store"
)

type CreatedBot struct {
	Bot      *model.Bot
	User     *model.User
	Username string
	Token    string
}

// CreateBot creates the bot user row and its bot profile. The caller (root
// bot or management endpoint) is the owner; the plaintext token is returned
// once and is never stored.
func (s *Service) CreateBot(ctx context.Context, ownerID, username, displayName string) (*CreatedBot, error) {
	if ownerID == "" {
		return nil, ErrBotOwnerRequired
	}
	username, ok := ParseBotUsername(username)
	if !ok {
		return nil, ErrBotUsernameInvalid
	}
	if username == MasterBotUsername || username == legacyMasterBotUsername {
		return nil, ErrBotUsernameReserved
	}
	owner, err := s.repos.Users.GetUserByIDE(ctx, ownerID)
	if err != nil {
		return nil, err
	}
	if owner == nil {
		return nil, ErrUserNotFound
	}
	count, err := s.repos.Bots.CountBotsByOwnerE(ctx, ownerID)
	if err != nil {
		return nil, err
	}
	if count >= MaxBotsPerOwner {
		return nil, ErrBotQuotaExceeded
	}
	existing, err := s.repos.Users.GetUserByIDE(ctx, username+":"+s.ServerDomain())
	if err != nil {
		return nil, err
	}
	if existing != nil {
		return nil, ErrBotUsernameTaken
	}
	displayName = strings.TrimSpace(displayName)
	if displayName == "" {
		displayName = username
	}
	displayName, err = normalizeDisplayName(displayName)
	if err != nil {
		return nil, ErrBotDisplayNameInvalid
	}
	userID := username + ":" + s.ServerDomain()
	user := &model.User{
		ID:          userID,
		Email:       "bot+" + userID + "@bots.local",
		Username:    username,
		DisplayName: displayName,
		IsBot:       true,
	}
	token, hash, prefix := newBotToken()
	bot := &model.Bot{
		UserID: userID, OwnerID: ownerID,
		TokenHash: hash, TokenPrefix: prefix,
		EncryptionMode: EncryptionModeServer, IsActive: true,
	}
	// One transaction: a failure between the two inserts must not leave a
	// bot-shaped users row that occupies the username forever.
	if err := s.repos.Bots.CreateBotAccount(ctx, user, bot); err != nil {
		if errors.Is(err, store.ErrBotQuotaExceeded) {
			return nil, ErrBotQuotaExceeded
		}
		if strings.Contains(err.Error(), "UNIQUE constraint failed") {
			return nil, ErrBotUsernameTaken
		}
		// A database or CSPRNG failure is not "the username is taken": keep
		// the real cause instead of sending the user to pick another name.
		return nil, err
	}
	return &CreatedBot{Bot: bot, User: user, Username: username, Token: token}, nil
}

func (s *Service) RotateBotToken(ctx context.Context, ownerID, username string) (string, error) {
	username, ok := ParseBotUsername(username)
	if !ok {
		return "", ErrBotUsernameInvalid
	}
	bot, err := s.repos.Bots.GetBotE(ctx, username+":"+s.ServerDomain())
	if err != nil {
		return "", err
	}
	if bot == nil || bot.OwnerID != ownerID {
		return "", ErrBotNotActive
	}
	token, hash, prefix := newBotToken()
	if err := s.repos.Bots.UpdateBotToken(ctx, bot.UserID, hash, prefix); err != nil {
		return "", err
	}
	return token, nil
}

// SetBotDisplayName lets a running bot name itself. Only bots may call it:
// the display name of a human account is changed through the profile
// endpoint.
func (s *Service) SetBotDisplayName(ctx context.Context, botUserID, name string) error {
	user, err := s.repos.Users.GetUserByIDE(ctx, botUserID)
	if err != nil {
		return err
	}
	if user == nil {
		return ErrUserNotFound
	}
	if !user.IsBot {
		return ErrBotIdentityRequired
	}
	bot, err := s.repos.Bots.GetBotE(ctx, botUserID)
	if err != nil {
		return err
	}
	if bot == nil {
		return ErrBotNotActive
	}

	name, err = normalizeDisplayName(name)
	if err != nil {
		return ErrBotDisplayNameInvalid
	}
	// A bot reconnects and re-sends its name on every start. Writing the same
	// value again would broadcast a pointless rename to every chat.
	if user.DisplayName == name {
		return nil
	}

	if err := s.repos.Users.UpdateUserDisplayName(ctx, botUserID, name); err != nil {
		if errors.Is(err, store.ErrUserNotFound) {
			return ErrUserNotFound
		}

		return err
	}

	user.DisplayName = name
	// The bot's chats are the only places the name is rendered, and every
	// other chat it could ever join is impossible by design (bots are 1-1).
	s.publishUserUpdate(ctx, user)

	return nil
}

// DeleteOwnedBot soft-deletes a bot owned by the caller. Chats and history
// survive: other participants keep reading them, and the bot user row stays
// as their author. The root bot can never be deleted.
func (s *Service) DeleteOwnedBot(ctx context.Context, ownerID, username string) error {
	username, ok := ParseBotUsername(username)
	if !ok {
		return ErrBotUsernameInvalid
	}

	bot, err := s.repos.Bots.GetBotE(ctx, username+":"+s.ServerDomain())
	if err != nil {
		return err
	}
	if bot == nil || bot.IsMaster || bot.OwnerID != ownerID {
		return ErrBotNotActive
	}

	// Deleting a bot frees its chats but not its quota slot or its username,
	// so moderation must be able to see who retired what: the audit row is
	// written in the same transaction as the soft delete.
	audit := auditEntry(ctx, ownerID, "bot.deleted", "bot", bot.UserID, "")

	if err := s.repos.Bots.SoftDeleteBot(ctx, bot.UserID, audit); err != nil {
		if errors.Is(err, store.ErrBotNotFound) {
			return ErrBotNotActive
		}

		return err
	}

	return nil
}

type BotManagedView struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName,omitempty"`
	IsActive    bool   `json:"isActive"`
	IsMaster    bool   `json:"isMaster"`
}

func (s *Service) ListOwnedBots(ctx context.Context, ownerID string) ([]BotManagedView, error) {
	bots, err := s.repos.Bots.ListBotsByOwner(ctx, ownerID)
	if err != nil {
		return nil, err
	}
	out := make([]BotManagedView, 0, len(bots))
	for idx := range bots {
		user, err := s.repos.Users.GetUserByIDE(ctx, bots[idx].UserID)
		if err != nil {
			return nil, err
		}
		if user == nil {
			continue
		}
		out = append(out, BotManagedView{
			ID: user.ID, Username: user.Username, DisplayName: user.DisplayName,
			IsActive: bots[idx].IsActive, IsMaster: bots[idx].IsMaster,
		})
	}
	return out, nil
}
