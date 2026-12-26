package transport

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/model"
	"fast_chat/service"
)

func registerUserAliases(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "list-contact-aliases",
		Method:      http.MethodGet,
		Path:        "/api/users/me/aliases",
		Summary:     "List the caller's encrypted contact aliases",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*aliasesOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		rows, err := svc.ListContactAliases(ctx, user.ID)
		if err != nil {
			return nil, errInternal
		}
		return &aliasesOutput{Body: aliasesBody{Aliases: rows}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "set-contact-alias",
		Method:      http.MethodPut,
		Path:        "/api/users/me/aliases/{contactId}",
		Summary:     "Set an encrypted contact alias",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *aliasSetInput) (*aliasOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		alias, err := svc.SetContactAlias(ctx, user.ID, input.ContactID, input.Body.Ciphertext)
		if err != nil {
			if errors.Is(err, service.ErrContactAliasInvalid) {
				return nil, &statusError{ErrorMessage: err.Error(), code: http.StatusBadRequest}
			}
			if errors.Is(err, service.ErrUserNotFound) {
				return nil, &statusError{ErrorMessage: msgUserNotFound, code: http.StatusNotFound}
			}
			return nil, errInternal
		}
		return &aliasOutput{Body: aliasBody{Alias: alias}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "delete-contact-alias",
		Method:      http.MethodDelete,
		Path:        "/api/users/me/aliases/{contactId}",
		Summary:     "Delete a contact alias",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *aliasPathInput) (*aliasesOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		if err := svc.DeleteContactAlias(ctx, user.ID, input.ContactID); err != nil {
			return nil, errInternal
		}
		rows, err := svc.ListContactAliases(ctx, user.ID)
		if err != nil {
			return nil, errInternal
		}
		return &aliasesOutput{Body: aliasesBody{Aliases: rows}}, nil
	})
}

type aliasPathInput struct {
	ContactID string `path:"contactId"`
}

type aliasSetInput struct {
	ContactID string `path:"contactId"`
	Body      struct {
		Ciphertext string `json:"ciphertext"`
	}
}

type aliasesBody struct {
	Aliases []model.ContactAlias `json:"aliases"`
}

type aliasesOutput struct {
	Body aliasesBody
}

type aliasBody struct {
	Alias model.ContactAlias `json:"alias"`
}

type aliasOutput struct {
	Body aliasBody
}
