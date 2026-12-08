package transport

import (
	"context"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/service"
)

func registerBotsManage(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "create-bot",
		Method:      http.MethodPost,
		Path:        pathBots,
		Summary:     "Create a bot for the authenticated user",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *botCreateInput) (*botCreateOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		created, err := svc.CreateBot(ctx, user.ID, input.Body.Username, input.Body.DisplayName)
		if err != nil {
			return nil, botError(err)
		}
		var out botCreateOutput
		out.Status = http.StatusCreated
		out.Body.OK = true
		out.Body.Token = created.Token
		out.Body.Bot = service.BotManagedView{
			ID: created.User.ID, Username: created.User.Username,
			DisplayName: created.User.DisplayName, IsActive: created.Bot.IsActive,
			IsMaster: created.Bot.IsMaster,
		}
		return &out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "list-bots",
		Method:      http.MethodGet,
		Path:        pathBots,
		Summary:     "List bots owned by the authenticated user",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*botListOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		bots, err := svc.ListOwnedBots(ctx, user.ID)
		if err != nil {
			return nil, errInternal
		}
		var out botListOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Result = bots
		return &out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "rotate-bot-token",
		Method:      http.MethodPost,
		Path:        "/api/bots/{username}/token",
		Summary:     "Rotate a bot token",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *botTokenInput) (*botTokenOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		token, err := svc.RotateBotToken(ctx, user.ID, input.Username)
		if err != nil {
			return nil, botError(err)
		}
		var out botTokenOutput
		out.Status = http.StatusOK
		out.Body.OK = true
		out.Body.Token = token
		return &out, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "delete-bot",
		Method:      http.MethodDelete,
		Path:        "/api/bots/{username}",
		Summary:     "Delete a bot owned by the authenticated user",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *botDeleteInput) (*statusOutput, error) {
		user, ok := userFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}
		if err := svc.DeleteOwnedBot(ctx, user.ID, input.Username); err != nil {
			return nil, botError(err)
		}

		return &statusOutput{Body: struct {
			Status string `example:"ok" json:"status"`
		}{Status: "deleted"}}, nil
	})
	huma.Register(api, huma.Operation{
		OperationID: "bot-set-display-name",
		Method:      http.MethodPost,
		Path:        "/api/bot-api/setDisplayName",
		Summary:     "Set the bot display name",
	}, func(ctx context.Context, input *botDisplayNameInput) (*botDisplayNameOutput, error) {
		bot, _, err := botFromContext(ctx, svc)
		if err != nil {
			return nil, err
		}
		if err := svc.SetBotDisplayName(ctx, bot.UserID, input.Body.Name); err != nil {
			return nil, botError(err)
		}

		return newBotDisplayNameOutput(), nil
	})
}

type botCreateInput struct {
	Body struct {
		Username    string `json:"username"`
		DisplayName string `json:"displayName,omitempty"`
	}
}

type botCreateOutput struct {
	Status int
	Body   struct {
		OK    bool                   `json:"ok"`
		Bot   service.BotManagedView `json:"bot"`
		Token string                 `json:"token"`
	}
}

func (o *botCreateOutput) GetStatus() int { return o.Status }

type botListOutput struct {
	Status int
	Body   struct {
		OK     bool                     `json:"ok"`
		Result []service.BotManagedView `json:"result"`
	}
}

func (o *botListOutput) GetStatus() int { return o.Status }

type botTokenInput struct {
	Username string `path:"username"`
}

type botDeleteInput struct {
	Username string `path:"username"`
}

type botDisplayNameInput struct {
	Body struct {
		Name string `json:"name"`
	}
}

// botDisplayNameOutput answers exactly {"ok":true}: the Bot API shape of a
// command with no result payload.
type botDisplayNameOutput struct {
	Status int
	Body   struct {
		OK bool `json:"ok"`
	}
}

func (o *botDisplayNameOutput) GetStatus() int { return o.Status }

func newBotDisplayNameOutput() *botDisplayNameOutput {
	var out botDisplayNameOutput
	out.Status = http.StatusOK
	out.Body.OK = true

	return &out
}

type botTokenOutput struct {
	Status int
	Body   struct {
		OK    bool   `json:"ok"`
		Token string `json:"token"`
	}
}

func (o *botTokenOutput) GetStatus() int { return o.Status }
