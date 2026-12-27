package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"fast_chat/calls"
	"fast_chat/federation"
	"fast_chat/sse"
)

const (
	keyNick = "nick"
	// callChatTypePrivate is the type of a chat with exactly two
	// participants. A call is only possible in such a chat.
	callChatTypePrivate = chatTypePrivate
	// callIDKey is the name of the call identifier in the event payloads.
	callIDKey = "callId"

	// The names of the call fields in the events and the federated bodies.
	keyOffer      = "offer"
	keyAnswer     = "answer"
	keyCandidate  = "candidate"
	keyReason     = "reason"
	keyIceServers = "iceServers"
	keyFromID     = "fromId"
	keyIdentity   = "fromIdentityKey"
	keyOfferSig   = "offerSignature"
	keyAnswerSig  = "answerSignature"

	// The names of the call events.
	eventCallIncoming = "call_incoming"
	eventCallAccepted = "call_accepted"
	eventCallEnded    = "call_ended"
	eventCallICE      = "call_ice"
)

var (
	ErrCallNotFound    = errors.New("call not found")
	ErrNotParticipant  = errors.New("not a participant of the call")
	ErrNotPrivateChat  = errors.New("calls are only possible in a private chat")
	ErrRemoteCallee    = errors.New("federated calls are unavailable")
	ErrEmptyOffer      = errors.New("the offer of a call is empty")
	ErrCallRateLimited = errors.New("call invitations are rate limited")
	ErrCallWithSelf    = errors.New("cannot call yourself")
)

// SetCallManager attaches the call registry to the service.
func (s *Service) SetCallManager(manager *calls.Manager) {
	s.calls = manager

	if manager == nil {
		return
	}

	// The registry alone owns the ending of a call and reports it through
	// this callback. The service only delivers the report to the
	// participants: it must not end a call itself, or the participants would
	// receive two reports about the same ending.
	manager.SetOnEnded(func(call calls.Call, reason string) {
		// The registry callback carries no request context: a timeout, the
		// sweep and the shutdown end calls without one. queueFederation
		// detaches the outbox insert with WithoutCancel anyway, so
		// Background stays durable here.
		s.notifyEnded(context.Background(), &call, reason)
	})
}

// FederatedCallOwner returns the server that owns an inbound federated call
// shadow and the caller it belongs to. It keeps the registry inside the
// service; the transport only needs the routing decision.
func (s *Service) FederatedCallOwner(callID string) (string, string, bool) {
	if s.calls == nil {
		return "", "", false
	}
	shadow, ok := s.calls.GetFederated(callID)
	if !ok {
		return "", "", false
	}

	return shadow.Owner, shadow.CallerID, true
}

// CallParticipants returns the two sides of an active call so the transport
// can verify that a federated request belongs to the named server.
func (s *Service) CallParticipants(callID string) (string, string, bool) {
	if s.calls == nil {
		return "", "", false
	}
	call, ok := s.calls.Get(callID)
	if !ok {
		return "", "", false
	}

	return call.CallerID, call.CalleeID, true
}

func firstCallProofArg(proofs []calls.CallProof) calls.CallProof {
	if len(proofs) == 0 {
		return calls.CallProof{}
	}
	return proofs[0]
}

func addCallProof(data map[string]any, proof calls.CallProof, signatureKey string) {
	if proof.IdentityKey != "" {
		data[keyIdentity] = proof.IdentityKey
	}
	if proof.Signature != "" {
		data[signatureKey] = proof.Signature
	}
}

// StartCall registers a call in a private chat and notifies the callee.
func (s *Service) StartCall(ctx context.Context, callerID, chatID, offer string, proofArgs ...calls.CallProof) (*calls.Call, error) {
	if s.calls == nil {
		return nil, ErrCallNotFound
	}

	if offer == "" {
		return nil, ErrEmptyOffer
	}
	proof := firstCallProofArg(proofArgs)
	if err := calls.ValidateProof(proof); err != nil {
		return nil, err
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrCallNotFound
	}

	if chat.Type != callChatTypePrivate || len(chat.Members) != 2 {
		return nil, ErrNotPrivateChat
	}

	callerIsMember := false
	calleeID := ""

	for _, member := range chat.Members {
		if member == callerID {
			callerIsMember = true

			continue
		}

		if calleeID == "" {
			calleeID = member
		}
	}

	if !callerIsMember {
		return nil, ErrNotParticipant
	}

	if calleeID == "" {
		return nil, ErrCallWithSelf
	}
	if s.IsBlockedBetween(ctx, callerID, calleeID) {
		return nil, ErrUserBlocked
	}

	// A group call is a media session too: the same device cannot hold a
	// direct call next to it. The caller is checked before the federation
	// branch because the registry is always local; the callee is checked
	// only when it is local.
	if s.mediaBusy(ctx, callerID, "") {
		return nil, calls.ErrBusyCaller
	}

	// A callee from another server cannot be reached: the signaling has no
	// route to that server. The domain is taken from the identifier itself:
	// RemoteServerFromID returns an empty string for a domain the server does
	// not know, and an unknown domain is a remote one, not a local one. A
	// legacy identifier without a domain is local, like in CreatePrivateChat.
	if domain := domainOfUserID(calleeID); domain != "" && domain != s.cfg.Server.Domain {
		return s.startFederatedCall(ctx, callerID, chatID, offer, calleeID, domain, proof)
	}

	if s.mediaBusy(ctx, calleeID, "") {
		return nil, calls.ErrBusyCallee
	}

	call, err := s.calls.CreateCall(callerID, calleeID, chatID, offer, proof)
	if err != nil {
		return nil, err
	}

	incomingData := map[string]any{
		callIDKey:   call.ID,
		keyFrom:     map[string]string{"id": callerID, keyNick: s.nickOf(ctx, callerID)},
		keyChatID:   chatID,
		keyOffer:    offer,
		"expiresAt": call.ExpiresAt.Format(time.RFC3339),
	}
	addCallProof(incomingData, proof, keyOfferSig)
	s.sendEvent(calleeID, sse.Event{Event: eventCallIncoming, Data: incomingData})

	s.sendCallPush(ctx, call)

	return call, nil
}

// AcceptCall accepts a ringing call. The caller receives the answer, the
// callee receives the identifier only, so the other tabs of the callee can
// close their window. A call owned by another server is forwarded to its
// owner instead: the local side only holds a shadow for it.
func (s *Service) AcceptCall(ctx context.Context, userID, callID, answer string, proofArgs ...calls.CallProof) (*calls.Call, error) {
	proof := firstCallProofArg(proofArgs)
	if err := calls.ValidateProof(proof); err != nil {
		return nil, err
	}
	call, err := s.participantCall(callID, userID)
	if err != nil {
		if !errors.Is(err, ErrCallNotFound) {
			return nil, err
		}

		return s.acceptFederatedCall(ctx, callID, userID, answer, proof)
	}

	if call.CalleeID != userID {
		return nil, ErrNotParticipant
	}

	// NB: not mediaBusy — the user takes part in this ringing call, so
	// CurrentCall would self-match and every Accept would fail busy.
	if s.userInGroupCall(ctx, userID) {
		return nil, calls.ErrBusyCaller
	}

	accepted, err := s.calls.AcceptCall(callID, answer, proof)
	if err != nil {
		return nil, err
	}

	acceptedData := map[string]any{
		callIDKey: accepted.ID,
		keyAnswer: answer,
		keyFromID: accepted.CalleeID,
	}
	addCallProof(acceptedData, proof, keyAnswerSig)
	s.sendEvent(accepted.CallerID, sse.Event{Event: eventCallAccepted, Data: acceptedData})

	s.sendEvent(accepted.CalleeID, sse.Event{Event: eventCallAccepted, Data: map[string]any{
		callIDKey: accepted.ID,
	}})

	return accepted, nil
}

// RejectCall declines a ringing call. A call owned by another server is
// forwarded to its owner instead.
func (s *Service) RejectCall(ctx context.Context, userID, callID string) error {
	call, err := s.participantCall(callID, userID)
	if err != nil {
		if !errors.Is(err, ErrCallNotFound) {
			return err
		}

		return s.rejectFederatedCall(ctx, callID, userID)
	}

	// The callee rejects: the caller ends the call on its own.
	if call.CalleeID != userID {
		return ErrNotParticipant
	}

	// The registry reports the ending: a call ends with exactly one event.
	if _, err := s.calls.EndCall(callID, calls.ReasonRejected); err != nil {
		return err
	}

	return nil
}

// HangupCall ends a call. The reason may refine the outcome, but the client
// cannot choose it: only peer-left is accepted, everything else is a plain
// hangup. A call owned by another server is forwarded to its owner instead.
func (s *Service) HangupCall(ctx context.Context, userID, callID, reason string) error {
	if _, err := s.participantCall(callID, userID); err != nil {
		if !errors.Is(err, ErrCallNotFound) {
			return err
		}

		return s.hangupFederatedCall(ctx, callID, userID, reason)
	}

	if reason != calls.ReasonPeerLeft {
		reason = calls.ReasonHangup
	}

	// The registry reports the ending: a call ends with exactly one event.
	if _, err := s.calls.EndCall(callID, reason); err != nil {
		return err
	}

	return nil
}

// SendIce forwards an ICE candidate to the other side. The candidate is
// passed on unchanged: the browser of the other side adds it to its own
// connection. Candidates for an ended (or unknown) call are rejected: the
// peer's connection is closed and would choke on them. A candidate for a call
// owned by another server is forwarded to its owner instead.
func (s *Service) SendIce(ctx context.Context, userID, callID string, candidate json.RawMessage) error {
	if err := calls.ValidateICECandidate(candidate); err != nil {
		return err
	}

	call, err := s.participantCall(callID, userID)
	if err != nil {
		if !errors.Is(err, ErrCallNotFound) {
			return err
		}

		return s.iceFederatedCall(ctx, callID, userID, candidate)
	}

	if call.State == calls.StateEnded {
		return ErrCallNotFound
	}

	peer := call.Peer(userID)

	s.sendEvent(peer, sse.Event{Event: eventCallICE, Data: map[string]any{
		callIDKey:    call.ID,
		keyCandidate: candidate,
	}})

	// A peer on another server is not on the local hub: forward the
	// candidate to the owning side best-effort, like HandleFederatedIce
	// does for federated candidates. The call rides in the path and huma
	// rejects unknown properties, so the body carries only the candidate.
	if remote := domainOfUserID(peer); remote != "" && s.cfg != nil && remote != s.cfg.Server.Domain && s.fed != nil {
		body := map[string]any{keyCandidate: candidate}

		if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(remote, federation.Path("calls", call.ID, "ice")), body); err != nil {
			log().Warn("federated ice forward failed", "callID", call.ID, "err", err)
		}
	}

	return nil
}

// CurrentCall returns the call the user is in, or the last one. A federated
// call owned by another server is reported with the state of its shadow:
// ringing with the offer until the callee accepts, active without the offer
// afterwards. A reloaded client reconciles the ringing one as a local
// incoming call and leaves an active one alone.
func (s *Service) CurrentCall(_ context.Context, userID string) (*calls.Call, bool) {
	if s.calls == nil {
		return nil, false
	}

	// A running local call wins over everything. An ended one is only a
	// fallback: a federated shadow that started afterwards is live and must
	// not be hidden by the notice of the previous call.
	local, localOK := s.calls.Current(userID)
	if localOK && local.State != calls.StateEnded {
		return local, true
	}

	shadow, ok := s.calls.CurrentFederated(userID)
	if ok {
		return &calls.Call{
			ID:               shadow.CallID,
			CallerID:         shadow.CallerID,
			CalleeID:         shadow.CalleeID,
			ChatID:           shadow.ChatID,
			State:            shadow.State,
			Offer:            shadow.Offer,
			OfferIdentityKey: shadow.OfferIdentityKey,
			OfferSignature:   shadow.OfferSignature,
			ExpiresAt:        shadow.ExpiresAt,
		}, true
	}

	if localOK {
		return local, true
	}

	return nil, false
}

// participantCall loads a call and checks that the user takes part in it.
func (s *Service) participantCall(callID, userID string) (*calls.Call, error) {
	if s.calls == nil {
		return nil, ErrCallNotFound
	}

	call, ok := s.calls.Get(callID)
	if !ok {
		return nil, ErrCallNotFound
	}

	if !call.Participant(userID) {
		return nil, ErrNotParticipant
	}

	return call, nil
}

// notifyEnded tells both sides that the call is over. When one side lives on
// another server, the report is also forwarded there via the durable outbox:
// a call that ends by timeout or ActiveTTL has no client hangup to forward,
// so without this the proxy side would ring until its own expiry.
func (s *Service) notifyEnded(ctx context.Context, call *calls.Call, reason string) {
	data := map[string]any{callIDKey: call.ID, keyChatID: call.ChatID, keyReason: reason}

	s.sendEvent(call.CallerID, sse.Event{Event: eventCallEnded, Data: data})
	s.sendEvent(call.CalleeID, sse.Event{Event: eventCallEnded, Data: data})

	s.forwardEndedToRemote(ctx, call, reason)
}

// forwardEndedToRemote reports a locally ended call to the remote side, if
// any, through the durable federation outbox: the report survives a restart
// and never holds the handler on the peer.
func (s *Service) forwardEndedToRemote(ctx context.Context, call *calls.Call, reason string) {
	if s == nil || s.cfg == nil || s.fed == nil {
		return
	}

	seen := make(map[string]struct{}, 1)

	for _, id := range []string{call.CallerID, call.CalleeID} {
		remote := domainOfUserID(id)
		if remote == "" || remote == s.cfg.Server.Domain {
			continue
		}

		if _, dup := seen[remote]; dup {
			continue
		}

		seen[remote] = struct{}{}

		// The ended input names only the reason: the call rides in the
		// path, and huma rejects unknown properties.
		body := map[string]any{keyReason: reason}

		// Durable delivery: the outbox insert survives a restart (the proxy
		// side must not ring until its own expiry), and queueFederation
		// detaches with WithoutCancel, so the handler never waits on the
		// peer.
		s.queueFederation(ctx, remote, http.MethodPost, federation.Path("calls", call.ID, "ended"), body)
	}
}

// domainOfUserID returns the server part of a user identifier ("nick:domain").
func domainOfUserID(userID string) string {
	_, domain, found := strings.Cut(userID, ":")
	if !found {
		return ""
	}

	return domain
}

// displayNameOf returns the display name of a known user and whether the
// store knows the user at all. A push needs the distinction: a raw identifier
// in the notification title is not a name, while an in-app event can still
// fall back to it.
func (s *Service) displayNameOf(ctx context.Context, userID string) (string, bool) {
	user, err := s.repos.Users.GetUserByIDE(ctx, userID)
	if err != nil {
		log().Warn("failed to load user display name", "userID", userID, "err", err)

		return "", false
	}
	if user == nil {
		return "", false
	}

	if user.DisplayName != "" {
		return user.DisplayName, true
	}

	return user.Username, true
}

// nickOf returns the display name of a user, or the identifier when the user
// is unknown. The display name is what the chat members list and the call
// panel show; a push must not name the same person differently by their
// handle.
func (s *Service) nickOf(ctx context.Context, userID string) string {
	if name, ok := s.displayNameOf(ctx, userID); ok {
		return name
	}

	return userID
}

// sendCallPush notifies the offline sessions of the callee. Every call gets
// its own tag, so two calls in a row do not collapse into one notification.
func (s *Service) sendCallPush(ctx context.Context, call *calls.Call) {
	if s.push == nil {
		return
	}

	subs := s.offlinePushSubscriptions(ctx, call.CalleeID)
	if len(subs) == 0 {
		return
	}

	fromNick, _ := s.displayNameOf(ctx, call.CallerID)

	payload, err := json.Marshal(PushPayload{
		Title: fromNick,
		Tag:   "call-" + call.ID,
		Data: PushPayloadData{
			ChatID:   call.ChatID,
			CallID:   call.ID,
			CallKind: pushCallKindDirect,
			FromID:   call.CallerID,
			FromNick: fromNick,
		},
	})
	if err != nil {
		return
	}

	sendPushBounded(ctx, s.push, payload, subs)
}
