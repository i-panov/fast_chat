package transport

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/service"
)

func registerBotsChannels(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "bot-get-my-channels",
		Method:      http.MethodGet,
		Path:        "/api/bot-api/getMyChannels",
		Summary:     "List channels where the bot is an admin",
	}, func(ctx context.Context, _ *struct{}) (*botChannelsOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		channels := svc.ListBotChannels(ctx, bot.UserID)
		var out botChannelsOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result = channels
		return &out, nil
	})

	//nolint:dupl // bot endpoint shape mirrors bots_messages
	huma.Register(api, huma.Operation{
		OperationID: "bot-get-channel-device-keys",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/getChannelDeviceKeys",
		Summary:     "Get subscriber device keys of a channel the bot admins",
	}, func(ctx context.Context, input *botChannelDeviceKeysInput) (*botChannelDeviceKeysOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		keys, err := svc.ChannelSubscriberDeviceKeys(ctx, bot.UserID, input.Body.ChatID)
		if err != nil {
			return nil, botError(err)
		}
		var out botChannelDeviceKeysOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result = keys
		return &out, nil
	})
}

type botChannelsOutput struct {
	Status int
	Body   struct {
		OK     bool               `json:"ok"`
		Result []service.ChatView `json:"result"`
	}
}

func (o *botChannelsOutput) GetStatus() int { return o.Status }

type botChannelDeviceKeysInput struct {
	Body struct {
		ChatID string `json:"chatId"`
	}
}

type botChannelDeviceKeysOutput struct {
	Status int
	Body   struct {
		OK     bool                            `json:"ok"`
		Result []service.ChannelSubscriberKeys `json:"result"`
	}
}

func (o *botChannelDeviceKeysOutput) GetStatus() int { return o.Status }
