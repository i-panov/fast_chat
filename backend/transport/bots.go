package transport

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

// pathBots is the bot management collection route; the per-bot routes extend
// it with a username segment.
const pathBots = "/api/bots"

// registerBots registers the Bot API surface. The management, file,
// messaging and miscellaneous groups live in their own files.
func registerBots(api huma.API, st *store.Store, svc *service.Service, fed *federation.Client, cfg *config.Config) {
	registerBotsManage(api, svc)
	registerBotsFiles(api, st, svc, fed, cfg)
	registerBotsMessages(api, svc)
	registerBotsChannels(api, svc)
	registerBotsChannelKeys(api, svc)
	registerBotsMisc(api, svc)
}

func botFromContext(ctx context.Context, svc *service.Service) (*model.Bot, *model.User, error) {
	req, ok := requestFromContext(ctx)
	if !ok {
		return nil, nil, errUnauthorized
	}
	header := req.Header.Get("Authorization")
	token := bearerTokenValue(header)
	if token == header || token == "" {
		return nil, nil, &statusError{ErrorMessage: "bot token required", code: http.StatusUnauthorized}
	}
	bot, user, ok := svc.GetBotByToken(ctx, token)
	if !ok {
		return nil, nil, &statusError{ErrorMessage: "invalid bot token", code: http.StatusUnauthorized}
	}
	// Every Bot API call proves the bot process is alive. getUpdates touches
	// this at the start of the long poll, so the wait is not inactivity.
	svc.TouchBotActivity(ctx, bot)

	return bot, user, nil
}

//nolint:cyclop // the Bot API error mapper has one branch per sentinel
//nolint:gocyclo // one flat mapping table for all bot API errors
func botError(err error) error {
	if mapped := botChannelKeyError(err); mapped != nil {
		return mapped
	}
	switch {
	case errors.Is(err, service.ErrBotUsernameInvalid):
		return &statusError{ErrorMessage: "invalid bot username", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrBotKeysAlreadySet):
		return &statusError{ErrorMessage: "bot E2EE keys are already configured", code: http.StatusConflict}
	case errors.Is(err, service.ErrBotUsernameTaken):
		return &statusError{ErrorMessage: "bot username taken", code: http.StatusConflict}
	case errors.Is(err, service.ErrBotQuotaExceeded):
		return &statusError{ErrorMessage: "bot limit reached", code: http.StatusConflict}
	case errors.Is(err, service.ErrBotUsernameReserved):
		return &statusError{ErrorMessage: "bot username reserved", code: http.StatusConflict}
	case errors.Is(err, service.ErrBotNotActive):
		return &statusError{ErrorMessage: "bot is not active", code: http.StatusForbidden}
	case errors.Is(err, service.ErrChatNotFound), errors.Is(err, service.ErrUserNotFound):
		return &statusError{ErrorMessage: "bot chat not found", code: http.StatusNotFound}
	case errors.Is(err, service.ErrEmptyMessage):
		return &statusError{ErrorMessage: "empty message", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrMessageTooLong):
		return &statusError{ErrorMessage: "message too long", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrInvalidCoordinates):
		return &statusError{ErrorMessage: "invalid coordinates", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrTooManyFiles):
		return &statusError{ErrorMessage: "too many files", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrBotEncryptionRequired), errors.Is(err, service.ErrBotEncryptionForbidden):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusBadRequest}
	case isEncryptedPayloadError(err), errors.Is(err, service.ErrMessageIDInvalid):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusBadRequest}
	case errors.Is(err, service.ErrBotMarkupInvalid):
		return &statusError{ErrorMessage: "invalid inline keyboard", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrBotDisplayNameInvalid):
		return &statusError{ErrorMessage: service.ErrDisplayNameInvalid.Error(), code: http.StatusBadRequest}
	case errors.Is(err, service.ErrBotIdentityRequired):
		return &statusError{ErrorMessage: "bot identity required", code: http.StatusForbidden}
	case errors.Is(err, service.ErrBotCallbackRateLimited):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusTooManyRequests}
	case errors.Is(err, service.ErrBotAnswerTooLong):
		return &statusError{ErrorMessage: "callback answer is too long", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrBotActionInvalid):
		return &statusError{ErrorMessage: "unsupported chat action", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrBotAttachmentRemote):
		return &statusError{ErrorMessage: "inline keyboards and locations are not supported in federated bot chats", code: http.StatusBadRequest}
	case errors.Is(err, service.ErrMessageNotFound):
		return &statusError{ErrorMessage: msgMessageNotFound, code: http.StatusNotFound}
	case errors.Is(err, service.ErrUserBlocked):
		return &statusError{ErrorMessage: "bot was blocked by the user", code: http.StatusForbidden}
	case errors.Is(err, store.ErrBotCallbackAlreadyAnswered):
		return &statusError{ErrorMessage: "callback query is already answered", code: http.StatusConflict}
	case errors.Is(err, store.ErrMessageIDConflict):
		return &statusError{ErrorMessage: "message id already used", code: http.StatusConflict}
	default:
		return errInternal
	}
}

func botChannelKeyError(err error) error {
	switch {
	case errors.Is(err, service.ErrChannelKeyStale):
		return &statusError{ErrorMessage: err.Error(), ErrorCode: "channel-key-stale", code: http.StatusConflict}
	case errors.Is(err, service.ErrChannelKeyNotFound):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusConflict}
	case errors.Is(err, service.ErrInvalidChannelKey), errors.Is(err, service.ErrChannelKeyUnsupported):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusBadRequest}
	case errors.Is(err, service.ErrChannelRoleForbidden), errors.Is(err, service.ErrNotParticipant):
		return &statusError{ErrorMessage: err.Error(), code: http.StatusForbidden}
	default:
		return nil
	}
}
