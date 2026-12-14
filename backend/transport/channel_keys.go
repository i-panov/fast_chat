package transport

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/service"
)

// registerChannelKeys adds the channel-key publication and read operations.
func registerChannelKeys(api huma.API, svc *service.Service) {
	//nolint:dupl // GET endpoint shape mirrors the invite-key listing handlers
	huma.Register(api, huma.Operation{
		OperationID: "list-channel-keys",
		Method:      http.MethodGet,
		Path:        "/api/chats/{id}/channel-keys",
		Summary:     "List the E2EE channel key versions",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *chatPathInput) (*channelKeysOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		keys, err := svc.ChannelKeys(ctx, user.ID, input.ID)
		if err != nil {
			return nil, chatOrInternalError(err)
		}
		var out channelKeysOutput
		out.Body.Keys = keys

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "put-channel-key",
		Method:      http.MethodPut,
		Path:        "/api/chats/{id}/channel-keys",
		Summary:     "Publish a new E2EE channel key version",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *putChannelKeyInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		err := svc.PutChannelKey(ctx, user.ID, input.ID, &service.ChannelKeyInput{
			Version:              input.Body.Version,
			SignPublicKey:        input.Body.SignPublicKey,
			BoxPublicKey:         input.Body.BoxPublicKey,
			Envelopes:            input.Body.Envelopes,
			PublisherKey:         input.Body.PublisherKey,
			PublisherIdentityKey: input.Body.PublisherIdentityKey,
			PublisherIdentitySig: input.Body.PublisherIdentitySig,
		})
		if err != nil {
			return nil, chatOrInternalError(err)
		}

		var out statusOutput
		out.Body.Status = "ok"

		return &out, nil
	})
}

type channelKeysOutput struct {
	Body struct {
		Keys []service.ChannelKeyView `json:"keys"`
	}
}

type putChannelKeyInput struct {
	ID   string `path:"id"`
	Body struct {
		Version              int                          `json:"version"`
		SignPublicKey        string                       `json:"signPublicKey"`
		BoxPublicKey         string                       `json:"boxPublicKey"`
		Envelopes            []service.ChannelKeyEnvelope `json:"envelopes"`
		PublisherKey         string                       `json:"publisherKey"`
		PublisherIdentityKey string                       `json:"publisherIdentityKey"`
		PublisherIdentitySig string                       `json:"publisherIdentitySig"`
	}
}
