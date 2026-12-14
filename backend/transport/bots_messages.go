package transport

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/model"
	"fast_chat/service"
)

//nolint:funlen,gocognit,gocyclo,cyclop,maintidx // one function registers the Bot API messaging surface.
func registerBotsMessages(api huma.API, svc *service.Service) {
	//nolint:dupl // bot endpoint shape mirrors bots_channels
	huma.Register(api, huma.Operation{
		OperationID: "bot-get-chat",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/getChat",
		Summary:     "Get a bot chat",
	}, func(ctx context.Context, input *botChatInput) (*botChatOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		chat, err := svc.GetBotChat(ctx, bot.UserID, input.Body.ChatID)
		if err != nil {
			return nil, botError(err)
		}
		var out botChatOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result = chat
		return &out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-chat-action",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/sendChatAction",
		Summary:     "Send a chat action such as typing",
	}, func(ctx context.Context, input *botChatActionInput) (*botOKOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		if err := svc.BotChatAction(ctx, bot.UserID, input.Body.ChatID, input.Body.Action); err != nil {
			return nil, botError(err)
		}
		return newBotOKOutput(), nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-get-me",
		Method:      http.MethodGet,
		Path:        "/api/bot-api/getMe",
		Summary:     "Return the bot identity",
	}, func(ctx context.Context, _ *struct{}) (*botMeOutput, error) {
		bot, user, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		var out botMeOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result = botMeResult(bot, user)
		return &out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-get-updates",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/getUpdates",
		Summary:     "Long-poll bot updates",
	}, func(ctx context.Context, input *botGetUpdatesInput) (*botUpdatesOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}

		// The rate limiter counts requests on entry, so one token could
		// legally hold hundreds of two-minute polls, each hitting SQLite
		// every 100ms. A second concurrent long poll answers 409 like
		// Telegram: the SDKs know that status and drop the extra poller.
		if !acquireBotPoll(bot.UserID) {
			return nil, &statusError{
				ErrorMessage: "terminated by another getUpdates request",
				code:         http.StatusConflict,
			}
		}
		defer releaseBotPoll(bot.UserID)

		updates, err := svc.PollBotUpdates(ctx, bot.UserID, input.Body.Offset, input.Body.Limit, time.Duration(input.Body.Timeout)*time.Second)
		if err != nil {
			// A cancelled context is the client that disconnected or the
			// server shutting down, not a bot-server failure.
			if ctx.Err() != nil {
				return emptyBotUpdates(), nil
			}

			return nil, &statusError{ErrorMessage: "failed to poll updates", code: http.StatusInternalServerError}
		}
		out := emptyBotUpdates()
		out.Body.Result = make([]map[string]any, 0, len(updates))
		for i := range updates {
			var payload map[string]any
			if err := json.Unmarshal([]byte(updates[i].Payload), &payload); err != nil {
				continue
			}
			payload["update_id"] = updates[i].ID
			out.Body.Result = append(out.Body.Result, payload)
		}
		return out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-send-message",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/sendMessage",
		Summary:     "Send a plaintext message from a bot",
	}, func(ctx context.Context, input *botSendMessageInput) (*botSendMessageOutput, error) {
		bot, user, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		if len(input.Body.Files) > service.MaxMessageFiles {
			return nil, &statusError{ErrorMessage: msgTooManyFiles, code: http.StatusBadRequest}
		}
		var msg *model.Message
		fileIDs := make([]string, 0, len(input.Body.Files))
		for _, file := range input.Body.Files {
			if file.ID != "" {
				fileIDs = append(fileIDs, file.ID)
			}
		}
		if input.Body.Encrypted {
			// The bot signs chatId|messageId|fromId|threadId. A server-chosen
			// id would never match that signature, so encrypted sends must
			// carry the client id explicitly.
			if input.Body.ID == "" {
				return nil, &statusError{
					ErrorMessage: "encrypted message requires id",
					code:         http.StatusBadRequest,
				}
			}
			// E2EE markup/location live inside the encrypted content; the
			// plaintext fields are intentionally ignored. The client id lets
			// the bot bind its signature to the stored message id.
			if len(fileIDs) > 0 {
				msg, err = svc.SendBotEncryptedMessageWithFilesID(
					ctx, bot.UserID, input.Body.ChatID, input.Body.ID,
					input.Body.Text, input.Body.EncryptedPayload, fileIDs,
				)
			} else {
				msg, err = svc.SendBotEncryptedMessageWithID(
					ctx, bot.UserID, input.Body.ChatID, input.Body.ID,
					input.Body.Text, input.Body.EncryptedPayload,
				)
			}
		} else if len(fileIDs) > 0 || input.Body.Location != nil {
			msg, err = svc.SendBotMessageWithFiles(
				ctx, bot.UserID, input.Body.ChatID, input.Body.Text,
				input.Body.ReplyMarkup, fileIDs, false, "", input.Body.Location,
			)
		} else {
			msg, err = svc.SendBotMessage(ctx, bot.UserID, input.Body.ChatID, input.Body.Text, input.Body.ReplyMarkup)
		}
		if err != nil {
			return nil, botError(err)
		}
		return newBotSendOutput(msg, user, http.StatusCreated), nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-edit-message",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/editMessageText",
		Summary:     "Edit a message sent by the bot",
	}, func(ctx context.Context, input *botEditMessageInput) (*botSendMessageOutput, error) {
		bot, user, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		if len(input.Body.Files) > 0 || input.Body.Location != nil {
			return nil, &statusError{ErrorMessage: "edit does not support files or location", code: http.StatusBadRequest}
		}
		msg, err := svc.EditBotMessage(
			ctx, bot.UserID, input.Body.ChatID, input.Body.MessageID,
			input.Body.Text, input.Body.ReplyMarkup,
			input.Body.Encrypted, input.Body.EncryptedPayload,
		)
		if err != nil {
			return nil, botError(err)
		}
		return newBotSendOutput(msg, user, http.StatusOK), nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-delete-message",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/deleteMessage",
		Summary:     "Delete a message sent by the bot",
	}, func(ctx context.Context, input *botDeleteMessageInput) (*botOKOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		if err := svc.DeleteBotMessage(ctx, bot.UserID, input.Body.ChatID, input.Body.MessageID); err != nil {
			return nil, botError(err)
		}
		return newBotOKOutput(), nil
	})
}

type botMeResultType struct {
	ID             string `json:"id"`
	Username       string `json:"username"`
	DisplayName    string `json:"display_name"`    //nolint:tagliatelle // Bot API uses snake_case
	IsBot          bool   `json:"is_bot"`          //nolint:tagliatelle // Bot API uses snake_case
	EncryptionMode string `json:"encryption_mode"` //nolint:tagliatelle // Bot API uses snake_case
}

func botMeResult(bot *model.Bot, user *model.User) botMeResultType {
	return botMeResultType{
		ID: user.ID, Username: user.Username, DisplayName: user.DisplayName,
		IsBot: true, EncryptionMode: bot.EncryptionMode,
	}
}

type botMeOutput struct {
	Status int
	Body   struct {
		OK     bool            `json:"ok"`
		Result botMeResultType `json:"result"`
	}
}

type botGetUpdatesInput struct {
	Body struct {
		Offset  uint64 `json:"offset"`
		Limit   int    `json:"limit"`
		Timeout int    `json:"timeout"`
	}
}

// emptyBotUpdates builds the successful "no updates" answer.
func emptyBotUpdates() *botUpdatesOutput {
	out := &botUpdatesOutput{}
	out.Status = http.StatusOK
	out.Body.OK = true
	out.Body.Result = []map[string]any{}

	return out
}

type botUpdatesOutput struct {
	Status int
	Body   struct {
		OK     bool             `json:"ok"`
		Result []map[string]any `json:"result"`
	}
}

type botSendMessageInput struct {
	Body struct {
		ID               string                      `json:"id,omitempty"`
		ChatID           string                      `json:"chat_id"` //nolint:tagliatelle // Bot API uses snake_case
		Text             string                      `json:"text"`
		ReplyMarkup      *model.InlineKeyboardMarkup `json:"reply_markup,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
		Files            []botFileRef                `json:"files,omitempty"`
		Location         *model.Location             `json:"location,omitempty"`
		Encrypted        bool                        `json:"encrypted,omitempty"`
		EncryptedPayload string                      `json:"encrypted_payload,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
	}
}

type botFileRef struct {
	ID string `json:"id"`
}

type botEditMessageInput struct {
	Body struct {
		ChatID           string                      `json:"chat_id"`    //nolint:tagliatelle // Bot API uses snake_case
		MessageID        string                      `json:"message_id"` //nolint:tagliatelle // Bot API uses snake_case
		Text             string                      `json:"text"`
		ReplyMarkup      *model.InlineKeyboardMarkup `json:"reply_markup,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
		Files            []botFileRef                `json:"files,omitempty"`
		Location         *model.Location             `json:"location,omitempty"`
		Encrypted        bool                        `json:"encrypted,omitempty"`
		EncryptedPayload string                      `json:"encrypted_payload,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
	}
}

type botDeleteMessageInput struct {
	Body struct {
		ChatID    string `json:"chat_id"`    //nolint:tagliatelle // Bot API uses snake_case
		MessageID string `json:"message_id"` //nolint:tagliatelle // Bot API uses snake_case
	}
}

func (o *botMeOutput) GetStatus() int { return o.Status }

func (o *botUpdatesOutput) GetStatus() int { return o.Status }

type botSendMessageOutput struct {
	Status int
	Body   struct {
		OK     bool           `json:"ok"`
		Result *botMessageDTO `json:"result"`
	}
}

func (o *botSendMessageOutput) GetStatus() int { return o.Status }

func newBotSendOutput(msg *model.Message, user *model.User, status int) *botSendMessageOutput {
	var out botSendMessageOutput
	out.Status = status
	out.Body.OK = true
	out.Body.Result = botMessageDTOFrom(msg, user)
	return &out
}

type botMessageDTO struct {
	MessageID        string                      `json:"message_id"` //nolint:tagliatelle // Bot API uses snake_case
	ChatID           string                      `json:"chat_id"`    //nolint:tagliatelle // Bot API uses snake_case
	From             botMessageUser              `json:"from"`
	Text             string                      `json:"text"`
	Encrypted        bool                        `json:"encrypted,omitempty"`
	EncryptedPayload string                      `json:"encrypted_payload,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
	Date             time.Time                   `json:"date"`
	ReplyMarkup      *model.InlineKeyboardMarkup `json:"reply_markup,omitempty"` //nolint:tagliatelle // Bot API uses snake_case
	Files            []model.FileInfo            `json:"files,omitempty"`
	Location         *model.Location             `json:"location,omitempty"`
}

type botMessageUser struct {
	ID             string `json:"id"`
	Username       string `json:"username"`
	DisplayName    string `json:"display_name"`    //nolint:tagliatelle // Bot API uses snake_case
	IsBot          bool   `json:"is_bot"`          //nolint:tagliatelle // Bot API uses snake_case
	EncryptionMode string `json:"encryption_mode"` //nolint:tagliatelle // Bot API uses snake_case
}

func botMessageDTOFrom(msg *model.Message, user *model.User) *botMessageDTO {
	return &botMessageDTO{
		MessageID: msg.ID, ChatID: msg.ChatID,
		From: botMessageUser{ID: user.ID, Username: user.Username, DisplayName: user.DisplayName, IsBot: true},
		Text: msg.Text, Encrypted: msg.Encrypted, EncryptedPayload: msg.EncryptedPayload,
		Date: msg.CreatedAt, ReplyMarkup: msg.ReplyMarkup,
		Files: msg.Files, Location: msg.Location,
	}
}

type botChatInput struct {
	Body struct {
		ChatID string `json:"chat_id"` //nolint:tagliatelle // Bot API uses snake_case
	}
}

type botChatOutput struct {
	Status int
	Body   struct {
		OK     bool                `json:"ok"`
		Result service.BotChatInfo `json:"result"`
	}
}

func (o *botChatOutput) GetStatus() int { return o.Status }

type botChatActionInput struct {
	Body struct {
		ChatID string `json:"chat_id"` //nolint:tagliatelle // Bot API uses snake_case
		Action string `json:"action"`
	}
}
