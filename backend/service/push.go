package service

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"

	"fast_chat/model"
	"fast_chat/push"
)

// maxConcurrentPushes bounds the push fan-out: every SendToUser walks its
// subscriptions sequentially with a 10s HTTP timeout each, so an unbounded
// burst of goroutines would pile up for the sum of those timeouts.
const maxConcurrentPushes = 8

var (
	pushSendSem      = make(chan struct{}, maxConcurrentPushes)
	droppedPushCount atomic.Int64
)

// DroppedPushes reports how many push fan-outs were dropped because the sender
// was saturated.
func DroppedPushes() int64 {
	return droppedPushCount.Load()
}

// sendPushBounded delivers a push payload without letting a burst of messages
// spawn an unbounded number of goroutines. When all slots are busy — or the
// caller is already gone — the push is dropped and counted instead of queued
// forever.
//
// The delivery is detached from the caller's lifetime: the goroutine outlives
// the request (whose context is cancelled when the handler returns), so it
// runs on context.WithoutCancel(ctx) with its own budget from SendToUser's
// overall deadline. Shutdown does not drain pushes (fire-and-forget,
// best-effort). Cancellation observed here, before the spawn, still drops
// the push immediately.
func sendPushBounded(ctx context.Context, ps pushSender, payload []byte, subs []model.PushSubscription) {
	select {
	case <-ctx.Done():
		droppedPushCount.Add(1)
		log().Warn("push dropped: caller gone")

		return
	default:
	}

	select {
	case pushSendSem <- struct{}{}:
		go func() {
			defer func() { <-pushSendSem }()
			ps.SendToUser(context.WithoutCancel(ctx), payload, subs)
		}()
	default:
		droppedPushCount.Add(1)
		log().Warn("push dropped: sender saturated")
	}
}

// PushPayload is the WebPush notification payload sent to clients.
type PushPayload struct {
	Title string          `json:"title"`
	Body  string          `json:"body,omitempty"`
	Tag   string          `json:"tag"`
	Data  PushPayloadData `json:"data"`
}

// PushPayloadData carries the deep-link target of a push notification.
type PushPayloadData struct {
	ChatID    string `json:"chatId"`
	MessageID string `json:"messageId"`
	ThreadID  string `json:"threadId,omitempty"`
	// CallID, CallKind and FromID let the service worker and the app name a
	// call push as a call, not as a message, and open the right surface.
	CallID   string `json:"callId,omitempty"`
	CallKind string `json:"callKind,omitempty"`
	ChatName string `json:"chatName,omitempty"`
	FromID   string `json:"fromId,omitempty"`
	FromNick string `json:"fromNick,omitempty"`
	Mention  bool   `json:"mention,omitempty"`
}

const (
	pushCallKindDirect = "direct"
	pushCallKindGroup  = "group"
)

// pushEndpointHosts are the push services a browser subscription may point
// at.
var pushEndpointHosts = []string{
	"fcm.googleapis.com",                // Chrome, Edge on Android
	"updates.push.services.mozilla.com", // Firefox
	"push.services.mozilla.com",         // Firefox
	"web.push.apple.com",                // Safari
}

// pushEndpointHostSuffixes cover the hosts with a regional prefix, like the
// Windows push service (wns2-pn1p.notify.windows.com).
var pushEndpointHostSuffixes = []string{
	".notify.windows.com",
}

// IsValidPushEndpointWithNtfy reports whether endpoint belongs to a trusted
// Web Push service or to the configured ntfy/Unified Push base URL.
func IsValidPushEndpointWithNtfy(endpoint, ntfyURL string) bool {
	if IsValidPushEndpoint(endpoint) {
		return true
	}
	return push.IsNtfyEndpoint(endpoint, ntfyURL)
}

// IsValidPushEndpoint reports whether the endpoint belongs to a trusted push
// service. The allowlist blocks an attacker from pointing push subscriptions
// at an arbitrary URL.
//
// The check is on the host of the parsed URL, not on a prefix of the string:
// a prefix comparison would accept a lookalike host such as
// "fcm.googleapis.com.attacker.test" and turn the push sender into a request
// forwarder for arbitrary addresses.
func IsValidPushEndpoint(endpoint string) bool {
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return false
	}

	if parsed.Scheme != "https" {
		return false
	}

	host := parsed.Hostname()
	if host == "" {
		return false
	}

	if slices.Contains(pushEndpointHosts, host) {
		return true
	}

	for _, suffix := range pushEndpointHostSuffixes {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}

	return false
}

// offlinePushSubscriptions returns the subscriptions that should receive a
// push: the ones whose session is offline and not revoked. A legacy
// subscription without a session id counts as offline only while the whole
// user is offline.
//
// Expired sessions still receive push: a user who closed the app for longer
// than the token TTL must be notified, and the token is refreshed when the
// app opens again. Auth itself keeps rejecting expired sessions; this is only
// the notification path.
func (s *Service) offlinePushSubscriptions(ctx context.Context, userID string) []model.PushSubscription {
	subs, err := s.repos.Push.GetPushSubscriptionsByUser(ctx, userID)
	if err != nil || len(subs) == 0 {
		return nil
	}

	sessionIDs := make([]string, 0, len(subs))
	for _, sub := range subs {
		if sub.SessionID != "" {
			sessionIDs = append(sessionIDs, sub.SessionID)
		}
	}

	sessions, err := s.repos.Auth.GetSessionsByIDs(ctx, sessionIDs)
	if err != nil {
		return nil
	}

	out := make([]model.PushSubscription, 0, len(subs))
	for _, sub := range subs {
		if sub.SessionID == "" {
			if s.repos.Presence.IsOnline(userID) {
				continue
			}
			out = append(out, sub)
			continue
		}
		// A revoked session must never receive a push, even when its
		// subscription row survived the revocation. An expired one still
		// does, so a closed app can be notified.
		session, ok := sessions[sub.SessionID]
		if !ok || session.RevokedAt != nil {
			continue
		}

		if s.repos.Presence.IsSessionOnline(sub.SessionID) {
			continue
		}
		out = append(out, sub)
	}
	return out
}

// SendPushForMessage sends a push notification for a message to the recipient
// sessions that are offline. It is a no-op when push is disabled or every
// session of the recipient is online.
func (s *Service) SendPushForMessage(
	ctx context.Context,
	chat *model.Chat,
	msg *model.Message,
	threadID,
	recipientID string,
) {

	if s.push == nil {
		return
	}

	// A caller without a message (or a chat) has nothing to notify about;
	// dereferencing them below would panic the request.
	if msg == nil || chat == nil {
		return
	}

	subs := s.offlinePushSubscriptions(ctx, recipientID)
	if len(subs) == 0 {
		return
	}

	body := ""
	if chat.BotID != "" && !msg.Encrypted {
		// Plaintext bot chats can show a short preview; encrypted ones must not.
		body = previewBotText(msg.Text)
	}
	mentioned := slices.Contains(msg.Mentions, recipientID) && recipientID != msg.FromID
	if mentioned {
		body = "You were mentioned"
	}
	title := strings.TrimSpace(msg.FromNick)
	data := PushPayloadData{
		ChatID:    chat.ID,
		MessageID: msg.ID,
		ThreadID:  threadID,
		Mention:   mentioned,
	}
	// A channel subscriber must not learn the author from a lock-screen push
	// either: the channel name is the public identity of the post.
	if chat.Type == chatTypeChannel {
		title = chat.Name
		body = ""
		data.ChatName = chat.Name
	} else {
		if title == "" {
			title = strings.TrimSpace(chat.Name)
		}
		data.FromID = msg.FromID
		data.FromNick = title
		data.ChatName = chat.Name
	}
	payload := PushPayload{
		Title: title,
		Body:  body,
		Tag:   "chat-" + chat.ID,
		Data:  data,
	}

	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}

	sendPushBounded(ctx, s.push, raw, subs)
}

// SendTestPush sends a test notification to every push subscription of the
// user, online or not, and reports how many subscriptions were targeted and
// which deliveries failed. Unlike message pushes it does not skip online
// sessions: the user presses the button while looking at the app, so the
// foreground session must receive the push too.
func (s *Service) SendTestPush(ctx context.Context, userID string) (int, []error) {
	if s.push == nil {
		return 0, nil
	}

	subs, err := s.repos.Push.GetPushSubscriptionsByUser(ctx, userID)
	if err != nil {
		return 0, []error{err}
	}
	if len(subs) == 0 {
		return 0, nil
	}

	raw, err := json.Marshal(PushPayload{
		Title: "Fast Chat",
		Body:  "Test notification",
		Tag:   "fastchat-test",
	})
	if err != nil {
		return len(subs), []error{err}
	}

	// The synchronous path is optional on the sender: test fakes that only
	// record fire-and-forget pushes fall back to SendToUser and report no
	// per-delivery failures.
	syncSender, ok := s.push.(interface {
		SendToUserSync(ctx context.Context, payload []byte, subs []model.PushSubscription) []push.DeliveryError
	})
	if !ok {
		s.push.SendToUser(ctx, raw, subs)

		return len(subs), nil
	}

	results := syncSender.SendToUserSync(ctx, raw, subs)
	errs := make([]error, 0, len(results))
	for _, result := range results {
		if result.Err != nil {
			errs = append(errs, result.Err)
		}
	}

	return len(subs), errs
}

var botTokenPattern = regexp.MustCompile(`fcb_[A-Za-z0-9_-]{8,}`)

func previewBotText(text string) string {
	// A root-bot reply may contain a freshly created token. The message itself
	// must keep it for copying, but a lock-screen notification must not.
	text = botTokenPattern.ReplaceAllString(text, "fcb_…")
	runes := []rune(strings.TrimSpace(text))
	if len(runes) > 120 {
		runes = runes[:120]
		return string(runes) + "…"
	}
	return string(runes)
}
