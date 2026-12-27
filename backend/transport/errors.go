package transport

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/calls"
	"fast_chat/service"
	"fast_chat/store"
)

const (
	msgFileNotFound         = "file not found"
	msgStorageQuotaExceeded = "storage quota exceeded"
	msgInvalidPublicKey     = "invalid public key"
	msgFailedParseRemote    = "failed to parse remote response"
	msgSessionRequired      = "session required"
	msgInvalidBackup        = "invalid backup"
	msgNotGroup             = "not a group"
	msgInternalError        = "internal error"
)

// statusError implements huma.StatusError using the pre-migration error
// shape. Huma serializes errors via reflection on exported fields, so the
// JSON output is `{"error": "<msg>"}` — matching the old writeError format.
type statusError struct {
	ErrorMessage string `doc:"Human-readable error message" json:"error"` //nolint:tagliatelle // pre-migration `error` key required
	// ErrorCode is the machine-readable reason of the error. It is set only
	// where the status is not enough to tell two errors apart, and it is
	// left empty everywhere else, so the other bodies stay as they were.
	ErrorCode string `doc:"Machine-readable reason" json:"code,omitempty"` //nolint:tagliatelle // the key is the contract with the client
	code      int
}

func (e *statusError) Error() string {
	return e.ErrorMessage
}

func (e *statusError) GetStatus() int {
	return e.code
}

func init() {
	// Override Huma's default RFC 9457 error model with the pre-migration shape.
	huma.NewError = func(status int, message string, _ ...error) huma.StatusError {
		return &statusError{ErrorMessage: message, code: status}
	}
}

// newHumaConfig builds a Huma config that mirrors the pre-migration transport: the
// default `$schema` link transformer is disabled so JSON responses are
// byte-identical to the old handler output (no `$schema` field).
func newHumaConfig(title, version string) huma.Config {
	cfg := huma.DefaultConfig(title, version)

	// DefaultConfig registers a create-hook that appends the JSON Schema link
	// transformer when the API is constructed. Dropping the hooks prevents
	// exactly that transformer; anything added later to cfg.Transformers is
	// still honored. (If a future huma version ships important default hooks,
	// revisit this.)
	cfg.CreateHooks = nil

	// The OpenAPI spec is served publicly: the server is open source, so the
	// API surface is public knowledge anyway, and self-documentation is a
	// feature for client developers.
	//
	// DocsPath stays empty — huma's renderer hardcodes a third-party CDN; the
	// UI is served by registerDocs with vendored assets instead. SchemasPath
	// stays empty too: it only serves $schema references produced by the link
	// transformer, which is disabled (pre-migration byte-parity), so the route would
	// answer null for unknown names and nothing links to it. The Stoplight UI
	// reads the self-contained /openapi.json.
	cfg.DocsPath = ""
	cfg.SchemasPath = ""

	return cfg
}

// MapError maps a service sentinel error to a Huma status error, mirroring the
// pre-migration handler error mappers (chatError, messageError, federateError,
// writeAuthError). Returns nil for unrecognized errors so the caller can log
// and return a generic 500.
func MapError(err error) huma.StatusError { //nolint:ireturn // huma.StatusError is the required interface
	if err == nil {
		return nil
	}

	// Struct-based errors first (errors.As).
	mnf, _ := errors.AsType[*service.GroupMemberNotFoundError](err)
	if mnf != nil {
		return &statusError{ErrorMessage: mnf.Error(), code: http.StatusNotFound}
	}

	// E2E payload validation errors (share the same status/message pattern).
	if isEncryptedPayloadError(err) {
		return &statusError{ErrorMessage: err.Error(), code: http.StatusBadRequest}
	}

	// Sentinel errors by domain, matched via errors.Is so wrapped sentinels
	// (fmt.Errorf("ctx: %w", err)) are handled correctly.
	for _, pair := range sentinelErrors {
		if errors.Is(err, pair.sentinel) {
			return pair.target
		}
	}

	return nil
}

// mapFederatedCallError maps call-registry misses and expiries to 410 Gone
// in the federated context: a missing shadow means the ringing window passed
// or the owner already ended the call, so the peer must stop retrying instead
// of treating the call as never-existed. A busy callee and a wrong peer keep
// the shared mappings (409 busy-callee via calls.ErrBusyCallee, 403 via
// service.ErrNotParticipant). Anything else passes through unchanged for
// federatedOrInternalError.
func mapFederatedCallError(err error) error {
	if err == nil {
		return nil
	}

	if errors.Is(err, calls.ErrExpired) {
		return &statusError{ErrorMessage: "call was not answered in time", code: http.StatusGone}
	}

	if errors.Is(err, calls.ErrNotFound) || errors.Is(err, service.ErrCallNotFound) {
		return &statusError{ErrorMessage: "call not found", code: http.StatusGone}
	}

	if errors.Is(err, service.ErrUserBlocked) {
		return &statusError{ErrorMessage: "user is blocked", code: http.StatusForbidden}
	}

	return err
}

// mapServerError translates a service error to a Huma status error, defaulting
// to a generic 500 for unmapped errors (mirroring the pre-migration transport, which
// logged and wrote 500 "internal error").
func mapServerError(err error) huma.StatusError { //nolint:ireturn // huma.StatusError is the required interface
	if se := MapError(err); se != nil {
		return se
	}

	slog.Error("huma: unmapped service error", "err", err)

	return &statusError{ErrorMessage: msgInternalError, code: http.StatusInternalServerError}
}

func isEncryptedPayloadError(err error) bool {
	return errors.Is(err, service.ErrMissingEncryptedPayload) ||
		errors.Is(err, service.ErrEncryptedPayloadTooLarge) ||
		errors.Is(err, service.ErrInvalidEncryptedPayload) ||
		errors.Is(err, service.ErrUnsupportedPayloadVersion) ||
		errors.Is(err, service.ErrInvalidNonce) ||
		errors.Is(err, service.ErrMissingEnvelopes) ||
		errors.Is(err, service.ErrMissingAuthorEnvelopes) ||
		errors.Is(err, service.ErrEmptyKeyID) ||
		errors.Is(err, service.ErrInvalidBox) ||
		errors.Is(err, service.ErrChannelPayloadRequired)
}

// sentinelErrPair links a service sentinel to its Huma status error.
type sentinelErrPair struct {
	sentinel error
	target   *statusError
}

// errThreadNotFound is shared by the sentinel mapping and the handlers that
// reject a thread id directly, so the wire message stays identical.
var errThreadNotFound = &statusError{ErrorMessage: "thread not found", code: http.StatusNotFound}

var sentinelErrors = []sentinelErrPair{
	{
		sentinel: service.ErrInvalidIceServers,
		target:   &statusError{ErrorMessage: "invalid ice servers", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrIntentIDInvalid,
		target:   &statusError{ErrorMessage: service.ErrIntentIDInvalid.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrFederationPolicyInvalid,
		target:   &statusError{ErrorMessage: "invalid federation policy", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrBotGroupMember,
		target:   &statusError{ErrorMessage: "bots can only be used in 1-1 chats", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrBotEncryptionRequired,
		target:   &statusError{ErrorMessage: service.ErrBotEncryptionRequired.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrBotEncryptionForbidden,
		target:   &statusError{ErrorMessage: service.ErrBotEncryptionForbidden.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrBotMarkupInvalid,
		target:   &statusError{ErrorMessage: service.ErrBotMarkupInvalid.Error(), code: http.StatusBadRequest},
	},
	// Auth domain.
	{
		sentinel: service.ErrInvalidEmail,
		target:   &statusError{ErrorMessage: "invalid email", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrEmailNotAllowed,
		target:   &statusError{ErrorMessage: "email not allowed", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrEmailSendFailed,
		target:   &statusError{ErrorMessage: "failed to send email", code: http.StatusInternalServerError},
	},
	{
		sentinel: service.ErrUserBanned,
		target:   &statusError{ErrorMessage: "account banned", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrInvalidCode,
		target:   &statusError{ErrorMessage: "invalid code", code: http.StatusUnauthorized},
	},
	{
		sentinel: service.ErrInvalidSetupToken,
		target:   &statusError{ErrorMessage: "invalid setup token", code: http.StatusUnauthorized},
	},
	{
		sentinel: service.ErrNickInvalid,
		target:   &statusError{ErrorMessage: service.ErrNickInvalid.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrDisplayNameInvalid,
		target:   &statusError{ErrorMessage: service.ErrDisplayNameInvalid.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrNicknameTaken,
		target:   &statusError{ErrorMessage: "nickname already taken", code: http.StatusConflict},
	},
	{
		sentinel: service.ErrEmailAlreadyTaken,
		target:   &statusError{ErrorMessage: "email already registered", code: http.StatusConflict},
	},
	{
		sentinel: service.ErrInternal,
		target:   &statusError{ErrorMessage: msgInternalError, code: http.StatusInternalServerError},
	},

	// Chat domain.
	{
		sentinel: service.ErrChatNotFound,
		target:   &statusError{ErrorMessage: msgChatNotFound, code: http.StatusNotFound},
	},
	{
		sentinel: service.ErrUserNotFound,
		target:   &statusError{ErrorMessage: msgUserNotFound, code: http.StatusNotFound},
	},
	{
		sentinel: service.ErrWithUserRequired,
		target:   &statusError{ErrorMessage: "withUserId required for private chat", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChatWithSelf,
		target:   &statusError{ErrorMessage: "cannot chat with yourself", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrGroupNameInvalid,
		target:   &statusError{ErrorMessage: "group name must be 1-60 characters", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelReadOnly,
		target:   &statusError{ErrorMessage: "only the channel owner and admins can post", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrChannelNameInvalid,
		target:   &statusError{ErrorMessage: "channel name must be 1-60 characters", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelDescriptionInvalid,
		target:   &statusError{ErrorMessage: "channel description must be at most 255 characters", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelModeInvalid,
		target:   &statusError{ErrorMessage: "channel encryption mode must be server or e2ee", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelPlaintextRequired,
		target:   &statusError{ErrorMessage: service.ErrChannelPlaintextRequired.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelRoleInvalid,
		target:   &statusError{ErrorMessage: "role must be admin or subscriber", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelRoleForbidden,
		target:   &statusError{ErrorMessage: "only the channel owner can change roles", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrNotChannel,
		target:   &statusError{ErrorMessage: "not a channel", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelOwnerImmutable,
		target:   &statusError{ErrorMessage: "the channel owner's role cannot be changed", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrInviteInvalid,
		target:   &statusError{ErrorMessage: "invite expiry and max-uses must be positive", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelHandleInvalid,
		target:   &statusError{ErrorMessage: "channel handle must be 3-32 lowercase letters, digits or underscores", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrHandleTaken,
		target:   &statusError{ErrorMessage: "handle is already taken", code: http.StatusConflict},
	},
	{
		sentinel: store.ErrInviteNotFound,
		target:   &statusError{ErrorMessage: "invite not found", code: http.StatusNotFound},
	},
	{
		sentinel: store.ErrInviteRevoked,
		target:   &statusError{ErrorMessage: "invite revoked", code: http.StatusGone},
	},
	{
		sentinel: store.ErrInviteExpired,
		target:   &statusError{ErrorMessage: "invite expired", code: http.StatusGone},
	},
	{
		sentinel: store.ErrInviteExhausted,
		target:   &statusError{ErrorMessage: "invite exhausted", code: http.StatusGone},
	},
	{
		sentinel: store.ErrInviteNotChannel,
		target:   &statusError{ErrorMessage: "invites are for channels only", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelFull,
		target:   &statusError{ErrorMessage: "channel has reached its subscriber limit", code: http.StatusConflict},
	},
	{
		sentinel: service.ErrChannelKeyUnsupported,
		target:   &statusError{ErrorMessage: service.ErrChannelKeyUnsupported.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrInvalidChannelKey,
		target:   &statusError{ErrorMessage: service.ErrInvalidChannelKey.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrChannelKeyStale,
		target: &statusError{
			ErrorMessage: service.ErrChannelKeyStale.Error(),
			ErrorCode:    "channel-key-stale",
			code:         http.StatusConflict,
		},
	},
	{
		sentinel: service.ErrChannelKeyNotFound,
		target:   &statusError{ErrorMessage: service.ErrChannelKeyNotFound.Error(), code: http.StatusConflict},
	},
	{
		sentinel: service.ErrChannelRemoteUnavailable,
		target:   &statusError{ErrorMessage: service.ErrChannelRemoteUnavailable.Error(), code: http.StatusServiceUnavailable},
	},
	{
		sentinel: service.ErrTooManyMembers,
		target:   &statusError{ErrorMessage: "too many members", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrGroupRemoteMemb,
		target:   &statusError{ErrorMessage: "group chat members must be on the same server", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrUserIDRequired,
		target:   &statusError{ErrorMessage: "userId required", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrRemoteMember,
		target:   &statusError{ErrorMessage: "members must be on the same server", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrFileIDRequired,
		target:   &statusError{ErrorMessage: "fileId required", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrFileNotFound,
		target:   &statusError{ErrorMessage: msgFileNotFound, code: http.StatusNotFound},
	},
	{
		sentinel: service.ErrUploadQuotaExceeded,
		target:   &statusError{ErrorMessage: msgStorageQuotaExceeded, code: http.StatusRequestEntityTooLarge},
	},

	// Message domain.
	{
		sentinel: service.ErrThreadNotFound,
		target:   errThreadNotFound,
	},
	{
		sentinel: service.ErrMessageNotFound,
		target:   &statusError{ErrorMessage: msgMessageNotFound, code: http.StatusNotFound},
	},
	{
		sentinel: service.ErrInvalidReaction,
		target:   &statusError{ErrorMessage: "invalid reaction", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrUserBlocked,
		target:   &statusError{ErrorMessage: "user is blocked", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrCannotBlockSelf,
		target:   &statusError{ErrorMessage: "cannot block yourself", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrEmptyMessage,
		target:   &statusError{ErrorMessage: "empty message", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrMessageTooLong,
		target:   &statusError{ErrorMessage: "message too long", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrMessageIDInvalid,
		target:   &statusError{ErrorMessage: service.ErrMessageIDInvalid.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrInvalidCoordinates,
		target:   &statusError{ErrorMessage: "invalid coordinates", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrTooManyFiles,
		target:   &statusError{ErrorMessage: msgTooManyFiles, code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrNotYourMessage,
		target:   &statusError{ErrorMessage: "not your message", code: http.StatusForbidden},
	},
	{
		sentinel: store.ErrMessageIDConflict,
		target:   &statusError{ErrorMessage: "message id already used", code: http.StatusConflict},
	},
	{
		sentinel: service.ErrEditingNotAllowed,
		target:   &statusError{ErrorMessage: "editing not allowed", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrEditWindowExpired,
		target:   &statusError{ErrorMessage: "edit window expired", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrDeletingNotAllowed,
		target:   &statusError{ErrorMessage: "deleting not allowed", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrDeleteWindowExpired,
		target:   &statusError{ErrorMessage: "delete window expired", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrDeleteForbidden,
		target:   &statusError{ErrorMessage: "forbidden", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrThreadOnThread,
		target:   &statusError{ErrorMessage: "cannot create thread on a thread message", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrThreadAlreadyExists,
		target:   &statusError{ErrorMessage: "thread already exists", code: http.StatusConflict},
	},
	{
		sentinel: service.ErrReadInputRequired,
		target:   &statusError{ErrorMessage: "messageIds and chatId are required", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrTooManyReadIDs,
		target:   &statusError{ErrorMessage: msgTooManyMessageIDs, code: http.StatusBadRequest},
	},

	// Federation domain.
	{
		sentinel: service.ErrFederatedChatMembers,
		target:   &statusError{ErrorMessage: "federated chat must have exactly 2 members", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrFederatedMembersNotValid,
		target:   &statusError{ErrorMessage: "members must belong to federation endpoints", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrFederatedFromNotRemote,
		target:   &statusError{ErrorMessage: "fromId does not belong to remote server", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrFederatedAuthorNotRemote,
		target:   &statusError{ErrorMessage: "message author does not belong to remote server", code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrFederatedIDRequired,
		target:   &statusError{ErrorMessage: "id is required", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrFederatedIDInvalid,
		target:   &statusError{ErrorMessage: service.ErrFederatedIDInvalid.Error(), code: http.StatusBadRequest},
	},

	// Key domain.
	{
		sentinel: service.ErrInvalidPublicKey,
		target:   &statusError{ErrorMessage: "invalid public key", code: http.StatusBadRequest},
	},

	// Call domain.
	{
		sentinel: service.ErrCallNotFound,
		target:   errCallNotFound,
	},
	{
		sentinel: service.ErrNotParticipant,
		target: &statusError{
			ErrorMessage: "not a participant of the call",
			ErrorCode:    "not-participant",
			code:         http.StatusForbidden,
		},
	},
	{
		sentinel: service.ErrNotPrivateChat,
		target:   &statusError{ErrorMessage: "calls are only possible in a private chat", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrCallWithSelf,
		target:   &statusError{ErrorMessage: "cannot call yourself", code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrRemoteCallee,
		target: &statusError{
			ErrorMessage: "federated calls are unavailable",
			ErrorCode:    "federation-unavailable",
			code:         http.StatusForbidden,
		},
	},
	{
		sentinel: service.ErrCallRateLimited,
		target:   &statusError{ErrorMessage: service.ErrCallRateLimited.Error(), code: http.StatusTooManyRequests},
	},
	{
		sentinel: service.ErrEmptyOffer,
		target:   &statusError{ErrorMessage: "the offer of a call is empty", code: http.StatusBadRequest},
	},
	{
		sentinel: calls.ErrInvalidProof,
		target:   &statusError{ErrorMessage: "invalid call signature proof", code: http.StatusBadRequest},
	},
	{
		sentinel: calls.ErrEmptyAnswer,
		target:   &statusError{ErrorMessage: "the answer of a call is empty", code: http.StatusBadRequest},
	},

	// Group calls.
	{
		sentinel: service.ErrGroupCallBotMember,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallBotMember.Error(),
			ErrorCode:    "group-call-has-bot",
			code:         http.StatusForbidden,
		},
	},
	{
		sentinel: service.ErrGroupCallNotFederated,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallNotFederated.Error(),
			ErrorCode:    "group-call-not-federated",
			code:         http.StatusServiceUnavailable,
		},
	},
	{
		sentinel: service.ErrGroupCallFull,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallFull.Error(),
			ErrorCode:    "group-call-full",
			code:         http.StatusConflict,
		},
	},
	{
		sentinel: service.ErrGroupCallNotGroup,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallNotGroup.Error(),
			ErrorCode:    errorCodeGroupCallNotGroup,
			code:         http.StatusBadRequest,
		},
	},
	{
		sentinel: service.ErrGroupCallSFUUnavailable,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallSFUUnavailable.Error(),
			ErrorCode:    "group-call-unavailable",
			code:         http.StatusServiceUnavailable,
		},
	},
	{
		sentinel: service.ErrGroupCallUnavailable,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallUnavailable.Error(),
			ErrorCode:    "group-call-unavailable",
			code:         http.StatusServiceUnavailable,
		},
	},
	{
		sentinel: service.ErrGroupCallNotFound,
		target:   &statusError{ErrorMessage: service.ErrGroupCallNotFound.Error(), code: http.StatusNotFound},
	},
	{
		sentinel: service.ErrGroupCallEnded,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallEnded.Error(),
			ErrorCode:    "group-call-ended",
			code:         http.StatusConflict,
		},
	},
	{
		sentinel: service.ErrGroupCallNotActive,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallNotActive.Error(),
			ErrorCode:    "group-call-ended",
			code:         http.StatusConflict,
		},
	},
	{
		sentinel: service.ErrGroupCallKeyStale,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallKeyStale.Error(),
			ErrorCode:    "group-call-key-stale",
			code:         http.StatusConflict,
		},
	},
	{
		sentinel: service.ErrGroupCallKeyForbidden,
		target:   &statusError{ErrorMessage: service.ErrGroupCallKeyForbidden.Error(), code: http.StatusForbidden},
	},
	{
		sentinel: service.ErrGroupCallKeyNotFound,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallKeyNotFound.Error(),
			ErrorCode:    "group-call-key-not-found",
			code:         http.StatusNotFound,
		},
	},
	{
		sentinel: store.ErrSystemMessageReadOnly,
		target:   &statusError{ErrorMessage: store.ErrSystemMessageReadOnly.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrInvalidGroupCallEnvelopes,
		target:   &statusError{ErrorMessage: service.ErrInvalidGroupCallEnvelopes.Error(), code: http.StatusBadRequest},
	},
	{
		sentinel: service.ErrInvalidGroupCallEvent,
		target: &statusError{
			ErrorMessage: service.ErrInvalidGroupCallEvent.Error(),
			ErrorCode:    "invalid-group-call-event",
			code:         http.StatusBadRequest,
		},
	},

	// Call registry.
	{
		sentinel: calls.ErrBusyCaller,
		target: &statusError{
			ErrorMessage: "you are already in a call",
			ErrorCode:    "busy-caller",
			code:         http.StatusConflict,
		},
	},
	{
		sentinel: calls.ErrBusyCallee,
		target: &statusError{
			ErrorMessage: "the callee is already in a call",
			ErrorCode:    "busy-callee",
			code:         http.StatusConflict,
		},
	},
	{
		sentinel: calls.ErrBusy,
		target:   &statusError{ErrorMessage: "user is already in a call", code: http.StatusConflict},
	},
	{
		sentinel: calls.ErrNotFound,
		target:   errCallNotFound,
	},
	{
		sentinel: calls.ErrNotRinging,
		target:   &statusError{ErrorMessage: "call is not ringing", code: http.StatusConflict},
	},
	{
		sentinel: calls.ErrEnded,
		target:   &statusError{ErrorMessage: "call is already ended", code: http.StatusConflict},
	},
	{
		sentinel: calls.ErrExpired,
		target:   &statusError{ErrorMessage: "call was not answered in time", code: http.StatusConflict},
	},
	{
		sentinel: calls.ErrOfferTooLarge,
		target:   &statusError{ErrorMessage: "call offer is too large", code: http.StatusRequestEntityTooLarge},
	},
	{
		sentinel: calls.ErrAnswerTooLarge,
		target:   &statusError{ErrorMessage: "call answer is too large", code: http.StatusRequestEntityTooLarge},
	},
	{
		sentinel: calls.ErrICECandidateTooLarge,
		target:   &statusError{ErrorMessage: "ICE candidate is too large", code: http.StatusRequestEntityTooLarge},
	},
}
