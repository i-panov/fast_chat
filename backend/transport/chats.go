package transport

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/service"
)

// RegisterChats adds the chat CRUD operations (private and group chats).
func RegisterChats(api huma.API, svc *service.Service, fed *federation.Client, cfg *config.Config) {
	registerChatLifecycle(api, svc, fed, cfg)
	registerChatMembership(api, svc)
	registerChatPins(api, svc)
	registerChatPinList(api, svc)
	registerChatInvites(api, svc)
	registerChannelHandles(api, svc)
	registerChannelSearch(api, svc)
	registerChannelKeys(api, svc)
}

// registerChatLifecycle registers a subset of the operations.
func registerChatLifecycle(api huma.API, svc *service.Service, fed *federation.Client, cfg *config.Config) {
	registerChatCRUD(api, svc, fed, cfg)
	registerChatUpdateDelete(api, svc)
}

// registerChatCRUD registers list/create/get operations.
func registerChatCRUD(api huma.API, svc *service.Service, fed *federation.Client, cfg *config.Config) {
	huma.Register(api, huma.Operation{
		OperationID: "list-chats",
		Method:      http.MethodGet,
		Path:        "/api/chats",
		Summary:     "List the caller's chats",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*chatsOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		chats, err := svc.GetChatsE(ctx, user.ID)
		if err != nil {
			slog.Error("failed to list the chats of a user", "userID", user.ID, "err", err)

			return nil, errInternal
		}

		var out chatsOutput
		out.Body.Chats = chats

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "create-chat",
		Method:      http.MethodPost,
		Path:        "/api/chats",
		Summary:     "Create a private or group chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *createChatInput) (*createChatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if input.Body.Type == chatTypeChannel {
			view, err := svc.CreateChannel(
				ctx, user.ID, input.Body.Name, input.Body.Description, input.Body.EncryptionMode, input.Body.Username,
			)
			if err != nil {
				return nil, chatOrInternalError(err)
			}

			var out createChatOutput
			out.Body.Chat = view
			out.Status = http.StatusCreated

			return &out, nil
		}

		if input.Body.Type == chatTypeGroup {
			view, err := svc.CreateGroupChatWithIntent(ctx, user.ID, input.Body.Name, input.Body.MemberIDs, input.Body.IntentID)
			if err != nil {
				return nil, chatOrInternalError(err)
			}

			var out createChatOutput
			out.Body.Chat = view
			out.Status = http.StatusCreated

			return &out, nil
		}

		view, err := svc.CreatePrivateChat(ctx, user.ID, input.Body.WithUserID, input.Body.WithUserIsBot)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		remoteServer := service.RemoteServerFromIDFor(input.Body.WithUserID, cfg.Federation.AllowPrivateAddresses)
		if remoteServer == cfg.Server.Domain {
			remoteServer = ""
		}

		memberIDs := make([]string, 0, len(view.Members))
		for _, member := range view.Members {
			memberIDs = append(memberIDs, member.ID)
		}

		body := map[string]any{
			"chatId":       view.ID,
			"members":      memberIDs,
			"remoteServer": cfg.Server.Domain,
		}
		// Only an authoritative decision may mark the chat as a bot chat on
		// the peer: a lying flag on a normal person would make the peer's
		// CreateFederatedChat fail and the replica would never exist.
		if view.BotID != "" {
			body["botId"] = view.BotID
		}
		fedPost(ctx, fed, remoteServer, federation.Path("chats"), body)

		var out createChatOutput
		out.Body.Chat = view
		out.Status = http.StatusCreated

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-chat",
		Method:      http.MethodGet,
		Path:        pathChatByID,
		Summary:     "Fetch one chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatPathInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		chat, err := requireChatMember(ctx, svc, input.ID, user.ID)
		if err != nil {
			return nil, err
		}

		var out chatOutput
		out.Body.Chat = svc.ChatViewFor(ctx, chat, user.ID)

		return &out, nil
	})
}

// registerChatUpdateDelete registers update/delete operations.
func registerChatUpdateDelete(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "update-chat",
		Method:      http.MethodPatch,
		Path:        pathChatByID,
		Summary:     "Rename a group chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *updateChatInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		chat, err := requireGroupOwner(ctx, svc, input.ID, user.ID)
		if err != nil {
			return nil, err
		}

		// A channel carries its own profile: description and public handle are
		// editable here, while the name goes through the shared rename path.
		if chat.Type == chatTypeChannel {
			if input.Body.Description != nil || input.Body.Username != nil {
				view, err := svc.UpdateChannelProfile(
					ctx, user.ID, input.ID, input.Body.Description, input.Body.Username,
				)
				if err != nil {
					return nil, chatOrInternalError(err)
				}

				var out chatOutput
				out.Body.Chat = view

				return &out, nil
			}
		}

		// If no updatable field is present, echo the current chat unchanged.
		if input.Body.Name == nil {
			var out chatOutput
			out.Body.Chat = svc.ChatViewFor(ctx, chat, user.ID)

			return &out, nil
		}

		updatedView, err := svc.UpdateChatName(ctx, input.ID, *input.Body.Name)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out chatOutput
		out.Body.Chat = updatedView

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "delete-chat",
		Method:      http.MethodDelete,
		Path:        pathChatByID,
		Summary:     "Delete a group chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatPathInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		chat, err := requireChatMember(ctx, svc, input.ID, user.ID)
		if err != nil {
			return nil, err
		}

		if chat.Type == chatTypeGroup || chat.Type == chatTypeChannel {
			// Deleting the chat is above an admin's pay grade: the owner
			// only, in every chat type.
			if !service.CanManageAdmins(chat, user.ID) {
				return nil, &statusError{ErrorMessage: msgOnlyOwner, code: http.StatusForbidden}
			}
			if err := svc.DeleteChat(ctx, chat); err != nil {
				slog.Error("failed to delete chat", "err", err)
				return nil, errInternal
			}
		} else if chat.Type == "self" {
			return nil, &statusError{ErrorMessage: "the favorites chat cannot be deleted", code: http.StatusBadRequest}
		} else if err := svc.DeleteChatForUser(ctx, input.ID, user.ID); err != nil {
			return nil, chatOrInternalError(err)
		}

		return deletedStatus(), nil
	})
}

// registerChatMembership registers a subset of the operations.
//
//nolint:gocognit,gocyclo,cyclop,funlen,maintidx // two handlers (add/remove) with independent validation
func registerChatMembership(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "add-chat-member",
		Method:      http.MethodPost,
		Path:        "/api/chats/{id}/members",
		Summary:     "Add a member to a group chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *addChatMemberInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if _, err := requireGroupOwner(ctx, svc, input.ID, user.ID); err != nil {
			return nil, err
		}

		updatedView, err := svc.AddChatMemberBy(ctx, input.ID, input.Body.UserID, user.ID)
		if err != nil {
			return nil, badRequestOrMapped(err, "failed to add member")
		}

		var out chatOutput
		out.Body.Chat = updatedView

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "remove-chat-member",
		Method:      http.MethodDelete,
		Path:        "/api/chats/{id}/members/{userId}",
		Summary:     "Remove a member from a group chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatMemberPathInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		chat, err := requireChatMember(ctx, svc, input.ID, user.ID)
		if err != nil {
			return nil, err
		}

		if chat.Type != chatTypeGroup && chat.Type != chatTypeChannel {
			return nil, &statusError{ErrorMessage: "only group and channel chats can remove members", code: http.StatusBadRequest}
		}

		if input.UserID != user.ID && !service.CanManage(chat, user.ID) {
			return nil, &statusError{ErrorMessage: "only owner or admins can remove other members", code: http.StatusForbidden}
		}

		if service.IsOwner(chat, input.UserID) {
			return nil, &statusError{
				ErrorMessage: "owner cannot leave the group; delete the group instead",
				code:         http.StatusBadRequest,
			}
		}

		updatedView, err := svc.RemoveChatMember(ctx, input.ID, input.UserID, user.ID)
		if err != nil {
			return nil, badRequestOrMapped(err, "failed to remove member")
		}

		var out chatOutput
		out.Body.Chat = updatedView

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "set-chat-member-role",
		Method:      http.MethodPatch,
		Path:        "/api/chats/{id}/members/{userId}",
		Summary:     "Promote a channel subscriber to admin or demote an admin",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatMemberRoleInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		view, err := svc.SetMemberRole(ctx, input.ID, user.ID, input.UserID, input.Body.Role)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out chatOutput
		out.Body.Chat = view

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "create-chat-invite",
		Method:      http.MethodPost,
		Path:        "/api/chats/{id}/invites",
		Summary:     "Create a join link for a channel",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *createInviteInput) (*inviteOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		var expiresIn *time.Duration
		if input.Body.ExpiresInHours > 0 {
			d := time.Duration(input.Body.ExpiresInHours) * time.Hour
			expiresIn = &d
		}
		var maxUses *int
		if input.Body.MaxUses > 0 {
			m := input.Body.MaxUses
			maxUses = &m
		}

		invite, err := svc.CreateInvite(ctx, user.ID, input.ID, expiresIn, maxUses)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out inviteOutput
		out.Body.Invite = *invite
		out.Status = http.StatusCreated

		return &out, nil
	})

	//nolint:dupl // invite handlers share the same shape by design
	huma.Register(api, huma.Operation{
		OperationID: "list-chat-invites",
		Method:      http.MethodGet,
		Path:        "/api/chats/{id}/invites",
		Summary:     "List join links of a channel",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatPathInput) (*invitesOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		invites, err := svc.ListInvites(ctx, user.ID, input.ID)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out invitesOutput
		out.Body.Invites = invites

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "revoke-chat-invite",
		Method:      http.MethodDelete,
		Path:        "/api/chats/{id}/invites/{token}",
		Summary:     "Revoke a join link",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *invitePathInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		// Validate that the token actually belongs to the path's chat, so
		// the URL cannot be used to revoke an unrelated invite.
		if invite, err := svc.PreviewInvite(ctx, input.Token); err == nil {
			if invite.ChatID != input.ID {
				return nil, &statusError{ErrorMessage: "invite does not belong to this chat", code: http.StatusBadRequest}
			}
		}

		if err := svc.RevokeInvite(ctx, user.ID, input.Token); err != nil {
			return nil, chatOrInternalError(err)
		}

		return okStatus(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-chat-avatar",
		Method:      http.MethodPost,
		Path:        "/api/chats/{id}/avatar",
		Summary:     "Set a group chat avatar by file ID",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatAvatarInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if _, err := requireGroupOwner(ctx, svc, input.ID, user.ID); err != nil {
			return nil, err
		}

		// The avatar is served to every member of the group, so only a file
		// the owner uploaded may become one: an id that leaked from another
		// chat would otherwise hand that content to the whole group.
		if !svc.CanAttachFile(ctx, user.ID, input.Body.FileID) {
			return nil, &statusError{ErrorMessage: "invalid avatar file", code: http.StatusBadRequest}
		}

		updatedView, err := svc.UpdateChatAvatar(ctx, input.ID, input.Body.FileID)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out chatOutput
		out.Body.Chat = updatedView

		return &out, nil
	})
}

// registerChatPinList registers the per-user chat pinning operations.
func registerChatPinList(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "pin-chat",
		Method:      http.MethodPut,
		Path:        pathChatByID + "/pin",
		Summary:     "Pin a chat for the caller",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatPathInput) (*statusOutput, error) {
		return pinChatForUser(ctx, svc, input.ID, true)
	})

	huma.Register(api, huma.Operation{
		OperationID: "unpin-chat",
		Method:      http.MethodDelete,
		Path:        pathChatByID + "/pin",
		Summary:     "Unpin a chat for the caller",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatPathInput) (*statusOutput, error) {
		return pinChatForUser(ctx, svc, input.ID, false)
	})
}

func pinChatForUser(ctx context.Context, svc *service.Service, chatID string, pin bool) (*statusOutput, error) {
	user, ok := userFromContext(ctx)
	if !ok {
		return nil, errUnauthorized
	}

	if _, err := requireChatMember(ctx, svc, chatID, user.ID); err != nil {
		return nil, err
	}

	status := "unpinned"

	var err error
	if pin {
		status = "pinned"
		err = svc.PinChat(ctx, chatID, user.ID)
	} else {
		err = svc.UnpinChat(ctx, chatID, user.ID)
	}

	if err != nil {
		if errors.Is(err, service.ErrTooManyPinnedChats) {
			return nil, &statusError{ErrorMessage: "too many pinned chats", code: http.StatusBadRequest}
		}

		return nil, chatOrInternalError(err)
	}

	var out statusOutput
	out.Body.Status = status

	return &out, nil
}

// Shared chat-domain constants.
const (
	chatTypeGroup   = "group"
	chatTypeChannel = "channel"
	pathChatByID    = "/api/chats/{id}"
)

// chatOrInternalError maps chat-domain errors, logging and converting
// unmapped ones to a 500 (pre-migration parity).
func chatOrInternalError(err error) error {
	if se := MapError(err); se != nil {
		return se
	}

	slog.Error("chat operation failed", "err", err)

	return errInternal
}

// badRequestOrMapped maps a sentinel error if recognized, otherwise returns
// the pre-migration fallback message with status 400.
func badRequestOrMapped(err error, fallbackMessage string) error {
	if se := MapError(err); se != nil {
		return se
	}

	slog.Error("chat member operation failed", "err", err)

	return &statusError{ErrorMessage: fallbackMessage, code: http.StatusBadRequest}
}

// requireChatMember loads the chat and verifies membership, mirroring the
// pre-migration helper's statuses and messages.
func requireChatMember(ctx context.Context, svc *service.Service, chatID, userID string) (*model.Chat, error) {
	chat, err := svc.Chat(ctx, chatID)
	if err != nil {
		return nil, &statusError{ErrorMessage: msgChatNotFound, code: http.StatusNotFound}
	}

	if !service.IsMember(chat, userID) {
		return nil, &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
	}

	return chat, nil
}

// requireGroupOwner loads the chat, verifies membership, group type, and
// ownership — mirroring the pre-migration helper.
func requireGroupOwner(ctx context.Context, svc *service.Service, chatID, userID string) (*model.Chat, error) {
	chat, err := requireChatMember(ctx, svc, chatID, userID)
	if err != nil {
		return nil, err
	}

	if chat.Type != chatTypeGroup && chat.Type != chatTypeChannel {
		return nil, &statusError{ErrorMessage: "only group and channel chats can be updated", code: http.StatusBadRequest}
	}

	if !service.CanManage(chat, userID) {
		return nil, &statusError{ErrorMessage: msgOnlyOwner, code: http.StatusForbidden}
	}

	return chat, nil
}

func deletedStatus() *statusOutput {
	var out statusOutput
	out.Body.Status = "deleted"

	return &out
}

type chatPathInput struct {
	ID string `path:"id"`
}

// preview + join are registered in registerInvites below.
type createInviteInput struct {
	ID   string `path:"id"`
	Body struct {
		ExpiresInHours int `json:"expiresInHours,omitempty"`
		MaxUses        int `json:"maxUses,omitempty"`
	}
}

type invitePathInput struct {
	ID    string `path:"id"`
	Token string `path:"token"`
}

type chatMemberPathInput struct {
	ID     string `path:"id"`
	UserID string `path:"userId"`
}

type chatMemberRoleInput struct {
	ID     string `path:"id"`
	UserID string `path:"userId"`
	Body   struct {
		Role string `json:"role"`
	}
}

type chatsOutput struct {
	Body struct {
		Chats []service.ChatView `json:"chats"`
	}
}

type createChatInput struct {
	Body struct {
		Type           string   `json:"type,omitempty"`
		WithUserID     string   `json:"withUserId,omitempty"`
		WithUserIsBot  bool     `json:"withUserIsBot,omitempty"`
		Name           string   `json:"name,omitempty"`
		Description    string   `json:"description,omitempty"`
		EncryptionMode string   `json:"encryptionMode,omitempty"`
		Username       string   `json:"username,omitempty"`
		MemberIDs      []string `json:"memberIDs,omitempty"      maxItems:"1000"`
		IntentID       string   `json:"intentId,omitempty"`
	}
}

type createChatOutput struct {
	Status int
	Body   struct {
		Chat service.ChatView `json:"chat"`
	}
}

func (o *createChatOutput) GetStatus() int {
	return o.Status
}

type chatOutput struct {
	Body struct {
		Chat service.ChatView `json:"chat"`
	}
}

type updateChatInput struct {
	ID   string `path:"id"`
	Body struct {
		Name        *string `json:"name,omitempty"`
		Description *string `json:"description,omitempty"`
		Username    *string `json:"username,omitempty"`
	}
}

type addChatMemberInput struct {
	ID   string `path:"id"`
	Body struct {
		UserID string `json:"userId,omitempty"`
	}
}

type chatAvatarInput struct {
	ID   string `path:"id"`
	Body struct {
		FileID string `json:"fileId,omitempty"`
	}
}

// registerChatInvites registers the join-link endpoints.
func registerChatInvites(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "preview-chat-invite",
		Method:      http.MethodGet,
		Path:        "/api/invites/{token}",
		Summary:     "Preview a channel join link",
	}, func(ctx context.Context, input *inviteTokenInput) (*invitePreviewOutput, error) {
		preview, err := svc.PreviewInvite(ctx, input.Token)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out invitePreviewOutput
		out.Body.Preview = preview

		return &out, nil
	})

	//nolint:dupl // invite handlers share the same shape by design
	huma.Register(api, huma.Operation{
		OperationID: "join-chat-invite",
		Method:      http.MethodPost,
		Path:        "/api/invites/{token}",
		Summary:     "Join a channel through a link",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *inviteTokenInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		view, err := svc.JoinInvite(ctx, user.ID, input.Token)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out chatOutput
		out.Body.Chat = view

		return &out, nil
	})
}

type inviteTokenInput struct {
	Token string `path:"token"`
}

type inviteOutput struct {
	Status int
	Body   struct {
		Invite model.ChatInvite `json:"invite"`
	}
}

func (o *inviteOutput) GetStatus() int { return o.Status }

type invitesOutput struct {
	Body struct {
		Invites []model.ChatInvite `json:"invites"`
	}
}

type invitePreviewOutput struct {
	Body struct {
		Preview service.InvitePreview `json:"preview"`
	}
}

// registerChannelHandles registers handle resolution.
func registerChannelHandles(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "get-channel-by-handle",
		Method:      http.MethodGet,
		Path:        "/api/chats/by-username/{handle}",
		Summary:     "Resolve a public channel by its handle",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *handlePathInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		_ = user

		view, err := svc.GetChannelByHandle(ctx, user.ID, input.Handle)
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out chatOutput
		out.Body.Chat = view

		return &out, nil
	})

	//nolint:dupl // handler shape mirrors get-channel-by-handle
	huma.Register(api, huma.Operation{
		OperationID: "subscribe-channel-by-handle",
		Method:      http.MethodPost,
		Path:        "/api/chats/by-username/{handle}/subscribe",
		Summary:     "Subscribe to a public channel by its local or federated handle",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *handlePathInput) (*chatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		view, err := svc.SubscribeChannelByHandle(ctx, user.ID, input.Handle)
		if err != nil {
			return nil, chatOrInternalError(err)
		}
		var out chatOutput
		out.Body.Chat = view

		return &out, nil
	})
}

type handlePathInput struct {
	Handle string `path:"handle"`
}

// registerChannelSearch registers the client-facing channel discovery route.
func registerChannelSearch(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "search-channels",
		Method:      http.MethodGet,
		Path:        "/api/channels/search",
		Summary:     "Search public channels (local, subscribed and known federated peers)",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *channelSearchInput) (*channelSearchOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		var out channelSearchOutput
		out.Body.Channels = svc.SearchChannels(ctx, user.ID, input.Q)

		return &out, nil
	})
}

type channelSearchInput struct {
	Q string `doc:"Search query" query:"q"`
}

type channelSearchOutput struct {
	Body struct {
		Channels []service.ChannelSearchResult `json:"channels"`
	}
}
