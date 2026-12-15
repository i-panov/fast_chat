package transport

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/service"
)

// registerFederatedChannels adds channel discovery and subscription routes
// used by peer servers.
func registerFederatedChannels(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "federated-channel-by-handle",
		Method:      http.MethodGet,
		Path:        "/api/federated/channels/by-handle/{handle}",
		Summary:     "Resolve a public channel card for a peer server",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedChannelHandleInput) (*federatedChannelCardOutput, error) {
		card, err := svc.FederatedChannelCard(ctx, input.Handle)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}
		var out federatedChannelCardOutput
		out.Body.Channel = card

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-channel-search",
		Method:      http.MethodGet,
		Path:        "/api/federated/channels/search",
		Summary:     "Search public local channels on behalf of a peer server",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedChannelSearchInput) (*federatedChannelSearchOutput, error) {
		var out federatedChannelSearchOutput
		out.Body.Channels = svc.SearchFederatedChannels(ctx, input.Q)

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-channel-subscribe",
		Method:      http.MethodPost,
		Path:        "/api/federated/channels/subscribe",
		Summary:     "Subscribe a user from a peer server to a public channel",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedChannelSubscribeInput) (*federatedChannelSubscribeOutput, error) {
		peer := federatedServerFromContext(ctx)
		if peer == "" || input.Body.Handle == "" || input.Body.UserID == "" {
			return nil, &statusError{ErrorMessage: "invalid federated channel subscription", code: http.StatusBadRequest}
		}
		snapshot, err := svc.SubscribeFederatedChannel(ctx, peer, input.Body.Handle, input.Body.UserID)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}
		var out federatedChannelSubscribeOutput
		out.Status = http.StatusOK
		out.Body.Channel = snapshot

		return &out, nil
	})
}

type federatedChannelHandleInput struct {
	Handle string `path:"handle"`
}

type federatedChannelSearchInput struct {
	Q string `doc:"Search query" query:"q"`
}

type federatedChannelSearchOutput struct {
	Body struct {
		Channels []service.FederatedChannelCard `json:"channels"`
	}
}

type federatedChannelCardOutput struct {
	Body struct {
		Channel service.FederatedChannelCard `json:"channel"`
	}
}

type federatedChannelSubscribeInput struct {
	Body struct {
		Handle string `json:"handle"`
		UserID string `json:"userId"`
	}
}

type federatedChannelSubscribeOutput struct {
	Status int
	Body   struct {
		Channel service.FederatedChannelSnapshot `json:"channel"`
	}
}

func (o *federatedChannelSubscribeOutput) GetStatus() int { return o.Status }
