package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"fast_chat/config"
	"fast_chat/model"
)

const serverSettingsCacheTTL = 2 * time.Second

// messageTTLValues is the effective pair of message action windows in
// seconds. The encoding follows the message API: -1 forbids the action, 0
// means no limit, positive is the window length.
type messageTTLValues struct {
	EditTTL   int
	DeleteTTL int
}

// MessageTTLs is the effective message action configuration returned to the
// transport and the public /api/config endpoint.
type MessageTTLs struct {
	EditTTL   int `json:"messageEditTTL"`   //nolint:tagliatelle // wire format fixed by the frontend
	DeleteTTL int `json:"messageDeleteTTL"` //nolint:tagliatelle // wire format fixed by the frontend
}

// AdminServerSettings is the administrator-facing view of the settings.
type AdminServerSettings struct {
	MessageEditTTL   int        `json:"messageEditTTL"`   //nolint:tagliatelle // wire format fixed by the frontend
	MessageDeleteTTL int        `json:"messageDeleteTTL"` //nolint:tagliatelle // wire format fixed by the frontend
	UpdatedAt        *time.Time `json:"updatedAt,omitempty"`
	UpdatedBy        string     `json:"updatedBy,omitempty"`
}

var ErrAdminSettingsInvalid = errors.New("invalid message settings")

func invalidMessageTTLError() error {
	return fmt.Errorf("%w: message TTL must be -1, 0, or 1..%d seconds", ErrAdminSettingsInvalid, config.MaxMessageTTLSeconds)
}

func configuredMessageTTLs(svc *Service) messageTTLValues {
	if svc.cfg == nil {
		return messageTTLValues{
			EditTTL:   config.DefaultMessageEditTTL,
			DeleteTTL: config.DefaultMessageDeleteTTL,
		}
	}

	return messageTTLValues{EditTTL: svc.cfg.MessageEditTTL, DeleteTTL: svc.cfg.MessageDeleteTTL}
}

func applyServerSettings(cfg messageTTLValues, settings *model.ServerSettings) messageTTLValues {
	if settings == nil {
		return cfg
	}
	if settings.MessageEditTTL != nil {
		cfg.EditTTL = *settings.MessageEditTTL
	}
	if settings.MessageDeleteTTL != nil {
		cfg.DeleteTTL = *settings.MessageDeleteTTL
	}

	return cfg
}

// EffectiveMessageTTLs resolves the edit/delete windows in the documented
// order: the database override wins, then the YAML config, then the built-in
// defaults already applied by config.Load. A storage failure falls back to
// the configured values so a broken settings row cannot lock users out of
// basic message actions.
func (s *Service) EffectiveMessageTTLs(ctx context.Context) MessageTTLs {
	now := time.Now()
	s.messageSettingsMu.RLock()
	if s.messageSettings != nil && now.Sub(s.messageSettingsAt) < serverSettingsCacheTTL {
		cached := *s.messageSettings
		s.messageSettingsMu.RUnlock()
		return MessageTTLs(cached)
	}
	s.messageSettingsMu.RUnlock()

	values := configuredMessageTTLs(s)
	row, err := s.repos.Admin.GetServerSettings(ctx)
	if err != nil {
		log().Warn("failed to read server settings, using configured message TTLs", "err", err)
		return MessageTTLs(values)
	}
	values = applyServerSettings(values, row)

	s.messageSettingsMu.Lock()
	s.messageSettings = &values
	s.messageSettingsAt = time.Now()
	s.messageSettingsMu.Unlock()

	return MessageTTLs(values)
}

// AdminGetServerSettings returns the effective settings plus the change
// metadata for the admin settings screen.
func (s *Service) AdminGetServerSettings(ctx context.Context, actorID string) (AdminServerSettings, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return AdminServerSettings{}, err
	}

	values := configuredMessageTTLs(s)
	row, err := s.repos.Admin.GetServerSettings(ctx)
	if err != nil {
		return AdminServerSettings{}, err
	}
	values = applyServerSettings(values, row)

	out := AdminServerSettings{MessageEditTTL: values.EditTTL, MessageDeleteTTL: values.DeleteTTL}
	if row != nil {
		updatedAt := row.UpdatedAt
		out.UpdatedAt = &updatedAt
		out.UpdatedBy = row.UpdatedBy
	}

	return out, nil
}

// AdminSetServerSettings stores both windows atomically (admin only, audited).
// The cache is updated immediately so the next message action and the next
// /api/config request see the new values without waiting for the TTL.
func (s *Service) AdminSetServerSettings(ctx context.Context, actorID string, editTTL, deleteTTL int) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}
	if !config.ValidMessageTTL(editTTL) || !config.ValidMessageTTL(deleteTTL) {
		return invalidMessageTTLError()
	}

	now := time.Now().UTC()
	settings := model.ServerSettings{
		ID:               model.ServerSettingsID,
		MessageEditTTL:   &editTTL,
		MessageDeleteTTL: &deleteTTL,
		UpdatedAt:        now,
		UpdatedBy:        actorID,
	}
	entry := auditEntry(ctx, actorID, "settings.update", "settings", "message_ttl",
		fmt.Sprintf("edit=%d delete=%d", editTTL, deleteTTL))
	if err := s.repos.Admin.SetServerSettings(ctx, settings, entry); err != nil {
		return err
	}

	values := messageTTLValues{EditTTL: editTTL, DeleteTTL: deleteTTL}
	s.messageSettingsMu.Lock()
	s.messageSettings = &values
	s.messageSettingsAt = now
	s.messageSettingsMu.Unlock()

	return nil
}
