package transport

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/model"
	"fast_chat/service"
)

type adminUsersInput struct {
	Query  string `query:"query"`
	Limit  int    `query:"limit"`
	Offset int    `query:"offset"`
}

type adminUsersOutput struct {
	Body service.AdminUserPage
}

type adminChatsInput struct {
	Query  string `query:"query"`
	Limit  int    `query:"limit"`
	Offset int    `query:"offset"`
}

type adminChatsOutput struct {
	Body service.AdminChatPage
}

type adminUserPatchInput struct {
	UserID string `path:"userId"`
	Body   struct {
		IsAdmin *bool `json:"isAdmin,omitempty"`
		Banned  *bool `json:"banned,omitempty"`
	}
}

type adminResetKeyVersionInput struct {
	UserID string `path:"userId"`
	Body   struct {
		MasterKeyVersion int `json:"masterKeyVersion"`
	}
}

type adminChatPathInput struct {
	ChatID string `path:"chatId"`
}

type adminMessagesInput struct {
	ChatID string `path:"chatId"`
	Limit  int    `query:"limit"`
	Before string `query:"before"`
}

type adminMessagesOutput struct {
	Body struct {
		Messages   []model.Message `json:"messages"`
		NextCursor string          `json:"nextCursor,omitempty"`
		HasMore    bool            `json:"hasMore"`
	}
}

type adminMessagePathInput struct {
	ChatID    string `path:"chatId"`
	MessageID string `path:"messageId"`
}

type adminBotsOutput struct {
	Body struct {
		Bots []service.AdminBotView `json:"bots"`
	}
}

type adminBotPatchInput struct {
	BotID string `path:"botId"`
	Body  struct {
		IsActive *bool `json:"isActive,omitempty"`
	}
}

type adminPeersOutput struct {
	Body struct {
		Peers []string `json:"peers"`
	}
}

type adminFederationPolicyOutput struct {
	Body struct {
		Policy model.FederationPolicy `json:"policy"`
	}
}

type adminFederationPolicyInput struct {
	Body struct {
		Policy model.FederationPolicy `json:"policy"`
	}
}

type adminPeerKeysOutput struct {
	Body struct {
		Keys []model.PeerKey `json:"keys"`
	}
}

type adminPeerKeyPathInput struct {
	Domain string `path:"domain"`
	Body   struct {
		PublicKey string `json:"publicKey"`
	}
}

type adminDeadLettersOutput struct {
	Body service.AdminDeadLettersPage
}

type adminDeadLetterReplayInput struct {
	ID string `path:"id"`
}

type adminAuditInput struct {
	Limit int `query:"limit"`
}

type adminAuditOutput struct {
	Body struct {
		Entries []model.AdminAuditLog `json:"entries"`
	}
}

type adminSettingsOutput struct {
	Body struct {
		Settings service.AdminServerSettings `json:"settings"`
	}
}

type adminSettingsInput struct {
	Body struct {
		Settings struct {
			MessageEditTTL   int `json:"messageEditTTL"`   //nolint:tagliatelle // wire format fixed by the frontend
			MessageDeleteTTL int `json:"messageDeleteTTL"` //nolint:tagliatelle // wire format fixed by the frontend
		} `json:"settings"`
	}
}

// RegisterAdmin adds the moderation endpoints. Every operation declares the
// bearer scheme and re-checks the administrator role in the service.
//
//nolint:funlen,gocognit,gocyclo,cyclop,dupl,maintidx // one function registers the whole moderation surface, mirroring registerBots.
func RegisterAdmin(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "admin-list-users",
		Method:      http.MethodGet,
		Path:        "/api/admin/users",
		Summary:     "List accounts (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminUsersInput) (*adminUsersOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		page, err := svc.AdminListUsers(ctx, user.ID, input.Query, input.Limit, input.Offset)
		if err != nil {
			return nil, mapAdminError(err)
		}

		return &adminUsersOutput{Body: page}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-patch-user",
		Method:      http.MethodPatch,
		Path:        "/api/admin/users/{userId}",
		Summary:     "Grant the admin role or ban an account",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminUserPatchInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if input.Body.IsAdmin == nil && input.Body.Banned == nil {
			return nil, &statusError{ErrorMessage: "nothing to update", code: http.StatusBadRequest}
		}
		if err := svc.AdminPatchUser(ctx, user.ID, input.UserID, input.Body.IsAdmin, input.Body.Banned); err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-reset-user-key-version",
		Method:      http.MethodPatch,
		Path:        "/api/admin/users/{userId}/key-version",
		Summary:     "Reset an account's published E2EE key version",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminResetKeyVersionInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if err := svc.AdminResetUserKeyVersion(ctx, user.ID, input.UserID, input.Body.MasterKeyVersion); err != nil {
			return nil, mapAdminError(err)
		}
		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-chats",
		Method:      http.MethodGet,
		Path:        "/api/admin/chats",
		Summary:     "List chats (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminChatsInput) (*adminChatsOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		page, err := svc.AdminListChats(ctx, user.ID, input.Query, input.Limit, input.Offset)
		if err != nil {
			return nil, mapAdminError(err)
		}

		return &adminChatsOutput{Body: page}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-delete-chat",
		Method:      http.MethodDelete,
		Path:        "/api/admin/chats/{chatId}",
		Summary:     "Delete a chat (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminChatPathInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if err := svc.AdminDeleteChat(ctx, user.ID, input.ChatID); err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-messages",
		Method:      http.MethodGet,
		Path:        "/api/admin/chats/{chatId}/messages",
		Summary:     "List the messages of a chat (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminMessagesInput) (*adminMessagesOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		messages, next, hasMore, err := svc.AdminListMessages(ctx, user.ID, input.ChatID, input.Limit, input.Before)
		if err != nil {
			return nil, mapAdminError(err)
		}
		if messages == nil {
			// An empty page must serialize as []: the client maps the list
			// and null would crash the moderation screen.
			messages = []model.Message{}
		}
		out := &adminMessagesOutput{}
		out.Body.Messages = messages
		out.Body.NextCursor = next
		out.Body.HasMore = hasMore

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-delete-message",
		Method:      http.MethodDelete,
		Path:        "/api/admin/chats/{chatId}/messages/{messageId}",
		Summary:     "Delete a message (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminMessagePathInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if err := svc.AdminDeleteMessage(ctx, user.ID, input.ChatID, input.MessageID); err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-bots",
		Method:      http.MethodGet,
		Path:        "/api/admin/bots",
		Summary:     "List bots (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*adminBotsOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		bots, err := svc.AdminListBots(ctx, user.ID)
		if err != nil {
			return nil, mapAdminError(err)
		}
		out := &adminBotsOutput{}
		out.Body.Bots = bots

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-patch-bot",
		Method:      http.MethodPatch,
		Path:        "/api/admin/bots/{botId}",
		Summary:     "Enable or disable a bot (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminBotPatchInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if input.Body.IsActive == nil {
			return nil, &statusError{ErrorMessage: "isActive is required", code: http.StatusBadRequest}
		}
		if err := svc.AdminSetBotActive(ctx, user.ID, input.BotID, *input.Body.IsActive); err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-federation-peers",
		Method:      http.MethodGet,
		Path:        "/api/admin/federation/peers",
		Summary:     "List federated peers this server has data from",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*adminPeersOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		peers, err := svc.AdminListFederationPeers(ctx, user.ID)
		if err != nil {
			return nil, mapAdminError(err)
		}
		out := &adminPeersOutput{}
		out.Body.Peers = peers

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-federation-policy",
		Method:      http.MethodGet,
		Path:        "/api/admin/federation/policy",
		Summary:     "Get the federation peer policy",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*adminFederationPolicyOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		policy, err := svc.AdminGetFederationPolicy(ctx, user.ID)
		if err != nil {
			return nil, mapAdminError(err)
		}
		out := &adminFederationPolicyOutput{}
		out.Body.Policy = policy

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-set-federation-policy",
		Method:      http.MethodPut,
		Path:        "/api/admin/federation/policy",
		Summary:     "Set the federation peer policy",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminFederationPolicyInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if err := svc.AdminSetFederationPolicy(ctx, user.ID, input.Body.Policy); err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-peer-keys",
		Method:      http.MethodGet,
		Path:        "/api/admin/federation/peer-keys",
		Summary:     "List TOFU-pinned peer keys",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*adminPeerKeysOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		keys, err := svc.AdminListPeerKeys(ctx, user.ID)
		if err != nil {
			return nil, mapAdminError(err)
		}
		out := &adminPeerKeysOutput{}
		out.Body.Keys = keys

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-rotate-peer-key",
		Method:      http.MethodPost,
		Path:        "/api/admin/federation/peer-keys/{domain}",
		Summary:     "Rotate (replace) a pinned peer key",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminPeerKeyPathInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if err := svc.AdminRotatePeerKey(ctx, user.ID, input.Domain, input.Body.PublicKey); err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-delete-peer-key",
		Method:      http.MethodDelete,
		Path:        "/api/admin/federation/peer-keys/{domain}",
		Summary:     "Remove a pinned peer key (forces re-TOFU)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminPeerKeyPathInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if err := svc.AdminDeletePeerKey(ctx, user.ID, input.Domain); err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-federation-dead-letters",
		Method:      http.MethodGet,
		Path:        "/api/admin/federation/dead-letters",
		Summary:     "List dropped federation operations (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*adminDeadLettersOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		page, err := svc.AdminListFederationDeadLetters(ctx, user.ID)
		if err != nil {
			return nil, mapAdminError(err)
		}
		if page.Items == nil {
			// An empty queue must serialize as []: the client maps the
			// list and null would crash the moderation screen.
			page.Items = []service.AdminDeadLetterView{}
		}

		return &adminDeadLettersOutput{Body: page}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-replay-federation-dead-letter",
		Method:      http.MethodPost,
		Path:        "/api/admin/federation/dead-letters/{id}/replay",
		Summary:     "Requeue a dropped federation operation (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminDeadLetterReplayInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		if err := svc.AdminReplayFederationDeadLetter(ctx, user.ID, input.ID); err != nil {
			return nil, mapAdminError(err)
		}

		var out statusOutput
		out.Body.Status = "queued"

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-audit",
		Method:      http.MethodGet,
		Path:        "/api/admin/audit",
		Summary:     "List moderation actions (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminAuditInput) (*adminAuditOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		entries, err := svc.AdminListAudit(ctx, user.ID, input.Limit)
		if err != nil {
			return nil, mapAdminError(err)
		}
		out := &adminAuditOutput{}
		out.Body.Entries = entries

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-settings",
		Method:      http.MethodGet,
		Path:        "/api/admin/settings",
		Summary:     "Get mutable server settings (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*adminSettingsOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		settings, err := svc.AdminGetServerSettings(ctx, user.ID)
		if err != nil {
			return nil, mapAdminError(err)
		}
		out := &adminSettingsOutput{}
		out.Body.Settings = settings

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-set-settings",
		Method:      http.MethodPut,
		Path:        "/api/admin/settings",
		Summary:     "Update mutable server settings (administrators only)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *adminSettingsInput) (*statusOutput, error) {
		user, ok := adminFromContext(ctx)
		if !ok {
			return nil, errAdminForbidden
		}
		err := svc.AdminSetServerSettings(ctx, user.ID,
			input.Body.Settings.MessageEditTTL, input.Body.Settings.MessageDeleteTTL)
		if err != nil {
			return nil, mapAdminError(err)
		}

		return adminStatusOK(), nil
	})
}

func adminStatusOK() *statusOutput {
	out := &statusOutput{}
	out.Body.Status = "ok"

	return out
}

var errAdminForbidden = &statusError{ErrorMessage: "administrator role required", code: http.StatusForbidden}

// mapAdminError keeps the moderation failures distinguishable: the screen
// tells "you cannot ban yourself" from "the account is gone".
func mapAdminError(err error) huma.StatusError { //nolint:ireturn // huma.StatusError is the required interface
	switch {
	case errors.Is(err, service.ErrAdminRequired):
		return errAdminForbidden
	case errors.Is(err, service.ErrAdminSelfAction):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusBadRequest}
	case errors.Is(err, service.ErrAdminLastAdmin):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusConflict}
	case errors.Is(err, service.ErrAdminTargetInvalid), errors.Is(err, service.ErrMasterKeyVersionInvalid),
		errors.Is(err, service.ErrAdminSettingsInvalid):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusBadRequest}
	case errors.Is(err, service.ErrUserNotFound):
		return &statusError{ErrorMessage: msgUserNotFound, code: http.StatusNotFound}
	case errors.Is(err, service.ErrChatNotFound):
		return &statusError{ErrorMessage: msgChatNotFound, code: http.StatusNotFound}
	case errors.Is(err, service.ErrMessageNotFound):
		return &statusError{ErrorMessage: msgMessageNotFound, code: http.StatusNotFound}
	case errors.Is(err, service.ErrAdminDeadLetterNotFound):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusNotFound}
	case errors.Is(err, service.ErrAdminReplayUnavailable):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusServiceUnavailable}
	default:
		return errInternal
	}
}
