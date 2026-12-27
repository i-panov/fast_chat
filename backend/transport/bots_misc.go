package transport

import (
	"context"
	"errors"
	"net/http"
	"sync"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/service"
)

//nolint:funlen // one registration table lists all bot misc endpoints
func registerBotsMisc(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "bot-set-encryption-key",
		Method:      http.MethodPut,
		Path:        "/api/bot-api/encryption-key",
		Summary:     "Enable E2EE and register the bot public key",
	}, func(ctx context.Context, input *botEncryptionInput) (*botOKOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		raw, err := service.DecodePublicKey(input.Body.PublicKey)
		if err != nil {
			return nil, &statusError{ErrorMessage: msgInvalidPublicKey, code: http.StatusBadRequest}
		}
		rawIdentity, identityErr := service.DecodePublicKey(input.Body.IdentityPublicKey)
		if identityErr != nil {
			return nil, &statusError{ErrorMessage: msgInvalidPublicKey, code: http.StatusBadRequest}
		}
		normalized := encodePublicKey(raw)
		normalizedIdentity := encodePublicKey(rawIdentity)
		if err := service.ValidateAccountKeySignature(normalized, normalizedIdentity, input.Body.KeyIdentitySig, 1); err != nil {
			return nil, &statusError{ErrorMessage: msgInvalidPublicKey, code: http.StatusBadRequest}
		}
		if err := svc.SetBotEncryptionKeyWithSig(ctx, bot.UserID, normalized, normalizedIdentity, input.Body.KeyIdentitySig); err != nil {
			return nil, botError(err)
		}
		return newBotOKOutput(), nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-user-device-keys",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/getUserDeviceKeys",
		Summary:     "List the device keys of a user in a bot chat",
	}, func(ctx context.Context, input *botUserKeysInput) (*botUserKeysOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		botChat, err := svc.GetBotChatForUserE(ctx, bot.UserID, input.Body.UserID)
		if err != nil {
			return nil, err
		}
		if botChat == nil {
			return nil, &statusError{ErrorMessage: "bot chat not found", code: http.StatusForbidden}
		}
		devices, err := svc.ListUserDeviceKeys(ctx, input.Body.UserID)
		if err != nil {
			if errors.Is(err, service.ErrUserNotFound) {
				return nil, &statusError{
					ErrorMessage: "recipient has no E2EE key",
					code:         http.StatusNotFound,
				}
			}
			return nil, errInternal
		}
		var out botUserKeysOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result = devices
		return &out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-answer-callback",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/answerCallbackQuery",
		Summary:     "Answer an inline button callback",
	}, func(ctx context.Context, input *botAnswerCallbackInput) (*botOKOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		if err := svc.AnswerBotCallback(
			ctx, bot.UserID, input.Body.CallbackQueryID,
			input.Body.Text, input.Body.ShowAlert,
			input.Body.Encrypted, input.Body.EncryptedPayload,
		); err != nil {
			return nil, botError(err)
		}
		return newBotOKOutput(), nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-chat-callback",
		Method:      http.MethodPost,
		Path:        "/api/bot-chats/{chatId}/callbacks",
		Summary:     "Press an inline button",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *botChatCallbackInput) (*botChatCallbackOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		callback, err := svc.CreateBotCallback(ctx, user.ID, input.ChatID, input.Body.MessageID, input.Body.Data)
		if err != nil {
			return nil, botError(err)
		}
		var out botChatCallbackOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result.CallbackQueryID = callback.ID
		return &out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "open-bot-chat",
		Method:      http.MethodPost,
		Path:        "/api/bot-chats",
		Summary:     "Open a 1-1 chat with a bot",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *openBotChatInput) (*createChatOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		view, err := svc.OpenBotChat(ctx, user.ID, input.Body.Username)
		if err != nil {
			return nil, botError(err)
		}
		var out createChatOutput
		out.Body.Chat = view
		out.Status = http.StatusCreated
		return &out, nil
	})
}

// botPollGuard bounds the number of concurrent long polls per bot. The
// request rate limiter counts entries, not in-flight polls, so without this
// limit a single token could hold hundreds of two-minute polls at once.
var botPollGuard = struct {
	mu     sync.Mutex
	active map[string]struct{}
}{active: make(map[string]struct{})}

// acquireBotPoll reserves the single long-poll slot of a bot.
func acquireBotPoll(botID string) bool {
	botPollGuard.mu.Lock()
	defer botPollGuard.mu.Unlock()

	if _, busy := botPollGuard.active[botID]; busy {
		return false
	}

	botPollGuard.active[botID] = struct{}{}

	return true
}

func releaseBotPoll(botID string) {
	botPollGuard.mu.Lock()
	defer botPollGuard.mu.Unlock()

	delete(botPollGuard.active, botID)
}

type botAnswerCallbackInput struct {
	Body struct {
		CallbackQueryID  string `json:"callback_query_id"` //nolint:tagliatelle // Bot API uses snake_case
		Text             string `json:"text"`
		ShowAlert        bool   `json:"show_alert"` //nolint:tagliatelle // Bot API uses snake_case
		Encrypted        bool   `json:"encrypted,omitempty"`
		EncryptedPayload string `json:"encrypted_payload,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
	}
}

type botChatCallbackInput struct {
	ChatID string `path:"chatId"`
	Body   struct {
		MessageID string `json:"messageId"`
		Data      string `json:"data"`
	}
}

type botChatCallbackOutput struct {
	Status int
	Body   struct {
		OK     bool `json:"ok"`
		Result struct {
			CallbackQueryID string `json:"callback_query_id"` //nolint:tagliatelle // Bot API uses snake_case
		} `json:"result"`
	}
}

func (o *botChatCallbackOutput) GetStatus() int { return o.Status }

type openBotChatInput struct {
	Body struct {
		Username string `json:"username"`
	}
}

func newBotOKOutput() *botOKOutput {
	var out botOKOutput
	out.Status = http.StatusOK
	out.Body.OK = true
	out.Body.Result = true
	return &out
}

type botOKOutput struct {
	Status int
	Body   struct {
		OK     bool `json:"ok"`
		Result bool `json:"result"`
	}
}

func (o *botOKOutput) GetStatus() int { return o.Status }

type botEncryptionInput struct {
	Body struct {
		PublicKey         string `json:"publicKey"`
		IdentityPublicKey string `json:"identityPublicKey"`
		KeyIdentitySig    string `json:"keyIdentitySig,omitempty"`
	}
}

type botUserKeysInput struct {
	Body struct {
		UserID string `json:"userId"`
	}
}

type botUserKeysOutput struct {
	Status int
	Body   struct {
		OK     bool                `json:"ok"`
		Result []service.DeviceKey `json:"result"`
	}
}

func (o *botUserKeysOutput) GetStatus() int { return o.Status }
