// Package push provides WebPush notification sending via VAPID.
package push

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"

	"fast_chat/model"
)

// VAPIDKeys holds the ECDSA keypair for VAPID authentication.
type VAPIDKeys struct {
	PublicKey  string `json:"publicKey"`
	PrivateKey string `json:"privateKey"`
}

var errInvalidPayloadSecret = errors.New("push payload secret must be 32 bytes base64")

// DecodePayloadSecret validates and decodes a client-supplied per-subscription
// HMAC secret (base64url or standard base64, exactly 32 bytes).
func DecodePayloadSecret(secret string) ([]byte, error) {
	for _, enc := range []*base64.Encoding{
		base64.RawURLEncoding, base64.URLEncoding, base64.RawStdEncoding, base64.StdEncoding,
	} {
		if raw, err := enc.DecodeString(secret); err == nil && len(raw) == 32 {
			return raw, nil
		}
	}
	return nil, errInvalidPayloadSecret
}

// SignPayload wraps payload in a signed envelope when secret is configured:
// {"payload":"<base64url raw JSON>","signature":"<base64url HMAC-SHA256>"}.
// Legacy subscriptions without a secret keep the unsigned payload.
func SignPayload(payload []byte, secret string) ([]byte, error) {
	if secret == "" {
		return payload, nil
	}
	key, err := DecodePayloadSecret(secret)
	if err != nil {
		return nil, err
	}
	mac := hmac.New(sha256.New, key)
	mac.Write(payload)
	envelope := struct {
		Payload   string `json:"payload"`
		Signature string `json:"signature"`
	}{
		Payload:   base64.RawURLEncoding.EncodeToString(payload),
		Signature: base64.RawURLEncoding.EncodeToString(mac.Sum(nil)),
	}
	return json.Marshal(envelope)
}

// maxPushConcurrency bounds simultaneous push-service requests, and
// pushOverallTimeout bounds one SendToUser call as a whole: without them a
// burst of subscriptions holds the sum of the 10s client timeouts with no
// bound, and a storm of SendToUser calls spawns unbounded goroutines.
const (
	maxPushConcurrency = 8
	pushOverallTimeout = 30 * time.Second
)

// Service sends WebPush notifications.
type Service struct {
	vapidKeys  VAPIDKeys
	subject    string
	ntfyBase   *url.URL
	httpClient *http.Client
	onExpired  func(endpoint string)

	sem     chan struct{}
	dropped atomic.Int64
}

// ServiceOptions carries NewService configuration. NtfyURL is optional; when
// set, subscriptions under that base use the Unified Push/ntfy POST transport
// instead of WebPush.
type ServiceOptions struct {
	Subject   string
	KeysDir   string
	NtfyURL   string
	OnExpired func(endpoint string)
}

// NewService creates a Service, loading or generating VAPID keys.
func NewService(opts ServiceOptions) (*Service, error) {
	subject, keysDir, ntfyURL, onExpired := opts.Subject, opts.KeysDir, opts.NtfyURL, opts.OnExpired
	keys, err := loadOrGenerateVAPIDKeys(keysDir)
	if err != nil {
		return nil, err
	}
	var ntfyBase *url.URL
	if ntfyURL != "" {
		ntfyBase, err = normalizeNtfyBase(ntfyURL)
		if err != nil {
			return nil, fmt.Errorf("configure ntfy push transport: %w", err)
		}
	}

	slog.Info("VAPID keys loaded", "public_key", keys.PublicKey)
	if ntfyBase != nil {
		slog.Info("ntfy push transport configured", "base_url", ntfyBase.String())
	}

	return &Service{
		vapidKeys: keys,
		subject:   subject,
		ntfyBase:  ntfyBase,
		// Endpoints are validated against a strict allowlist of push
		// services (service.IsValidPushEndpoint), so a safe dialer is
		// not required here. The timeout is: a push service that stops
		// answering must not hold the sending goroutine forever.
		// nosemgrep: fast-chat-inline-http-client -- endpoints are allowlisted.
		httpClient: &http.Client{Timeout: 10 * time.Second},
		onExpired:  onExpired,
		sem:        make(chan struct{}, maxPushConcurrency),
	}, nil
}

// PublicKey returns the VAPID public key for client subscriptions.
func (s *Service) PublicKey() string {
	return s.vapidKeys.PublicKey
}

// SendToUser sends a payload to all push subscriptions with bounded
// concurrency and a fresh 30s budget (parent deadline intentionally not
// inherited — WithoutCancel at the spawn boundary): the budget still bounds
// one call as a whole, and a cancelled ctx now aborts the fan-out instead of
// running it to the deadline. The budget limits semaphore waiting plus
// wg.Wait; in-flight HTTP is cut by the 10s client timeout instead. Each
// delivery waits for a semaphore slot; a subscription still waiting when the
// overall deadline expires (or the caller goes away) is dropped with a
// counter instead of holding the caller past the deadline.
func (s *Service) SendToUser(ctx context.Context, payload []byte, subscriptions []model.PushSubscription) {
	if ctx.Err() != nil {
		// The caller is already gone: drop everything without touching
		// the network or waiting out the overall deadline.
		s.dropped.Add(int64(len(subscriptions)))

		return
	}

	if s.sem == nil {
		// Zero-value Service (not built via NewService): no pool to
		// bound with, deliver sequentially.
		for i := range subscriptions {
			sub := &subscriptions[i]
			if ctx.Err() != nil {
				// Same accounting as the pooled path: subscriptions
				// never attempted count as dropped.
				s.dropped.Add(int64(len(subscriptions) - i))

				return
			}

			if err := s.sendOne(ctx, payload, sub.Endpoint, sub.P256DH, sub.Auth, sub.PayloadSecret); err != nil {
				slog.Warn("push send failed", "endpoint", hashEndpoint(sub.Endpoint), "err", err)
			}
		}

		return
	}

	ctx, cancel := context.WithTimeout(ctx, pushOverallTimeout)
	defer cancel()

	var wg sync.WaitGroup

	for i := range subscriptions {
		sub := &subscriptions[i]
		select {
		case s.sem <- struct{}{}:
		case <-ctx.Done():
			s.dropped.Add(1)
			slog.Warn("push overall deadline exceeded, dropping subscription", "endpoint", hashEndpoint(sub.Endpoint))

			continue
		}

		wg.Add(1)

		go func(sub *model.PushSubscription) {
			defer wg.Done()
			defer func() { <-s.sem }()

			err := s.sendOne(ctx, payload, sub.Endpoint, sub.P256DH, sub.Auth, sub.PayloadSecret)
			if err != nil {
				if errors.Is(err, errSubscriptionExpired) {
					slog.Info("push subscription expired, removing", "endpoint", hashEndpoint(sub.Endpoint))

					if s.onExpired != nil {
						s.onExpired(sub.Endpoint)
					}
				} else {
					slog.Warn("push send failed", "endpoint", hashEndpoint(sub.Endpoint), "err", err)
				}
			}
		}(sub)
	}

	wg.Wait()
}

// DeliveryError is one failed synchronous delivery. The endpoint is
// deliberately absent: it is a capability URL and must not travel back to the
// caller or into logs.
type DeliveryError struct {
	Ntfy bool
	Err  error
}

// SendToUserSync delivers payload to every subscription and waits for each
// result. Message pushes are fire-and-forget, but the explicit "send test
// notification" action has to report the outcome, so it uses this instead.
func (s *Service) SendToUserSync(ctx context.Context, payload []byte, subscriptions []model.PushSubscription) []DeliveryError {
	out := make([]DeliveryError, 0, len(subscriptions))

	for i := range subscriptions {
		sub := &subscriptions[i]
		ntfy := s.isNtfyEndpoint(sub.Endpoint)
		if err := ctx.Err(); err != nil {
			out = append(out, DeliveryError{Ntfy: ntfy, Err: err})

			continue
		}

		if err := s.sendOne(ctx, payload, sub.Endpoint, sub.P256DH, sub.Auth, sub.PayloadSecret); err != nil {
			out = append(out, DeliveryError{Ntfy: ntfy, Err: err})
		}
	}

	return out
}

// Dropped counts the subscriptions skipped past the overall deadline.
func (s *Service) Dropped() int64 {
	return s.dropped.Load()
}

// hashEndpoint identifies a subscription in logs without leaking the
// capability URL: the endpoint itself is a bearer secret, and even a
// truncated prefix narrows brute force.
func hashEndpoint(endpoint string) string {
	return HashEndpoint(endpoint)
}

// HashEndpoint is hashEndpoint for callers outside the package: the endpoint
// is a capability URL, so it must never be logged verbatim.
func HashEndpoint(endpoint string) string {
	sum := sha256.Sum256([]byte(endpoint))

	return hex.EncodeToString(sum[:])[:12]
}

var (
	errSubscriptionExpired = errors.New("subscription expired")
	errPushService         = errors.New("push service returned an error")
)

func (s *Service) sendOne(ctx context.Context, payload []byte, endpoint, p256dh, auth, payloadSecret string) error {
	signed, err := SignPayload(payload, payloadSecret)
	if err != nil {
		return err
	}
	payload = signed
	if s.isNtfyEndpoint(endpoint) {
		return s.sendNtfy(ctx, payload, endpoint)
	}
	sub := &webpush.Subscription{
		Endpoint: endpoint,
		Keys: webpush.Keys{
			P256dh: p256dh,
			Auth:   auth,
		},
	}

	opts := &webpush.Options{
		Subscriber:      s.subject,
		VAPIDPublicKey:  s.vapidKeys.PublicKey,
		VAPIDPrivateKey: s.vapidKeys.PrivateKey,
		TTL:             86400,
		// The client of the service carries the timeout. Without it the
		// library falls back to http.DefaultClient, which waits forever for
		// a push service that stopped answering.
		HTTPClient: s.httpClient,
	}

	resp, err := webpush.SendNotification(payload, sub, opts)
	if err != nil {
		return err
	}

	if err := resp.Body.Close(); err != nil {
		slog.Warn("close push response body", "err", err)
	}

	if resp.StatusCode == http.StatusGone || resp.StatusCode == http.StatusNotFound {
		return fmt.Errorf("%w: %d", errSubscriptionExpired, resp.StatusCode)
	}

	if resp.StatusCode >= 400 {
		return fmt.Errorf("%w: %d", errPushService, resp.StatusCode)
	}

	return nil
}

var errVAPIDKeysUnreadable = errors.New("VAPID key file is unreadable; restore it instead of rotating")

func loadOrGenerateVAPIDKeys(keysDir string) (VAPIDKeys, error) {
	keysPath := filepath.Clean(filepath.Join(keysDir, "vapid_keys.json"))

	data, readErr := os.ReadFile(keysPath)
	if readErr == nil {
		var keys VAPIDKeys
		if err := json.Unmarshal(data, &keys); err == nil && keys.PublicKey != "" && keys.PrivateKey != "" {
			return keys, nil
		}

		// Rotating the key silently invalidates every push subscription
		// (push services answer 401/403 forever). Refuse to start instead:
		// the operator can restore the file or remove it deliberately.
		return VAPIDKeys{}, fmt.Errorf("%w: %s", errVAPIDKeysUnreadable, keysPath)
	}
	if !errors.Is(readErr, os.ErrNotExist) {
		return VAPIDKeys{}, fmt.Errorf("read VAPID keys: %w", readErr)
	}

	slog.Info("generating new VAPID keys")

	privateKey, publicKey, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return VAPIDKeys{}, err
	}

	keys := VAPIDKeys{
		PublicKey:  publicKey,
		PrivateKey: privateKey,
	}

	// Directory mode is deliberate least privilege: 0700/0750 gives the owner
	// rwx (or r-x for group) on a directory; anything below strips the execute
	// bit and breaks path traversal. The rule targets file modes.
	// nosemgrep: go.lang.correctness.permissions.incorrect-default-permission
	if err := os.MkdirAll(keysDir, 0o700); err != nil {
		return VAPIDKeys{}, err
	}

	data, err = json.MarshalIndent(keys, "", "  ") //nolint:gosec // VAPID key export must match the web-push JSON format
	if err != nil {
		return VAPIDKeys{}, err
	}

	// Write atomically: a crash mid-write must not leave a truncated file
	// that the next start would treat as unreadable and rotate.
	tmpPath := keysPath + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o600); err != nil {
		return VAPIDKeys{}, err
	}
	if err := os.Rename(tmpPath, keysPath); err != nil {
		return VAPIDKeys{}, err
	}

	slog.Info("VAPID keys saved", "path", keysPath)

	return keys, nil
}
