package service

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"fast_chat/model"
)

const maxAliasCiphertextLen = 8192

var ErrContactAliasInvalid = errors.New("invalid contact alias")

func (s *Service) ListContactAliases(ctx context.Context, ownerID string) ([]model.ContactAlias, error) {
	return s.repos.Aliases.ListContactAliases(ctx, ownerID)
}

func (s *Service) SetContactAlias(ctx context.Context, ownerID, contactID, ciphertext string) (model.ContactAlias, error) {
	contactID = strings.TrimSpace(contactID)
	ciphertext = strings.TrimSpace(ciphertext)
	if contactID == "" || ownerID == "" || ciphertext == "" ||
		utf8.RuneCountInString(ciphertext) > maxAliasCiphertextLen {

		return model.ContactAlias{}, ErrContactAliasInvalid
	}
	user, err := s.repos.Users.GetUserByIDE(ctx, contactID)
	if err != nil {
		return model.ContactAlias{}, err
	}
	if user == nil {
		return model.ContactAlias{}, ErrUserNotFound
	}
	alias := model.ContactAlias{
		OwnerID: ownerID, ContactID: contactID, Ciphertext: ciphertext,
		UpdatedAt: time.Now().UTC(),
	}
	if err := s.repos.Aliases.UpsertContactAlias(ctx, alias); err != nil {
		return model.ContactAlias{}, err
	}
	return alias, nil
}

func (s *Service) DeleteContactAlias(ctx context.Context, ownerID, contactID string) error {
	return s.repos.Aliases.DeleteContactAlias(ctx, ownerID, strings.TrimSpace(contactID))
}
