package transport

import (
	"context"
	"encoding/base64"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/model"
	"fast_chat/push"
	"fast_chat/service"
	"fast_chat/store"
)

// Push subscription bounds. The p256dh key is a 65-byte uncompressed P-256
// point and the auth secret is 16 bytes (both base64url from the browser);
// the string cap only leaves headroom for padding/variant differences.
const (
	maxPushSubscriptionsPerUser = 20
	maxPushEndpointLen          = 2048
	maxPushKeyLen               = 256
	pushP256DHKeyLen            = 65
	pushAuthSecretLen           = 16
)

// validPushKey reports whether key decodes (any common base64 variant) to
// exactly the expected number of bytes.
func validPushKey(key string, decodedLen int) bool {
	if key == "" || len(key) > maxPushKeyLen {
		return false
	}

	encodings := []*base64.Encoding{
		base64.RawURLEncoding,
		base64.URLEncoding,
		base64.RawStdEncoding,
		base64.StdEncoding,
	}

	for _, enc := range encodings {
		if raw, err := enc.DecodeString(key); err == nil && len(raw) == decodedLen {
			return true
		}
	}

	return false
}

const invalidPushKeysMessage = "invalid push subscription keys"

// validatePushSubscription checks endpoint trust and key shape for either a
// Web Push endpoint or an ntfy/Unified Push endpoint under the configured base.
func validatePushSubscription(endpoint, p256dh, auth, ntfyURL string) string {
	isNtfy := push.IsNtfyEndpoint(endpoint, ntfyURL)
	if endpoint == "" {
		return "endpoint, p256dh, and auth are required"
	}
	if len(endpoint) > maxPushEndpointLen || !service.IsValidPushEndpointWithNtfy(endpoint, ntfyURL) {
		return "invalid push endpoint"
	}
	if !isNtfy && (p256dh == "" || auth == "") {
		return "endpoint, p256dh, and auth are required"
	}
	if isNtfy {
		if p256dh != "" && !validPushKey(p256dh, pushP256DHKeyLen) {
			return invalidPushKeysMessage
		}
		if auth != "" && !validPushKey(auth, pushAuthSecretLen) {
			return invalidPushKeysMessage
		}
		return ""
	}
	if !validPushKey(p256dh, pushP256DHKeyLen) || !validPushKey(auth, pushAuthSecretLen) {
		return invalidPushKeysMessage
	}
	return ""
}

// RegisterPush adds the web-push and Unified Push/ntfy subscription operations.
func RegisterPush(api huma.API, st *store.Store, svc *service.Service, pushPublicKey func() (string, bool), ntfyURL string) {
	huma.Register(api, huma.Operation{
		OperationID: "vapid-public-key",
		Method:      http.MethodGet,
		Path:        "/api/push/vapid-public-key",
		Summary:     "Public VAPID key for web push",
	}, func(_ context.Context, _ *struct{}) (*vapidKeyOutput, error) {
		if pushPublicKey == nil {
			return nil, &statusError{ErrorMessage: "push not configured", code: http.StatusNotFound}
		}

		key, configured := pushPublicKey()
		if !configured {
			return nil, &statusError{ErrorMessage: "push not configured", code: http.StatusNotFound}
		}

		return &vapidKeyOutput{Body: struct {
			PublicKey string `json:"publicKey"`
		}{PublicKey: key}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "subscribe-push",
		Method:      http.MethodPost,
		Path:        "/api/push/subscribe",
		Summary:     "Register a web-push subscription",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *subscribePushInput) (*subscribePushOutput, error) {
		user, ok := sessionFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		if validationError := validatePushSubscription(
			input.Body.Endpoint,
			input.Body.P256DH,
			input.Body.Auth,
			ntfyURL,
		); validationError != "" {
			return nil, &statusError{ErrorMessage: validationError, code: http.StatusBadRequest}
		}

		// Quota: re-subscribing the same endpoint refreshes it, but new
		// endpoints past the cap are rejected instead of growing the table
		// without bound. A read failure fails closed: skipping the quota on
		// a transient DB error would let the table grow past the cap.
		subs, err := st.GetPushSubscriptionsByUser(ctx, user.ID)
		if err != nil {
			slog.Error("failed to read push subscriptions", "err", err)
			return nil, &statusError{ErrorMessage: "failed to save subscription", code: http.StatusInternalServerError}
		}
		known := false

		for i := range subs {
			if subs[i].Endpoint == input.Body.Endpoint {
				known = true
				break
			}
		}

		if !known && len(subs) >= maxPushSubscriptionsPerUser {
			return nil, &statusError{ErrorMessage: "too many push subscriptions", code: http.StatusBadRequest}
		}
		payloadSecret := strings.TrimSpace(input.Body.PayloadSecret)
		if payloadSecret != "" {
			if _, err := push.DecodePayloadSecret(payloadSecret); err != nil {
				return nil, &statusError{ErrorMessage: "invalid push payload secret", code: http.StatusBadRequest}
			}
		}

		sub, err := st.AddPushSubscriptionWithSecretForSession(
			ctx, user.ID, user.SessionID, input.Body.Endpoint, input.Body.P256DH, input.Body.Auth, payloadSecret,
		)
		if err != nil {
			if errors.Is(err, store.ErrPushEndpointInUse) {
				return nil, &statusError{ErrorMessage: "push endpoint is already subscribed", code: http.StatusConflict}
			}
			slog.Error("failed to save push subscription", "err", err)
			return nil, &statusError{ErrorMessage: "failed to save subscription", code: http.StatusInternalServerError}
		}

		var out subscribePushOutput
		out.Body.Subscription = sub

		return &out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "unsubscribe-push",
		Method:      http.MethodDelete,
		Path:        "/api/push/subscribe",
		Summary:     "Remove a web-push subscription",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, input *unsubscribePushInput) (*statusOutput, error) {
		// The session guard keeps one device from deleting the subscription
		// of another; a legacy sessionless context falls back to the user
		// alone.
		user, ok := sessionFromContext(ctx)
		if !ok {
			user, ok = userFromContext(ctx)
			if !ok {
				return nil, errUnauthorized
			}
		}

		if input.Body.Endpoint == "" {
			return nil, &statusError{ErrorMessage: "endpoint is required", code: http.StatusBadRequest}
		}

		if err := st.DeletePushSubscriptionForSession(ctx, user.ID, user.SessionID, input.Body.Endpoint); err != nil {
			slog.Error("failed to delete push subscription", "err", err)
			return nil, &statusError{ErrorMessage: "failed to delete subscription", code: http.StatusInternalServerError}
		}

		return &statusOutput{Body: struct {
			Status string `example:"ok" json:"status"`
		}{Status: "ok"}}, nil
	})

	registerTestPush(api, svc)
}

// registerTestPush sends a real notification through every subscription of
// the caller and reports the delivery result. The settings card uses it
// instead of a local-only notification so the test exercises the server ->
// push service -> device path.
func registerTestPush(api huma.API, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "test-push",
		Method:      http.MethodPost,
		Path:        "/api/push/test",
		Summary:     "Send a test push to the current user's subscriptions",
		Security:    []map[string][]string{{bearerScheme: {}}},
	}, func(ctx context.Context, _ *struct{}) (*testPushOutput, error) {
		user, ok := sessionFromContext(ctx)
		if !ok {
			return nil, errUnauthorized
		}

		targeted, errs := svc.SendTestPush(ctx, user.ID)

		var out testPushOutput
		out.Body.Subscriptions = targeted
		out.Body.Delivered = targeted - len(errs)
		// Only the delivery error text is returned: push endpoints are
		// capability URLs and must not appear in the response.
		for _, err := range errs {
			out.Body.Errors = append(out.Body.Errors, err.Error())
		}

		return &out, nil
	})
}

type testPushOutput struct {
	Body struct {
		Subscriptions int      `json:"subscriptions"`
		Delivered     int      `json:"delivered"`
		Errors        []string `json:"errors,omitempty"`
	}
}

type vapidKeyOutput struct {
	Body struct {
		PublicKey string `json:"publicKey"`
	}
}

type subscribePushInput struct {
	Body struct {
		Endpoint      string `json:"endpoint,omitempty"`
		P256DH        string `json:"p256dh,omitempty"` //nolint:tagliatelle // field names fixed by the Web Push protocol
		Auth          string `json:"auth,omitempty"`
		PayloadSecret string `json:"payloadSecret,omitempty"`
	}
}

type subscribePushOutput struct {
	Body struct {
		Subscription *model.PushSubscription `json:"subscription"`
	}
}

type unsubscribePushInput struct {
	Body struct {
		Endpoint string `json:"endpoint,omitempty"`
	}
}
