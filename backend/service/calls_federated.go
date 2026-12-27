package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/federation"
	"fast_chat/internal/ids"
	"fast_chat/internal/turn"
	"fast_chat/sse"
)

// startFederatedCall starts a call whose callee lives on another server. The
// local manager owns the call; the remote server only keeps an ephemeral
// shadow (see calls.TryReserveFederated) and fans the invite out to its
// callee. A failed invite ends the locally created call right away, so the
// caller does not stay busy in a call the peer never heard about.
func (s *Service) startFederatedCall(
	ctx context.Context,
	callerID, chatID, offer, calleeID, remote string,
	proof calls.CallProof,
) (*calls.Call, error) {

	if s.fed == nil {
		return nil, ErrRemoteCallee
	}

	call, err := s.calls.CreateCall(callerID, calleeID, chatID, offer, proof)
	if err != nil {
		return nil, err
	}

	body := map[string]any{
		"callId":      call.ID,
		keyChatID:     chatID,
		"callerId":    callerID,
		"calleeId":    calleeID,
		keyOffer:      offer,
		keyIceServers: s.localICE(callerID),
		// The transport names the sender explicitly and huma requires every
		// field without omitempty: without our domain the invite is a 422.
		// StartCall has already dereferenced the config to pick the federated
		// path, so the domain is always known here.
		"remoteServer": s.cfg.Server.Domain,
	}
	if proof.IdentityKey != "" {
		body[keyIdentity] = proof.IdentityKey
	}
	if proof.Signature != "" {
		body[keyOfferSig] = proof.Signature
	}

	if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(remote, federation.Path("calls", "invite")), body); err != nil {
		// The invite failed: ending the attempted registration is the cleanup,
		// and its own error cannot change the answer of the operation.
		_, _ = s.calls.EndCall(call.ID, calls.ReasonHangup) //nolint:errcheck // best-effort cleanup

		// The peer answers with the same statuses the local transport uses:
		// a busy callee is a conflict, a missing chat means the invite
		// reached nobody.
		statusErr, ok := errors.AsType[*federation.StatusError](err)
		if ok {
			switch statusErr.Status {
			case http.StatusConflict:
				return nil, calls.ErrBusyCallee
			case http.StatusForbidden:
				// The callee's server refused because the callee blocked the
				// caller locally; blocks are not federated, so the owner side
				// only learns it from this status.
				return nil, ErrUserBlocked
			case http.StatusNotFound, http.StatusGone:
				return nil, ErrCallNotFound
			}
		}

		return nil, err
	}

	return call, nil
}

// localICE returns the ICE servers of this server for a federated invite or
// answer. A relay with the secret of the TURN REST API gets short-lived
// credentials minted for the given user (see transport.iceServers), so the
// secret itself never leaves the server. A relay with static credentials is
// handed over as configured. The result serializes as
// ICEConfig{stun,turn[{urls,username,credential}]}: TURNServer.Secret has no
// JSON name.
func (s *Service) localICE(userID string) map[string]any {
	stun := []string{}
	turnServers := []config.TURNServer{}

	if s != nil && s.cfg != nil {
		stun = s.cfg.ICE.STUN
		if stun == nil {
			stun = []string{}
		}

		for _, server := range s.cfg.ICE.TURN {
			if server.Secret == "" {
				turnServers = append(turnServers, config.TURNServer{
					URLs:       server.URLs,
					Username:   server.Username,
					Credential: server.Credential,
				})

				continue
			}

			credentials := turn.Generate(server.Secret, userID, time.Now())
			turnServers = append(turnServers, config.TURNServer{
				URLs:       server.URLs,
				Username:   credentials.Username,
				Credential: credentials.Credential,
			})
		}
	}

	return map[string]any{"stun": stun, "turn": turnServers}
}

// ErrInvalidIceServers rejects an ICE configuration supplied by a peer: only
// STUN/TURN URLs with bounded lengths and no control characters are forwarded.
var ErrInvalidIceServers = errors.New("invalid ICE server configuration")

const (
	maxFederatedICEServers = 8
	maxFederatedICEURLs    = 8
	maxFederatedICEURLLen  = 512
	maxFederatedICECredLen = 256
)

// sanitizeFederatedICE validates a peer-supplied iceServers JSON value against
// the same shape this server emits (ICEConfig{stun, turn}). A peer could
// otherwise force arbitrary TURN relays or bloat every SSE event.
//
//nolint:nilnil // an absent iceServers field is represented as nil with no error
func sanitizeFederatedICE(raw any) (any, error) {
	if raw == nil {
		return nil, nil
	}
	encoded, err := json.Marshal(raw)
	if err != nil || len(encoded) > 64<<10 {
		return nil, ErrInvalidIceServers
	}
	var cfg config.ICEConfig
	if err := json.Unmarshal(encoded, &cfg); err != nil {
		return nil, ErrInvalidIceServers
	}
	if len(cfg.STUN) > maxFederatedICEServers || len(cfg.TURN) > maxFederatedICEServers {
		return nil, ErrInvalidIceServers
	}
	for _, entry := range cfg.STUN {
		if !validFederatedICEURL(entry, true) {
			return nil, ErrInvalidIceServers
		}
	}
	for _, server := range cfg.TURN {
		if len(server.URLs) == 0 || len(server.URLs) > maxFederatedICEURLs ||
			len(server.Username) > maxFederatedICECredLen ||
			len(server.Credential) > maxFederatedICECredLen ||
			hasControlChars(server.Username) || hasControlChars(server.Credential) {

			return nil, ErrInvalidIceServers
		}
		for _, entry := range server.URLs {
			if !validFederatedICEURL(entry, false) {
				return nil, ErrInvalidIceServers
			}
		}
	}
	return cfg, nil
}

func validFederatedICEURL(raw string, stunOnly bool) bool {
	if raw == "" || len(raw) > maxFederatedICEURLLen || hasControlChars(raw) || strings.ContainsAny(raw, " \t\r\n") {
		return false
	}
	lower := strings.ToLower(raw)
	valid := strings.HasPrefix(lower, "stun:") || strings.HasPrefix(lower, "stuns:") ||
		strings.HasPrefix(lower, "turn:") || strings.HasPrefix(lower, "turns:")
	if !stunOnly {
		return valid
	}
	return strings.HasPrefix(lower, "stun:") || strings.HasPrefix(lower, "stuns:")
}

func hasControlChars(value string) bool {
	for _, r := range value {
		if r < 0x20 || r == 0x7f {
			return true
		}
	}
	return false
}

// federatedInviteEvent is the payload of a call_incoming event for a call
// owned by another server. The owner field tells whose registry holds the
// call; the local side only keeps a shadow for it.
func (s *Service) federatedInviteEvent(
	ctx context.Context,
	owner, callID, chatID, callerID, offer string,
	iceServers any,
	expiresAt time.Time,
	proof calls.CallProof,
) sse.Event {

	data := map[string]any{
		callIDKey:   callID,
		keyFrom:     map[string]string{"id": callerID, keyNick: s.nickOf(ctx, callerID)},
		keyChatID:   chatID,
		keyOffer:    offer,
		"expiresAt": expiresAt.Format(time.RFC3339),
		"federated": true,
		"owner":     owner,
	}
	addCallProof(data, proof, keyOfferSig)

	// A missing ICE config stays missing on the wire: an explicit null
	// would fail the strict client guard and drop the incoming call.
	if iceServers != nil {
		data[keyIceServers] = iceServers
	}

	return sse.Event{Event: eventCallIncoming, Data: data}
}

// HandleFederatedInvite reserves the local callee for an inbound federated
// call and notifies them. A repeated invite for the same call re-sends the
// notification instead of failing: the owner retries until it gets a 200.
// A genuinely conflicting reservation stays a busy-callee rejection.
func (s *Service) allowFederatedCallInvite(owner, calleeID string) bool {
	const maxPerHour = 10
	key := owner + "\x00" + calleeID
	now := time.Now()
	cutoff := now.Add(-time.Hour)
	s.fedCallRateMu.Lock()
	defer s.fedCallRateMu.Unlock()
	if s.fedCallRate == nil {
		s.fedCallRate = make(map[string][]time.Time)
	}
	hits := s.fedCallRate[key]
	kept := hits[:0]
	for _, at := range hits {
		if at.After(cutoff) {
			kept = append(kept, at)
		}
	}
	if len(kept) >= maxPerHour {
		s.fedCallRate[key] = kept
		return false
	}
	s.fedCallRate[key] = append(kept, now)
	return true
}

func federatedCallProof(stored, provided calls.CallProof) calls.CallProof {
	if provided.IdentityKey != "" {
		return provided
	}
	return stored
}

func (s *Service) validateFederatedInvite(
	ctx context.Context,
	owner, chatID, callerID, calleeID string,
) error {

	// The invite must come from the server it claims to: the caller lives
	// on the owner side, and the callee must be local (a legacy identifier
	// without a domain counts as local). Otherwise a signed peer could
	// ring a user on a third server or spoof the caller.
	if s.cfg != nil {
		if domainOfUserID(callerID) != owner {
			return ErrNotParticipant
		}
		if d := domainOfUserID(calleeID); d != "" && d != s.cfg.Server.Domain {
			return ErrNotParticipant
		}
	}
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrCallNotFound
	}
	if chat.Type != callChatTypePrivate {
		return ErrNotPrivateChat
	}
	if !containsMember(chat.Members, callerID) || !containsMember(chat.Members, calleeID) {
		return ErrNotParticipant
	}
	if s.IsBlockedBetween(ctx, calleeID, callerID) {
		return ErrUserBlocked
	}
	return nil
}

func (s *Service) HandleFederatedInvite(
	ctx context.Context,
	owner, callID, chatID, callerID, calleeID, offer string,
	iceServers any,
	proofArgs ...calls.CallProof,
) error {

	proof := firstCallProofArg(proofArgs)
	if err := calls.ValidateProof(proof); err != nil {
		return err
	}
	if !ids.ValidOpaqueID(callID) {
		return ErrCallNotFound
	}
	if !s.allowFederatedCallInvite(owner, calleeID) {
		return ErrCallRateLimited
	}
	sanitizedICE, err := sanitizeFederatedICE(iceServers)
	if err != nil {
		return err
	}
	iceServers = sanitizedICE
	if offer == "" {
		return ErrEmptyOffer
	}
	if err := calls.ValidateOffer(offer); err != nil {
		return err
	}
	if err := s.validateFederatedInvite(ctx, owner, chatID, callerID, calleeID); err != nil {
		return err
	}

	if existing, ok := s.calls.GetFederated(callID); ok {
		sameCall := existing.Owner == owner && existing.ChatID == chatID &&
			existing.CallerID == callerID && existing.CalleeID == calleeID
		if !sameCall {
			return calls.ErrBusyCallee
		}
		// An accepted call is no longer ringing: a retried invite must
		// not ring the callee a second time.
		if existing.State != calls.StateActive {
			stored := calls.CallProof{IdentityKey: existing.OfferIdentityKey, Signature: existing.OfferSignature}
			s.sendEvent(calleeID, s.federatedInviteEvent(ctx, owner, callID, chatID, callerID, offer, iceServers,
				existing.ExpiresAt, federatedCallProof(stored, proof)))
		}
		return nil
	}

	// A federated call is a media session too. The callee may already sit
	// in a group call: the owner must hear the same busy-callee refusal a
	// local caller would get.
	if s.mediaBusy(ctx, calleeID, "") {
		return calls.ErrBusyCallee
	}
	if err := s.calls.TryReserveFederated(callID, owner, chatID, callerID, calleeID, offer, proof); err != nil {
		return err
	}
	shadow, ok := s.calls.GetFederated(callID)
	if !ok {
		return ErrCallNotFound
	}
	stored := calls.CallProof{IdentityKey: shadow.OfferIdentityKey, Signature: shadow.OfferSignature}
	s.sendEvent(calleeID, s.federatedInviteEvent(ctx, owner, callID, chatID, callerID, offer, iceServers,
		shadow.ExpiresAt, federatedCallProof(stored, proof)))
	s.sendCallPush(ctx, &calls.Call{ID: callID, CallerID: callerID, CalleeID: calleeID, ChatID: chatID})

	return nil
}

// HandleFederatedAccept accepts the owned call with the answer the peer
// sent, tells the local caller, and reports the acceptance back to the proxy
// so it can close the ringing window on its side. On the proxy side the same
// handler delivers the owner's report to the local callee.
func (s *Service) HandleFederatedAccept(ctx context.Context, callID, answer string, iceServers any, proofArgs ...calls.CallProof) error {
	proof := firstCallProofArg(proofArgs)
	if err := calls.ValidateProof(proof); err != nil {
		return err
	}
	sanitizedICE, err := sanitizeFederatedICE(iceServers)
	if err != nil {
		return err
	}
	iceServers = sanitizedICE
	if call, ok := s.calls.Get(callID); ok {
		return s.acceptOwnedFederatedCall(ctx, call, answer, iceServers, proof)
	}
	if shadow, ok := s.calls.GetFederated(callID); ok {
		return s.acceptShadowedFederatedCall(ctx, shadow, callID, iceServers, proof)
	}
	return ErrCallNotFound
}

func (s *Service) acceptOwnedFederatedCall(
	ctx context.Context,
	call *calls.Call,
	answer string,
	iceServers any,
	proof calls.CallProof,
) error {

	// A retried accept must be a no-op: the federation client retries when
	// the answer is lost, and a second click or tab is common. The call is
	// already up, both events were delivered, and answering 409 would send
	// the peer into a permanent-error path for a call that succeeded.
	if call.State == calls.StateActive {
		return nil
	}
	accepted, err := s.calls.AcceptCall(call.ID, answer, proof)
	if err != nil {
		return err
	}
	acceptedData := map[string]any{
		callIDKey: accepted.ID,
		keyAnswer: answer,
		keyFromID: accepted.CalleeID,
	}
	addCallProof(acceptedData, proof, keyAnswerSig)
	if iceServers != nil {
		acceptedData[keyIceServers] = iceServers
	}
	s.sendEvent(accepted.CallerID, sse.Event{Event: eventCallAccepted, Data: acceptedData})

	// No event for the callee: the callee is remote on this side (that is
	// why the accept arrived over federation), and the shadow branch on
	// its own server already delivered the event there.
	remote := domainOfUserID(call.CalleeID)
	if remote == "" || s.fed == nil {
		return nil
	}
	body := map[string]any{keyAnswer: answer, keyIceServers: s.localICE(call.CalleeID)}
	if proof.IdentityKey != "" {
		body[keyIdentity] = proof.IdentityKey
	}
	if proof.Signature != "" {
		body[keyAnswerSig] = proof.Signature
	}
	if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(remote, federation.Path("calls", call.ID, "accept")), body); err != nil {
		log().Warn("federated accepted report failed", "callID", call.ID, "err", err)
	}
	return nil
}

func (s *Service) acceptShadowedFederatedCall(
	_ context.Context,
	shadow *calls.FederatedInbound,
	callID string,
	iceServers any,
	proof calls.CallProof,
) error {

	// The call is active now: keep the shadow for the whole active window,
	// or the owner report about its end would find nothing. The shadow also
	// stops looking like an incoming call: the offer is dropped, so a client
	// that reconciles after a reload does not ring the callee again.
	if !s.calls.MarkFederatedActive(callID, calls.ActiveTTL) {
		return ErrCallNotFound
	}
	acceptedData := map[string]any{
		callIDKey: callID,
		keyFromID: shadow.CalleeID,
	}
	addCallProof(acceptedData, proof, keyAnswerSig)
	if iceServers != nil {
		acceptedData[keyIceServers] = iceServers
	}
	s.sendEvent(shadow.CalleeID, sse.Event{Event: eventCallAccepted, Data: acceptedData})
	return nil
}

// HandleFederatedHangup ends the owned call; the registry forwards the end
// report to the proxy through notifyEnded, so both sides get exactly one
// event. The shadow branch is defensive: the transport infers the caller as
// the signer on the proxy side, while a local hangup goes through
// hangupFederatedCall. The branch still forwards to the owner, whose ended
// report notifies the callee, should that inference ever change.
func (s *Service) HandleFederatedHangup(ctx context.Context, callID, reason string) error {
	if reason != calls.ReasonPeerLeft {
		reason = calls.ReasonHangup
	}

	if _, ok := s.calls.Get(callID); ok {
		if _, err := s.calls.EndCall(callID, reason); err != nil {
			return err
		}

		// The registry reports the ending: EndCall triggers onEnded, and
		// notifyEnded forwards it to the proxy, so no explicit report here.

		return nil
	}

	if shadow, ok := s.calls.GetFederated(callID); ok {
		// Defensive: the federated signer of a shadow is its caller, not the
		// local callee, so the current protocol never lands in this branch.
		if s.fed == nil {
			return ErrRemoteCallee
		}

		body := map[string]any{keyReason: reason}

		_, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(shadow.Owner, federation.Path("calls", callID, "hangup")), body)

		return err
	}

	return ErrCallNotFound
}

// HandleFederatedReject declines the owned call; the registry forwards the
// end report to the proxy through notifyEnded. The shadow branch is
// defensive for the same reason as in HandleFederatedHangup: the local
// callee's rejection goes through rejectFederatedCall.
func (s *Service) HandleFederatedReject(ctx context.Context, callID string) error {
	if _, ok := s.calls.Get(callID); ok {
		if _, err := s.calls.EndCall(callID, calls.ReasonRejected); err != nil {
			return err
		}

		// The registry reports the ending through onEnded like above.

		return nil
	}

	if shadow, ok := s.calls.GetFederated(callID); ok {
		// Defensive: the federated signer of a shadow is its caller, not the
		// local callee, so the current protocol never lands in this branch.
		if s.fed == nil {
			return ErrRemoteCallee
		}

		// The reject input carries no required fields: the call rides in the
		// path, and huma rejects unknown properties.
		_, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(shadow.Owner, federation.Path("calls", callID, "reject")), map[string]any{})

		return err
	}

	return ErrCallNotFound
}

// HandleFederatedIce delivers an ICE candidate to the other side. On the
// owner side the candidate goes to the local peer and, when that peer is
// remote, on to the proxy. On the proxy side the transport infers the caller
// as the signer, so a candidate from the owner is delivered to the local
// callee. Forwarding a candidate from the callee to the owner is defensive:
// local candidates already go through iceFederatedCall.
func (s *Service) HandleFederatedIce(ctx context.Context, callID, fromID string, candidate json.RawMessage) error {
	if err := calls.ValidateICECandidate(candidate); err != nil {
		return err
	}

	if call, ok := s.calls.Get(callID); ok {
		if !call.Participant(fromID) {
			return ErrNotParticipant
		}

		peer := call.Peer(fromID)

		s.sendEvent(peer, sse.Event{Event: eventCallICE, Data: map[string]any{
			callIDKey:    call.ID,
			keyCandidate: candidate,
		}})

		if remote := domainOfUserID(peer); remote != "" && !s.isLocalUserID(peer) && s.fed != nil {
			body := map[string]any{keyCandidate: candidate}

			if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(remote, federation.Path("calls", callID, "ice")), body); err != nil {
				log().Warn("federated ice forward failed", "callID", callID, "err", err)
			}
		}

		return nil
	}

	if shadow, ok := s.calls.GetFederated(callID); ok {
		if fromID == shadow.CalleeID {
			// Defensive: the federated signer of a shadow is its caller, so
			// the current protocol never forwards from here.
			if s.fed == nil {
				return ErrRemoteCallee
			}

			body := map[string]any{keyCandidate: candidate}

			_, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(shadow.Owner, federation.Path("calls", callID, "ice")), body)

			return err
		}

		s.sendEvent(shadow.CalleeID, sse.Event{Event: eventCallICE, Data: map[string]any{
			callIDKey:    callID,
			keyCandidate: candidate,
		}})

		return nil
	}

	return ErrCallNotFound
}

// HandleFederatedEnded drops the shadow of a call the owner finished and
// tells the local callee. A repeated report is a no-op: the first one
// already removed the shadow.
func (s *Service) HandleFederatedEnded(_ context.Context, callID, reason string) error {
	shadow, ok := s.calls.GetFederated(callID)

	s.calls.RemoveFederated(callID)

	if !ok {
		return nil
	}

	s.sendEvent(shadow.CalleeID, sse.Event{Event: eventCallEnded, Data: map[string]any{
		callIDKey: callID,
		keyChatID: shadow.ChatID,
		keyReason: reason,
	}})

	return nil
}

// containsMember reports whether the chat members hold the given user.
func containsMember(members []string, userID string) bool {
	return slices.Contains(members, userID)
}

// proxyShadow loads the federated shadow of a call the local registry does
// not own. It reports ErrCallNotFound when there is no shadow and
// ErrNotParticipant when the user is not its callee: on the proxy side only
// the callee is local, the caller lives on the owner server.
func (s *Service) proxyShadow(callID, userID string) (*calls.FederatedInbound, error) {
	if s.calls == nil {
		return nil, ErrCallNotFound
	}

	shadow, ok := s.calls.GetFederated(callID)
	if !ok {
		return nil, ErrCallNotFound
	}

	if shadow.CalleeID != userID {
		return nil, ErrNotParticipant
	}

	return shadow, nil
}

// federatedNotFound reports whether err is a permanent "no such call" answer
// of the owner: a gone call on the owner side means the local shadow is
// stale and must go.
func federatedNotFound(err error) bool {
	var statusErr *federation.StatusError
	if !errors.As(err, &statusErr) {
		return false
	}

	return statusErr.Status == http.StatusNotFound || statusErr.Status == http.StatusGone
}

// proxyOwner refuses the forward when the shadow points back at this server:
// the call would bounce between the federated handlers forever. A shadow
// whose owner is local is stale: the local registry would hold the call.
func (s *Service) proxyOwner(shadow *calls.FederatedInbound) (string, bool) {
	if s.cfg == nil {
		return "", false
	}

	if shadow.Owner == s.cfg.Server.Domain {
		return "", false
	}

	return shadow.Owner, true
}

// acceptFederatedCall accepts a call owned by another server. The answer goes
// to the owner; the local side changes nothing and waits for the owner's
// accepted report (see HandleFederatedAccept), which notifies the callee.
func (s *Service) acceptFederatedCall(ctx context.Context, callID, userID, answer string, proof calls.CallProof) (*calls.Call, error) {
	shadow, err := s.proxyShadow(callID, userID)
	if err != nil {
		return nil, err
	}

	// The local callee may have entered a group call after the invite was
	// sent. Accepting the federated call would start a second media session.
	// NB: not mediaBusy — the user is the callee of this shadow, so
	// CurrentCall would self-match and every Accept would fail busy.
	if s.userInGroupCall(ctx, userID) {
		return nil, calls.ErrBusyCaller
	}

	if err := calls.ValidateAnswer(answer); err != nil {
		return nil, err
	}

	if s.fed == nil {
		return nil, ErrRemoteCallee
	}

	owner, ok := s.proxyOwner(shadow)
	if !ok {
		return nil, ErrCallNotFound
	}

	body := map[string]any{keyAnswer: answer, keyIceServers: s.localICE(userID)}
	if proof.IdentityKey != "" {
		body[keyIdentity] = proof.IdentityKey
	}
	if proof.Signature != "" {
		body[keyAnswerSig] = proof.Signature
	}

	if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(owner, federation.Path("calls", callID, "accept")), body); err != nil {
		if federatedNotFound(err) {
			s.calls.RemoveFederated(callID)

			return nil, ErrCallNotFound
		}

		log().Warn("federated accept forward failed", "callID", callID, "err", err)

		return nil, err
	}

	return &calls.Call{
		ID:                shadow.CallID,
		CallerID:          shadow.CallerID,
		CalleeID:          shadow.CalleeID,
		ChatID:            shadow.ChatID,
		State:             calls.StateActive,
		Answer:            answer,
		AnswerIdentityKey: proof.IdentityKey,
		AnswerSignature:   proof.Signature,
	}, nil
}

// rejectFederatedCall declines a call owned by another server. The rejection
// goes to the owner; the local side changes nothing and waits for the owner's
// ended report (see HandleFederatedEnded), which notifies the callee.
func (s *Service) rejectFederatedCall(ctx context.Context, callID, userID string) error {
	shadow, err := s.proxyShadow(callID, userID)
	if err != nil {
		return err
	}

	if s.fed == nil {
		return ErrRemoteCallee
	}

	owner, ok := s.proxyOwner(shadow)
	if !ok {
		return ErrCallNotFound
	}

	// The reject input carries no required fields: the call rides in the
	// path, and huma rejects unknown properties.
	if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(owner, federation.Path("calls", callID, "reject")), map[string]any{}); err != nil {
		if federatedNotFound(err) {
			s.calls.RemoveFederated(callID)

			return ErrCallNotFound
		}

		log().Warn("federated reject forward failed", "callID", callID, "err", err)

		return err
	}

	return nil
}

// hangupFederatedCall ends a call owned by another server. The hangup goes to
// the owner; the local side changes nothing and waits for the owner's ended
// report (see HandleFederatedEnded), so both sides get exactly one event.
func (s *Service) hangupFederatedCall(ctx context.Context, callID, userID, reason string) error {
	shadow, err := s.proxyShadow(callID, userID)
	if err != nil {
		return err
	}

	if reason != calls.ReasonPeerLeft {
		reason = calls.ReasonHangup
	}

	if s.fed == nil {
		return ErrRemoteCallee
	}

	owner, ok := s.proxyOwner(shadow)
	if !ok {
		return ErrCallNotFound
	}

	body := map[string]any{keyReason: reason}

	if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(owner, federation.Path("calls", callID, "hangup")), body); err != nil {
		if federatedNotFound(err) {
			s.calls.RemoveFederated(callID)

			return ErrCallNotFound
		}

		log().Warn("federated hangup forward failed", "callID", callID, "err", err)

		return err
	}

	return nil
}

// iceFederatedCall passes a local ICE candidate to the owner of the call.
// Nothing is delivered locally: the only local participant is the sender.
func (s *Service) iceFederatedCall(ctx context.Context, callID, userID string, candidate json.RawMessage) error {
	shadow, err := s.proxyShadow(callID, userID)
	if err != nil {
		return err
	}

	if err := calls.ValidateICECandidate(candidate); err != nil {
		return err
	}

	if s.fed == nil {
		return ErrRemoteCallee
	}

	owner, ok := s.proxyOwner(shadow)
	if !ok {
		return ErrCallNotFound
	}

	body := map[string]any{keyCandidate: candidate}

	if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(owner, federation.Path("calls", callID, "ice")), body); err != nil {
		if federatedNotFound(err) {
			s.calls.RemoveFederated(callID)

			return ErrCallNotFound
		}

		log().Warn("federated ice forward failed", "callID", callID, "err", err)

		return err
	}

	return nil
}
