package service

import (
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"fast_chat/model"
	"fast_chat/push"
)

// maxConcurrentPushes bounds the push fan-out: every SendToUser walks its
// subscriptions sequentially with a 10s HTTP timeout each, so an unbounded
// burst of goroutines would pile up for the sum of those timeouts.
const maxConcurrentPushes = 8

const (
	pushQueueSize = 1024
)

type pushJob struct {
	//nolint:containedctx // the job keeps caller context values for detached delivery
	ctx     context.Context
	ps      pushSender
	payload []byte
	subs    []model.PushSubscription
}

var (
	pushSendSem      = make(chan struct{}, maxConcurrentPushes)
	pushQueue        = make(chan pushJob, pushQueueSize)
	pushWorkersOnce  sync.Once
	droppedPushCount atomic.Int64
)

func startPushWorkers() {
	for range maxConcurrentPushes {
		go func() {
			for job := range pushQueue {
				select {
				case pushSendSem <- struct{}{}:
				default:
				}
				job.ps.SendToUser(context.WithoutCancel(job.ctx), job.payload, job.subs)
				select {
				case <-pushSendSem:
				default:
				}
			}
		}()
	}
}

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

	pushWorkersOnce.Do(startPushWorkers)
	if !tryEnqueuePush(pushQueue, pushJob{ctx: ctx, ps: ps, payload: payload, subs: subs}) {
		droppedPushCount.Add(1)
		log().Warn("push dropped: queue full")
	}
}

//nolint:gocritic // queued job value is passed once per enqueue
func tryEnqueuePush(queue chan pushJob, job pushJob) bool {
	select {
	case queue <- job:
		return true
	default:
		return false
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
	return s.filterOfflineSubscriptions(ctx, userID, subs, nil)
}

// offlinePushSubscriptionsBatch loads and filters subscriptions for many
// recipients with one subscriptions query and one sessions query.
func (s *Service) offlinePushSubscriptionsBatch(ctx context.Context, userIDs []string) map[string][]model.PushSubscription {
	out := make(map[string][]model.PushSubscription)
	if len(userIDs) == 0 {
		return out
	}
	subsByUser, err := s.repos.Push.GetPushSubscriptionsByUsers(ctx, userIDs)
	if err != nil {
		return out
	}
	var allSubs []model.PushSubscription
	for _, subs := range subsByUser {
		allSubs = append(allSubs, subs...)
	}
	if len(allSubs) == 0 {
		return out
	}
	sessionIDs := make([]string, 0, len(allSubs))
	for i := range allSubs {
		if allSubs[i].SessionID != "" {
			sessionIDs = append(sessionIDs, allSubs[i].SessionID)
		}
	}
	sessions, err := s.repos.Auth.GetSessionsByIDs(ctx, sessionIDs)
	if err != nil {
		return out
	}
	for userID, subs := range subsByUser {
		if filtered := s.filterOfflineSubscriptionsWithSessions(userID, subs, sessions); len(filtered) > 0 {
			out[userID] = filtered
		}
	}
	return out
}

func (s *Service) filterOfflineSubscriptions(
	ctx context.Context,
	userID string,
	subs []model.PushSubscription,
	sessions map[string]model.Session,
) []model.PushSubscription {

	if sessions == nil {
		sessionIDs := make([]string, 0, len(subs))
		for i := range subs {
			if subs[i].SessionID != "" {
				sessionIDs = append(sessionIDs, subs[i].SessionID)
			}
		}
		loaded, err := s.repos.Auth.GetSessionsByIDs(ctx, sessionIDs)
		if err != nil {
			return nil
		}
		sessions = loaded
	}
	return s.filterOfflineSubscriptionsWithSessions(userID, subs, sessions)
}

func (s *Service) filterOfflineSubscriptionsWithSessions(
	userID string,
	subs []model.PushSubscription,
	sessions map[string]model.Session,
) []model.PushSubscription {

	out := make([]model.PushSubscription, 0, len(subs))
	for i := range subs {
		sub := subs[i]
		if sub.SessionID == "" {
			if s.repos.Presence.IsOnline(userID) {
				continue
			}
			out = append(out, sub)
			continue
		}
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

// buildMessagePushPayload builds the notification for one recipient. The
// boolean reports whether a payload was produced.
func buildMessagePushPayload(chat *model.Chat, msg *model.Message, threadID, recipientID string) ([]byte, bool) {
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
		return nil, false
	}
	return raw, true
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
	if msg == nil || chat == nil {
		return
	}
	subs := s.offlinePushSubscriptions(ctx, recipientID)
	if len(subs) == 0 {
		return
	}
	raw, ok := buildMessagePushPayload(chat, msg, threadID, recipientID)
	if !ok {
		return
	}
	sendPushBounded(ctx, s.push, raw, subs)
}

// SendPushForMessageToMembers sends the message push to every offline member
// except excludeID, batching subscription and session lookups.
func (s *Service) SendPushForMessageToMembers(
	ctx context.Context,
	chat *model.Chat,
	msg *model.Message,
	threadID,
	excludeID string,
) {

	if s.push == nil || chat == nil || msg == nil {
		return
	}
	recipients := make([]string, 0, len(chat.Members))
	for _, memberID := range chat.Members {
		if memberID == excludeID || memberID == msg.FromID {
			continue
		}
		recipients = append(recipients, memberID)
	}
	subsByUser := s.offlinePushSubscriptionsBatch(ctx, recipients)
	for _, recipientID := range recipients {
		subs := subsByUser[recipientID]
		if len(subs) == 0 {
			continue
		}
		raw, ok := buildMessagePushPayload(chat, msg, threadID, recipientID)
		if ok {
			sendPushBounded(ctx, s.push, raw, subs)
		}
	}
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
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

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
