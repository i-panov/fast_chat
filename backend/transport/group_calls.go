package transport

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/webhook"

	"fast_chat/config"
	"fast_chat/service"
)

// RegisterGroupCalls adds the endpoints of the group-call domain.
func RegisterGroupCalls(api huma.API, svc *service.Service, cfg *config.Config) {
	registerGroupCallJoin(api, svc)
	registerGroupCallForChat(api, svc)
	registerGroupCallByID(api, svc)
	registerGroupCallKey(api, svc)
	if cfg.LiveKit.Enabled {
		registerLiveKitWebhook(api, svc, cfg)
	}
}

type groupCallChatInput struct {
	ChatID string `doc:"Group chat id" path:"chatId"`
}

type groupCallIDInput struct {
	CallID string `doc:"Group call id" path:"callId"`
}

type groupCallJoinOutput struct {
	Body struct {
		Call       service.GroupCallView `json:"call"`
		Token      string                `json:"token"`
		LiveKitURL string                `json:"livekitUrl"` //nolint:tagliatelle // the public API spells the SFU name as one word
	}
}

type groupCallOutput struct {
	Body struct {
		Call service.GroupCallView `json:"call"`
	}
}

type groupCallForChatOutput struct {
	Body struct {
		Call *service.GroupCallView `json:"call,omitempty"`
	}
}

// registerGroupCallJoin starts or joins the active call of a chat.
func registerGroupCallJoin(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "join-group-call",
		Method:      http.MethodPost,
		Path:        "/api/chats/{chatId}/group-call/join",
		Summary:     "Start or join the group call of a chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *groupCallChatInput) (*groupCallJoinOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		join, err := svc.JoinGroupCall(ctx, user.ID, input.ChatID)
		if err != nil {
			return nil, mapServerError(err)
		}

		out := &groupCallJoinOutput{}
		out.Body.Call = join.Call
		out.Body.Token = join.Token
		out.Body.LiveKitURL = join.LiveKitURL

		return out, nil
	})
}

// registerGroupCallForChat returns the active call, or an empty body.
func registerGroupCallForChat(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "get-chat-group-call",
		Method:      http.MethodGet,
		Path:        "/api/chats/{chatId}/group-call",
		Summary:     "Get the active group call of a chat",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *groupCallChatInput) (*groupCallForChatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		call, found, err := svc.GroupCallForChat(ctx, user.ID, input.ChatID)
		if err != nil {
			return nil, mapServerError(err)
		}

		out := &groupCallForChatOutput{}
		if found {
			out.Body.Call = call
		}

		return out, nil
	})
}

// registerGroupCallByID returns a call card's state, including an ended call.
func registerGroupCallByID(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "get-group-call",
		Method:      http.MethodGet,
		Path:        "/api/group-calls/{callId}",
		Summary:     "Get a group call by id",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *groupCallIDInput) (*groupCallOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		call, err := svc.GroupCallByID(ctx, user.ID, input.CallID)
		if err != nil {
			return nil, mapServerError(err)
		}

		out := &groupCallOutput{}
		out.Body.Call = *call

		return out, nil
	})
}

type groupCallKeyInput struct {
	CallID string `doc:"Group call id" path:"callId"`
	Body   struct {
		Version   int             `doc:"Monotonically increasing key version" json:"version"   minimum:"1"`
		Envelopes json.RawMessage `doc:"Opaque per-device envelopes"          json:"envelopes"`
	}
}

type groupCallKeyOutput struct {
	Body struct {
		Version   int             `json:"version"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
}

// registerGroupCallKey adds the publish and fetch operations for the E2EE key.
func registerGroupCallKey(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "put-group-call-key",
		Method:      http.MethodPut,
		Path:        "/api/group-calls/{callId}/key",
		Summary:     "Publish a new group-call key version",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *groupCallKeyInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if err := svc.PutGroupCallKey(ctx, user.ID, input.CallID, input.Body.Version, string(input.Body.Envelopes)); err != nil {
			return nil, mapServerError(err)
		}

		out := &statusOutput{}
		out.Body.Status = "ok"

		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-group-call-key",
		Method:      http.MethodGet,
		Path:        "/api/group-calls/{callId}/key",
		Summary:     "Get the latest group-call key version",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *groupCallIDInput) (*groupCallKeyOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		key, err := svc.LatestGroupCallKey(ctx, user.ID, input.CallID)
		if err != nil {
			return nil, mapServerError(err)
		}

		out := &groupCallKeyOutput{}
		out.Body.Version = key.Version
		out.Body.Envelopes = json.RawMessage(key.Envelopes)

		return out, nil
	})
}

type liveKitWebhookInput struct {
	Authorization string `doc:"LiveKit signature token" header:"Authorization"`
	RawBody       []byte
}

// registerLiveKitWebhook accepts signed SFU events. It carries no bearer
// security: the LiveKit signature is the credential. The raw body is bound by
// Huma, so the checksum can be verified over the exact bytes LiveKit signed.
func registerLiveKitWebhook(api huma.API, svc *service.Service, cfg *config.Config) {
	provider := auth.NewSimpleKeyProvider(cfg.LiveKit.APIKey, cfg.LiveKit.APISecret)

	huma.Register(api, huma.Operation{
		OperationID: "livekit-webhook",
		Method:      http.MethodPost,
		Path:        "/api/livekit/webhook",
		Summary:     "Receive LiveKit room events",
	}, func(ctx context.Context, input *liveKitWebhookInput) (*statusOutput, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "/api/livekit/webhook", bytes.NewReader(input.RawBody))
		if err != nil {
			return nil, &statusError{ErrorMessage: "invalid webhook request", code: http.StatusBadRequest}
		}
		if input.Authorization != "" {
			req.Header.Set("Authorization", input.Authorization)
		}

		event, err := webhook.ReceiveWebhookEvent(req, provider)
		if err != nil {
			return nil, &statusError{ErrorMessage: "invalid webhook signature", code: http.StatusUnauthorized}
		}

		if err := svc.HandleLiveKitWebhook(ctx, event); err != nil {
			return nil, mapServerError(err)
		}

		out := &statusOutput{}
		out.Body.Status = "ok"

		return out, nil
	})
}
