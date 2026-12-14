package transport

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/service"
)

// registerBotsChannelKeys exposes the channel key endpoints to bot admins.
// A bot admin needs the wrapped channel key to sign anonymous channel posts.
func registerBotsChannelKeys(api huma.API, svc *service.Service) {
	//nolint:dupl // bot endpoint shape mirrors bots_channels
	huma.Register(api, huma.Operation{
		OperationID: "bot-get-channel-keys",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/getChannelKeys",
		Summary:     "Get the E2EE channel keys of a channel the bot admins",
	}, func(ctx context.Context, input *botChannelKeysInput) (*botChannelKeysOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		keys, err := svc.ChannelKeys(ctx, bot.UserID, input.Body.ChatID)
		if err != nil {
			return nil, botError(err)
		}
		var out botChannelKeysOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result = keys

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "bot-put-channel-key",
		Method:      http.MethodPut,
		Path:        "/api/bot-api/channel-key",
		Summary:     "Publish a new E2EE channel key version for a bot-administered channel",
	}, func(ctx context.Context, input *botPutChannelKeyInput) (*botOKOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		if err := svc.PutChannelKey(ctx, bot.UserID, input.Body.ChatID, &service.ChannelKeyInput{
			Version:              input.Body.Version,
			SignPublicKey:        input.Body.SignPublicKey,
			BoxPublicKey:         input.Body.BoxPublicKey,
			Envelopes:            input.Body.Envelopes,
			PublisherKey:         input.Body.PublisherKey,
			PublisherIdentityKey: input.Body.PublisherIdentityKey,
			PublisherIdentitySig: input.Body.PublisherIdentitySig,
		}); err != nil {
			return nil, botError(err)
		}

		return newBotOKOutput(), nil
	})
}

type botChannelKeysInput struct {
	Body struct {
		ChatID string `json:"chatId"`
	}
}

type botChannelKeysOutput struct {
	Status int
	Body   struct {
		OK     bool                     `json:"ok"`
		Result []service.ChannelKeyView `json:"result"`
	}
}

func (o *botChannelKeysOutput) GetStatus() int { return o.Status }

type botPutChannelKeyInput struct {
	Body struct {
		ChatID               string                       `json:"chatId"`
		Version              int                          `json:"version"`
		SignPublicKey        string                       `json:"signPublicKey"`
		BoxPublicKey         string                       `json:"boxPublicKey"`
		Envelopes            []service.ChannelKeyEnvelope `json:"envelopes"`
		PublisherKey         string                       `json:"publisherKey"`
		PublisherIdentityKey string                       `json:"publisherIdentityKey"`
		PublisherIdentitySig string                       `json:"publisherIdentitySig"`
	}
}
