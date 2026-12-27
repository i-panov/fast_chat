package transport

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

// errorCodeChatNotFound lets the owner side tell "this chat does not exist"
// apart from "this call has no key version yet"; both are HTTP 404.
const errorCodeChatNotFound = "chat-not-found"

// errorCodeGroupCallNotGroup mirrors the local group-call error code for a
// federated chat that is not a group.
const errorCodeGroupCallNotGroup = "group-call-not-group"

// registerFederatedGroupCalls registers the server-to-server group-call
// operations. Owner-hosted rooms mint tokens and keep the envelope history;
// the peers only forward their own members and relay owner events to local
// replicas.
//
//nolint:funlen // one function registers the closely coupled group-call operations.
func registerFederatedGroupCalls(api huma.API, st *store.Store, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-join",
		Method:      http.MethodPost,
		Path:        "/api/federated/groups/{chatId}/call/join",
		Summary:     "Join a group call on behalf of a remote server",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallJoinInput) (*groupCallJoinOutput, error) {
		peer := federatedServerFromContext(ctx)
		if err := federatedOwnerGroupChat(ctx, st, input.ChatID); err != nil {
			return nil, err
		}
		if !service.UserIDBelongsToServer(input.Body.UserID, peer) {
			return nil, &statusError{ErrorMessage: msgUserNotRemote, code: http.StatusForbidden}
		}

		join, err := svc.JoinFederatedGroupCall(ctx, peer, input.Body.UserID, input.ChatID, input.Body.DisplayName)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}

		out := &groupCallJoinOutput{}
		out.Body.Call = join.Call
		out.Body.Token = join.Token
		out.Body.LiveKitURL = join.LiveKitURL

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-read",
		Method:      http.MethodGet,
		Path:        "/api/federated/groups/{chatId}/call",
		Summary:     "Read the active group call on behalf of a remote server",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallReadInput) (*groupCallForChatOutput, error) {
		peer := federatedServerFromContext(ctx)
		if err := federatedOwnerGroupChat(ctx, st, input.ChatID); err != nil {
			return nil, err
		}
		if !service.UserIDBelongsToServer(input.UserID, peer) {
			return nil, &statusError{ErrorMessage: msgUserNotRemote, code: http.StatusForbidden}
		}

		call, found, err := svc.GroupCallForChat(ctx, input.UserID, input.ChatID)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}

		out := &groupCallForChatOutput{}
		if found {
			out.Body.Call = call
		}

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-event",
		Method:      http.MethodPost,
		Path:        "/api/federated/groups/{chatId}/call/events",
		Summary:     "Apply an owner group-call event to a local replica",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallEventInput) (*statusOutput, error) {
		peer := federatedServerFromContext(ctx)
		chat, err := federatedReplicaGroupChat(ctx, st, input.ChatID)
		if err != nil {
			return nil, err
		}
		if input.Body.Call.ChatID != chat.ID {
			return nil, &statusError{
				ErrorMessage: "call chat mismatch",
				ErrorCode:    "invalid-group-call-event",
				code:         http.StatusBadRequest,
			}
		}
		if err := svc.ApplyFederatedGroupCallEvent(ctx, peer, &input.Body); err != nil {
			return nil, federatedOrInternalError(err)
		}

		return okStatus(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-key-event",
		Method:      http.MethodPost,
		Path:        "/api/federated/group-calls/{callId}/key-event",
		Summary:     "Relay an owner group-call key version to local members",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallKeyEventInput) (*statusOutput, error) {
		peer := federatedServerFromContext(ctx)
		if peer == "" {
			return nil, &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
		}
		if err := svc.ApplyFederatedGroupCallKeyEvent(ctx, peer, input.Body.ChatID, input.CallID,
			input.Body.Version, input.Body.Envelopes); err != nil {
			return nil, federatedOrInternalError(err)
		}

		return okStatus(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-get-key",
		Method:      http.MethodGet,
		Path:        "/api/federated/group-calls/{callId}/key",
		Summary:     "Read the latest group-call key on behalf of a remote member",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallGetKeyInput) (*groupCallKeyOutput, error) {
		peer := federatedServerFromContext(ctx)
		if err := federatedOwnerCallKeyAccess(ctx, st, input.CallID, input.UserID, peer); err != nil {
			return nil, err
		}

		key, err := svc.LatestGroupCallKey(ctx, input.UserID, input.CallID)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}

		out := &groupCallKeyOutput{}
		out.Body.Version = key.Version
		out.Body.Envelopes = json.RawMessage(key.Envelopes)

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-put-key",
		Method:      http.MethodPut,
		Path:        "/api/federated/group-calls/{callId}/key",
		Summary:     "Publish a group-call key version on behalf of a remote member",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallPutKeyInput) (*statusOutput, error) {
		peer := federatedServerFromContext(ctx)
		if err := federatedOwnerCallKeyAccess(ctx, st, input.CallID, input.Body.UserID, peer); err != nil {
			return nil, err
		}

		if err := svc.PutGroupCallKey(ctx, input.Body.UserID, input.CallID,
			input.Body.Version, string(input.Body.Envelopes)); err != nil {
			return nil, federatedOrInternalError(err)
		}

		return okStatus(), nil
	})
}

// federatedOwnerGroupChat requires a locally owned group: only the owner mints
// tokens and answers call-state reads. A peer must not proxy a join to a chat
// it does not own.
func federatedOwnerGroupChat(ctx context.Context, st *store.Store, chatID string) error {
	chat, err := st.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return &statusError{
			ErrorMessage: msgChatNotFound,
			ErrorCode:    errorCodeChatNotFound,
			code:         http.StatusNotFound,
		}
	}
	if chat.Type != chatTypeGroup {
		return &statusError{
			ErrorMessage: msgNotGroup,
			ErrorCode:    errorCodeGroupCallNotGroup,
			code:         http.StatusBadRequest,
		}
	}
	if chat.RemoteServer != "" {
		return &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
	}

	return nil
}

// federatedReplicaGroupChat requires a replica chat owned by the authenticated
// peer. An owner never accepts its own events back, and a third server must not
// rewrite another peer's replica.
func federatedReplicaGroupChat(ctx context.Context, st *store.Store, chatID string) (*model.Chat, error) {
	chat, err := st.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, &statusError{
			ErrorMessage: msgChatNotFound,
			ErrorCode:    errorCodeChatNotFound,
			code:         http.StatusNotFound,
		}
	}
	if chat.Type != chatTypeGroup {
		return nil, &statusError{
			ErrorMessage: msgNotGroup,
			ErrorCode:    errorCodeGroupCallNotGroup,
			code:         http.StatusBadRequest,
		}
	}
	if chat.RemoteServer == "" || chat.RemoteServer != federatedServerFromContext(ctx) {
		return nil, &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
	}

	return chat, nil
}

// federatedOwnerCallKeyAccess authorises a key read or write proxied by the
// owner. The remote user must belong to the authenticated peer and be a member
// of the owner's chat; a replica has no key history of its own.
func federatedOwnerCallKeyAccess(ctx context.Context, st *store.Store, callID, userID, peer string) error {
	if peer == "" || !service.UserIDBelongsToServer(userID, peer) {
		return &statusError{ErrorMessage: msgUserNotRemote, code: http.StatusForbidden}
	}

	call, ok := st.GetGroupCall(ctx, callID)
	if !ok {
		return errCallNotFound
	}

	chat, err := st.GetChatE(ctx, call.ChatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return &statusError{
			ErrorMessage: msgChatNotFound,
			ErrorCode:    errorCodeChatNotFound,
			code:         http.StatusNotFound,
		}
	}
	if chat.RemoteServer != "" || !service.IsMember(chat, userID) {
		return &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
	}

	return nil
}

type federatedGroupCallJoinInput struct {
	ChatID string `path:"chatId"`
	Body   struct {
		UserID      string `json:"userId"`
		DisplayName string `json:"displayName"`
	}
}

type federatedGroupCallReadInput struct {
	ChatID string `path:"chatId"`
	UserID string `query:"userId"`
}

type federatedGroupCallEventInput struct {
	ChatID string `path:"chatId"`
	Body   service.FederatedGroupCallEvent
}

type federatedGroupCallKeyEventInput struct {
	CallID string `path:"callId"`
	Body   struct {
		ChatID    string          `json:"chatId"`
		Version   int             `json:"version"   minimum:"1"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
}

type federatedGroupCallGetKeyInput struct {
	CallID string `path:"callId"`
	UserID string `query:"userId"`
}

type federatedGroupCallPutKeyInput struct {
	CallID string `path:"callId"`
	Body   struct {
		UserID    string          `json:"userId"`
		Version   int             `json:"version"   minimum:"1"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
}
