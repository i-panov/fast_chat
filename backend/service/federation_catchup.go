package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// federationSender is the signed server-to-server client the catch-up worker
// uses. It is an interface so the service can be tested without a peer.
type federationSender interface {
	URL(remoteServer, path string) string
	Request(ctx context.Context, method, urlStr string, body any) ([]byte, error)
}

// SetFederationClient attaches the signed client to the service. It is
// called once at startup: the catch-up worker needs it to pull the deltas the
// peers have for this server.
func (s *Service) SetFederationClient(client federationSender) {
	s.fed = client
}

// RunFederationCatchup pulls the deltas the peers have for this server and
// applies them.
//
// It is the second half of the delivery guarantee: the outbox pushes what
// this server has, the catch-up pulls what the peer has. Together they
// cover a peer that was unreachable when the message was written.
func (s *Service) RunFederationCatchup(ctx context.Context, interval time.Duration) {
	if s.fed == nil {
		return
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.catchupOnce(ctx)
		}
	}
}

// catchupOnce polls every peer this server has a chat with.
func (s *Service) catchupOnce(ctx context.Context) {
	servers, err := s.repos.Federation.GetFederatedServers(ctx)
	if err != nil {
		log().Error("federation peers could not be listed", "err", err)
		return
	}

	// Poll peers in parallel with a small worker cap: one unreachable peer
	// took up to ~33 seconds and delayed every other peer's catch-up.
	const catchupWorkers = 4
	sem := make(chan struct{}, catchupWorkers)
	var wg sync.WaitGroup
	for _, peer := range servers {
		wg.Add(1)
		sem <- struct{}{}
		go func(peer string) {
			defer wg.Done()
			defer func() { <-sem }()
			s.catchupPeer(ctx, peer)
		}(peer)
	}
	wg.Wait()
}

// maxCatchupRounds bounds one peer's catch-up: a peer receiving live
// writes could otherwise keep every page full forever. The cursor below
// always points at undelivered data, so the remainder arrives next tick.
const maxCatchupRounds = 50

// peerClockSkewTolerance is the most a peer's clock may run ahead of ours for
// its cursor to be accepted. Without the clamp a peer could send ServerNow or
// NextSince far in the future once and permanently skip every later row.
const peerClockSkewTolerance = time.Minute

// clampPeerCursor limits a peer-supplied cursor to our clock plus a small
// tolerance. A zero result means the cursor is unusable.
func clampPeerCursor(cursor, now time.Time) time.Time {
	if cursor.IsZero() {
		return cursor
	}
	if cursor.After(now.Add(peerClockSkewTolerance)) {
		return now.Add(peerClockSkewTolerance)
	}
	return cursor
}

// catchupPeer pulls the peer's delta page by page and applies it. Pages
// are applied as they arrive (bounded memory); the cursor advances to
// ServerNow only on a complete drain, otherwise to the pending NextSince
// so nothing is skipped.
func (s *Service) catchupPeer(ctx context.Context, peer string) {
	since := s.repos.Federation.GetFederationCursor(ctx, peer)
	cursor := since
	cursorID := ""
	localNow := time.Now().UTC()

	for round := 0; ; round++ {
		syncURL := s.fed.URL(peer, federation.Path("sync")+"?since="+url.QueryEscape(cursor.Format(time.RFC3339))+"&sinceId="+url.QueryEscape(cursorID))

		data, err := s.fed.Request(ctx, http.MethodGet, syncURL, nil)
		if err != nil {
			log().Info("federation catch-up failed", "peer", peer, "err", err)
			return
		}

		var delta SyncFederatedResponse
		if err := json.Unmarshal(data, &delta); err != nil {
			log().Warn("federation catch-up response could not be parsed", "peer", peer, "err", err)
			return
		}

		// A peer's clock (or a forged report) must not push the cursor into
		// the future: every row stamped before that cursor would be skipped
		// forever.
		delta.ServerNow = clampPeerCursor(delta.ServerNow, localNow)
		if delta.NextSince != "" {
			if next, parseErr := time.Parse(time.RFC3339, delta.NextSince); parseErr == nil {
				if clamped := clampPeerCursor(next, localNow); !clamped.Equal(next) {
					delta.NextSince = clamped.UTC().Format(time.RFC3339)
				}
			}
		}

		// Do not advance the cursor past a page that did not fully apply.
		// Applied rows are idempotent, so the next tick retries the page.
		if !s.applyFederatedDelta(ctx, peer, &delta) {
			log().Warn("federation catch-up page could not be fully applied", "peer", peer)
			break
		}

		if delta.NextSince == "" || round+1 >= maxCatchupRounds {
			if delta.NextSince != "" {
				// Drained the round budget with more pending: park the
				// cursor at the continuation instead of ServerNow so the
				// remainder is picked up next tick. The id tiebreaker
				// does not persist across ticks (documented above), so
				// only the time part carries over.
				if next, err := time.Parse(time.RFC3339, delta.NextSince); err == nil && !next.Before(cursor) {
					cursor = next
				}
			} else if delta.ServerNow.After(cursor) {
				cursor = delta.ServerNow
			}
			break
		}

		next, err := time.Parse(time.RFC3339, delta.NextSince)
		if err != nil {
			// A cursor we cannot parse is not a reason to skip the rest of
			// the backlog: keep the cursor at the last applied page and
			// retry from there on the next tick.
			log().Warn("federation catch-up next cursor could not be parsed", "peer", peer, "err", err)
			break
		}
		if next.Before(cursor) {
			// The peer's clock stepped backwards. Moving our cursor with it
			// would re-read the same rows at best and skip the window the
			// peer has not re-stamped at worst: hold the cursor and say so.
			log().Warn("federation catch-up cursor went backwards, holding the current one",
				"peer", peer, "cursor", cursor, "next", next)
			break
		}
		cursor = next
		cursorID = delta.NextSinceID
	}

	// The cursor only moves forward: a peer whose clock went backwards must
	// not make this server skip the messages in between. The persisted
	// cursor is time-only (the id tiebreaker lives for one drain): resuming
	// across ticks may redeliver the boundary tail, which applyFederatedDelta
	// absorbs idempotently.
	if cursor.After(since) {
		if err := s.repos.Federation.SetFederationCursor(ctx, peer, cursor); err != nil {
			log().Error("federation cursor could not be stored", "peer", peer, "err", err)
		}
	}
}

// applyFederatedDelta applies the chats, messages and deletions a peer
// reported. Every step is idempotent: the peer may send the same delta
// twice, and the pull may overlap with a message that arrived through the
// outbox.
// applyFederatedDelta reports whether every row in the page was applied (or
// deliberately skipped as non-retryable). A false result keeps the catch-up
// cursor before this page so a transient store failure is retried instead of
// losing the rows forever.
func (s *Service) applyFederatedDelta(ctx context.Context, peer string, delta *SyncFederatedResponse) bool {
	applied := true

	// Perf note: applyFederatedChatGroupCall looks up each replica's active
	// call one by one; batch those lookups into ActiveGroupCallsByChats here
	// if the chat loop ever becomes hot.
	for i := range delta.Chats {
		if !s.ensureRemoteChatAt(ctx, peer, &delta.Chats[i], delta.ServerNow) {
			applied = false
		}
	}

	for i := range delta.Messages {
		if !s.applyFederatedMessage(ctx, peer, &delta.Messages[i]) {
			applied = false
		}
	}

	for i := range delta.ThreadMessages {
		if !s.applyFederatedMessage(ctx, peer, &delta.ThreadMessages[i]) {
			applied = false
		}
	}

	for i := range delta.Reactions {
		if !s.applyFederatedReaction(ctx, peer, &delta.Reactions[i], true) {
			applied = false
		}
	}

	for i := range delta.ReactionDeletions {
		if !s.applyFederatedReactionDeletion(ctx, peer, &delta.ReactionDeletions[i]) {
			applied = false
		}
	}

	for i := range delta.Edits {
		if !s.applyFederatedEdit(ctx, peer, &delta.Edits[i]) {
			applied = false
		}
	}

	for _, deleted := range delta.DeletedMessages {
		chat, err := s.repos.Chats.GetChatE(ctx, deleted.ChatID)
		if err != nil {
			log().Warn("federation catch-up could not load chat for deletion", "chatID", deleted.ChatID, "err", err)
			return false
		}
		if chat == nil {
			continue
		}
		// A replica is owned by the peer. A locally owned group has no
		// RemoteServer: the peer may report a deletion there for its own
		// users, and DeleteFederatedMessage checks the author. This covers
		// the participant→owner direction that the outbox alone loses after
		// its attempt limit.
		if chat.RemoteServer != "" && chat.RemoteServer != peer {
			continue
		}
		if chat.RemoteServer == "" {
			clone := *chat
			clone.FederatedPeer = peer
			chat = &clone
		}

		// A deletion of a message that is already gone is not an error: the
		// peer and this server may have processed it in a different order.
		err = s.DeleteFederatedMessage(ctx, chat, deleted.MessageID, 0)
		if err != nil && !errorsIsMessageNotFound(err) && !isPermanentFederationApplyError(err) {
			log().Info("federation deletion could not be applied", "peer", peer, "messageID", deleted.MessageID, "err", err)
			applied = false
		}
	}

	return applied
}

// isPermanentFederationApplyError reports errors that will repeat for this
// row forever. They are skipped so one poisoned message cannot stop the
// peer's whole delta stream; transient failures keep the retry behaviour.
func isPermanentFederationApplyError(err error) bool {
	for _, sentinel := range []error{
		ErrUserBlocked,
		ErrMessageTooLong,
		ErrFederatedFromNotRemote,
		ErrFederatedAuthorNotRemote,
		ErrInvalidCoordinates,
		ErrEmptyMessage,
		ErrFederatedIDRequired,
		ErrFederatedIDInvalid,
		ErrBotEncryptionRequired,
		ErrBotEncryptionForbidden,
		ErrBotMarkupInvalid,
		ErrInvalidReaction,
		ErrMessageNotFound,
		ErrDeleteWindowExpired,
		ErrDeletingNotAllowed,
		ErrMissingEncryptedPayload,
		ErrEncryptedPayloadTooLarge,
		ErrInvalidEncryptedPayload,
		ErrUnsupportedPayloadVersion,
		ErrInvalidNonce,
		ErrInvalidBox,
		ErrMissingEnvelopes,
		ErrEmptyKeyID,
		ErrTooManyFiles,
		// A delta row whose thread id collides with a thread of another chat
		// (or whose parent vanished) fails forever. Both the service and the
		// store return their own sentinel here. Without them in this list one
		// poisoned row would pin the peer's cursor on the same page forever
		// and stop the whole delta stream.
		ErrThreadNotFound,
		store.ErrThreadNotFound,
		store.ErrMessageIDConflict,
	} {
		if errors.Is(err, sentinel) {
			return true
		}
	}
	return false
}

// applyFederatedReaction applies a live reaction from a peer delta.
func (s *Service) applyFederatedReaction(
	ctx context.Context,
	peer string,
	reaction *model.MessageReaction,
	add bool,
) bool {

	return s.applyFederatedReactionChange(
		ctx, peer, reaction.MessageID, reaction.UserID, reaction.Emoji, add, reaction.CreatedAt,
	)
}

// applyFederatedReactionDeletion applies a reaction tombstone from a peer.
func (s *Service) applyFederatedReactionDeletion(
	ctx context.Context,
	peer string,
	deletion *model.ReactionDeletion,
) bool {

	return s.applyFederatedReactionChange(
		ctx, peer, deletion.MessageID, deletion.UserID, deletion.Emoji, false, deletion.RemovedAt,
	)
}

// applyFederatedReactionChange is the shared body of the add and remove
// application paths. A message that is already gone (deleted before the
// catch-up) is skipped: the reaction has no visible target left.
func (s *Service) applyFederatedReactionChange(
	ctx context.Context,
	peer, messageID, userID, emoji string,
	add bool,
	at time.Time,
) bool {

	msg, err := s.repos.Messages.GetMessageByID(ctx, messageID)
	if err != nil {
		return true
	}
	chat, err := s.repos.Chats.GetChatE(ctx, msg.ChatID)
	if err != nil {
		log().Warn("federation reaction could not load chat", "chatID", msg.ChatID, "err", err)

		return false
	}
	if chat == nil || (chat.RemoteServer != "" && chat.RemoteServer != peer) {
		return true
	}
	if !containsMember(chat.Members, userID) {
		return true
	}
	// A locally owned chat has no RemoteServer: only the peer that owns the
	// actor may report that actor's reaction. Without this a peer could
	// forge or delete reactions of local users.
	if chat.RemoteServer == "" && !UserIDBelongsToServer(userID, peer) {
		log().Info("federation reaction skipped: author belongs to another server",
			"peer", peer, "userID", userID)
		return true
	}
	if at.IsZero() {
		at = time.Now().UTC()
	}
	// A reaction restored by catch-up is applied now, not at its source
	// instant: otherwise a client syncing later (cursor > source time) would
	// never see it, the same class of bug as the updated_at fix for messages.
	// The source instant is still used for the live relay below.
	appliedAt := time.Now().UTC()
	if _, err := s.ApplyFederatedReaction(ctx, chat, messageID, userID, emoji, add, appliedAt); err != nil {
		log().Info("federation reaction could not be applied", "peer", peer, "messageID", messageID, "err", err)
		return false
	}

	// A locally owned group is the hub: the live path relays a reaction to
	// the other member servers, so the catch-up path has to do the same or
	// the third servers never learn about a reaction restored after an
	// offline window.
	if chat.RemoteServer == "" {
		s.RelayReaction(ctx, chat, messageID, userID, emoji, add, at, peer)
	}

	return true
}

// applyFederatedMessage applies a single chat or thread message a peer
// reported. Reply context travels with the delta: SendFederatedMessage
// re-validates that the parent lives in the same chat.
func (s *Service) applyFederatedMessage(ctx context.Context, peer string, msg *model.Message) bool {
	// The peer holds the messages of this server too: they are our own
	// messages, echoed back by the catch-up.
	if UserIDBelongsToServer(msg.FromID, s.cfg.Server.Domain) {
		return true
	}

	chat, err := s.repos.Chats.GetChatE(ctx, msg.ChatID)
	if err != nil {
		log().Warn("federation message could not load chat", "peer", peer, "chatID", msg.ChatID, "err", err)

		return false
	}
	if chat == nil {
		log().Info("federation message skipped: unknown chat", "peer", peer, "chatID", msg.ChatID)
		return true
	}
	// A replica is owned by the peer. A locally owned group has no
	// RemoteServer: its owner is this server, and the peer may only report
	// messages of its own users there. This is the participant→owner half of
	// the delivery guarantee: after the outbox exhausts its attempts, the
	// only remaining copy of the message is on the participant server.
	if chat.RemoteServer != "" && chat.RemoteServer != peer {
		log().Info("federation message skipped: foreign chat", "peer", peer, "chatID", msg.ChatID)
		return true
	}
	if chat.RemoteServer == "" && !UserIDBelongsToServer(msg.FromID, peer) {
		log().Info("federation message skipped: author belongs to another server",
			"peer", peer, "chatID", msg.ChatID, "from", msg.FromID)
		return true
	}
	if !containsMember(chat.Members, msg.FromID) {
		log().Info("federation message skipped: author is not a member", "peer", peer, "from", msg.FromID)
		return true
	}

	maxLen := MaxMessageLen
	if msg.Encrypted {
		maxLen = EncryptedMaxLen
	}

	var replyToID string
	if msg.ReplyTo != nil {
		replyToID = msg.ReplyTo.MessageID
	}

	// The attachments travel with the delta as remote placeholders: the peer
	// holds the bytes, so the metadata is what the members need to fetch them
	// through the federation proxy.
	in := &FederatedInboundMessage{
		ID:       msg.ID,
		FromID:   msg.FromID,
		FromNick: msg.FromNick,
		Text:     msg.Text,
		// The delta carries the source timestamp; using the application time
		// would reorder a backlog into one "now" block and extend edit/delete
		// windows for old messages.
		CreatedAt:        msg.CreatedAt,
		ReplyToID:        replyToID,
		ThreadID:         msg.ThreadID,
		Location:         msg.Location,
		ReplyMarkup:      msg.ReplyMarkup,
		Encrypted:        msg.Encrypted,
		EncryptedPayload: msg.EncryptedPayload,
		Files:            msg.Files,
	}

	in.Peer = peer
	if _, err := s.SendFederatedMessage(ctx, chat, in, maxLen); err != nil {
		log().Info("federation message could not be applied", "peer", peer, "messageID", msg.ID, "err", err)
		// A permanent rejection of this row must not wedge the cursor for
		// the whole peer. Skipping the row keeps every other chat flowing.
		return isPermanentFederationApplyError(err)
	}

	return true
}

// applyFederatedEdit replays an edit the live relay never delivered.
//
// A message this server does not have is skipped: the message page of the same
// delta is applied before the edits, so a missing row here means the peer
// edited a message this replica never received, and the tombstone path is what
// cleans the rest up. A replay that is not newer than the edit already on the
// row is dropped as well: the outbox PATCH and the catch-up can arrive in
// either order.
func (s *Service) applyFederatedEdit(ctx context.Context, peer string, dto *FederatedEditDTO) bool {
	chat, err := s.repos.Chats.GetChatE(ctx, dto.ChatID)
	if err != nil {
		log().Warn("federation edit could not load chat", "peer", peer, "chatID", dto.ChatID, "err", err)

		return false
	}
	if chat == nil {
		log().Info("federation edit skipped: unknown chat", "peer", peer, "chatID", dto.ChatID)
		return true
	}
	if chat.RemoteServer != "" && chat.RemoteServer != peer {
		log().Info("federation edit skipped: foreign chat", "peer", peer, "chatID", dto.ChatID)
		return true
	}
	if chat.RemoteServer == "" {
		clone := *chat
		clone.FederatedPeer = peer
		chat = &clone
	}

	stored, err := s.repos.Messages.GetMessage(ctx, dto.ChatID, dto.MessageID)
	if err != nil {
		log().Info("federation edit skipped: unknown message", "peer", peer, "messageID", dto.MessageID)
		return true
	}
	if !s.federatedAuthorAllowed(chat, stored.FromID) {
		log().Info("federation edit skipped: author belongs to another server",
			"peer", peer, "messageID", dto.MessageID)
		return true
	}
	if stored.EditedAt != nil && !dto.EditedAt.After(*stored.EditedAt) {
		return true
	}

	encrypted := dto.Encrypted
	payload := dto.EncryptedPayload
	req := &DecodedEditRequest{
		Text: dto.Text, FileIDs: dto.FileIDs,
		Encrypted: &encrypted, EncryptedPayload: &payload,
		Mentions: dto.Mentions,
	}
	if dto.ReplyMarkup != nil {
		raw, marshalErr := json.Marshal(dto.ReplyMarkup)
		if marshalErr == nil {
			req.ReplyMarkup = raw
		}
	}
	if dto.Location != nil {
		raw, marshalErr := json.Marshal(dto.Location)
		if marshalErr != nil {
			log().Info("federation edit skipped: unencodable location", "messageID", dto.MessageID, "err", marshalErr)
			return true
		}
		req.Location = raw
	} else {
		req.ClearLocation = true
	}

	if _, err := s.applyFederatedEditAt(
		ctx, chat, dto.MessageID, dto.ThreadID, req, &stored, dto.EditedAt, time.Now().UTC(),
	); err != nil {
		log().Info("federation edit could not be applied", "peer", peer, "messageID", dto.MessageID, "err", err)
		return isPermanentFederationApplyError(err)
	}

	return true
}

// ensureRemoteChat keeps the old signature for callers that have no page
// snapshot instant.
//
//nolint:unparam // test-compatible wrapper keeps the original three-argument signature.
func (s *Service) ensureRemoteChat(ctx context.Context, peer string, chat *FederatedChatDTO) bool {
	return s.ensureRemoteChatAt(ctx, peer, chat, time.Time{})
}

// ensureRemoteChatAt creates the chat locally when the peer reports a chat this
// server does not know yet, and keeps the membership of a known chat in sync.
//
// The peer is authoritative for the chat: it holds the conversation on both
// sides. A change of the membership has to reach the local members even when
// the change itself was made while this server was offline.
//
// snapshotAt is the owner's ServerNow for this catch-up page. It decides
// whether an absent active call in the snapshot is allowed to end the local
// replica.
func (s *Service) ensureRemoteChatAt(ctx context.Context, peer string, chat *FederatedChatDTO, snapshotAt time.Time) bool {
	existing, err := s.repos.Chats.GetChatE(ctx, chat.ID)
	if err != nil {
		log().Warn("federated chat report could not load existing chat", "peer", peer, "chatID", chat.ID, "err", err)

		return false
	}
	ok := existing != nil
	if err := validFederatedChatReport(chat, peer, s.ServerDomain(), !ok); err != nil {
		log().Warn("federated chat report rejected", "peer", peer, "chatID", chat.ID, "err", err)
		return true
	}
	if chat.BotID != "" && !containsMember(chat.Members, chat.BotID) {
		log().Warn("federated chat has bot outside members", "chatID", chat.ID)
		return true
	}
	mode := chat.BotEncryptionMode
	if chat.BotID != "" && !UserIDBelongsToServer(chat.BotID, peer) {
		bot, err := s.repos.Bots.GetBotE(ctx, chat.BotID)
		if err != nil {
			log().Warn("federated chat report could not load bot", "peer", peer, "botID", chat.BotID, "err", err)

			return false
		}
		if bot != nil {
			mode = bot.EncryptionMode
		}
	}
	if ok {
		return s.updateRemoteChat(ctx, peer, existing, chat, mode, snapshotAt)
	}

	createdAt := chat.CreatedAt
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	}

	remote := &model.Chat{
		ID:                chat.ID,
		Type:              chat.Type,
		Name:              federatedChatName(chat.Name),
		OwnerID:           chat.OwnerID,
		Members:           chat.Members,
		RemoteServer:      peer,
		BotID:             chat.BotID,
		BotEncryptionMode: mode,
		Description:       chat.Description,
		EncryptionMode:    chat.EncryptionMode,
		Username:          federatedChannelUsername(chat.Username, peer, chat.Type),
		CreatedAt:         createdAt,
	}

	if err := s.repos.Chats.CreateRemoteChat(ctx, remote); err != nil {
		log().Warn("federated chat could not be created", "peer", peer, "chatID", chat.ID, "err", err)
		return false
	}
	// Known limitation: on the create path there is no previous active call to
	// match, so a snapshot whose starter already left the chat is permanently
	// skipped. Adopting it would need a test-only seam to fake the prior call.
	applied := s.applyFederatedChatGroupCallAt(ctx, peer, remote, chat.ActiveGroupCall, snapshotAt)
	s.announceRemoteChat(ctx, remote)

	return applied
}

// announceRemoteChat publishes a newly created replica after the chat row is
// already stored. Call application is reported separately so a failed call
// replica cannot suppress the chat itself.
func (s *Service) announceRemoteChat(ctx context.Context, chat *model.Chat) {
	s.ensureBotChatReplica(ctx, chat)

	enriched := s.EnrichChat(ctx, chat)
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatCreated, Data: enriched})
	}
}

// updateRemoteChat applies a peer delta to a replica this server already
// knows. A failed membership sync returns false before the call snapshot is
// validated, so a removed user cannot be accepted against the stale list.
func (s *Service) updateRemoteChat(
	ctx context.Context,
	peer string,
	existing *model.Chat,
	chat *FederatedChatDTO,
	mode string,
	snapshotAt time.Time,
) bool {

	if existing.RemoteServer != peer {
		return true
	}

	applied := true
	if chat.BotID != "" && (existing.BotID != chat.BotID || existing.BotEncryptionMode != mode) {
		if err := s.repos.Chats.SetChatBot(ctx, existing.ID, chat.BotID, mode); err != nil {
			log().Warn("federated bot chat metadata could not be restored", "chatID", chat.ID, "err", err)
			applied = false
		} else {
			existing.BotID = chat.BotID
			existing.BotEncryptionMode = mode
			s.ensureBotChatReplica(ctx, existing)
			view := s.EnrichChat(ctx, existing)
			for _, memberID := range existing.Members {
				s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: view})
			}
		}
	}

	if existing.Type == chatTypeChannel {
		desiredUsername := federatedChannelUsername(chat.Username, peer, chat.Type)
		desiredName := federatedChatName(chat.Name)
		if existing.Name != desiredName ||
			existing.Description != chat.Description ||
			existing.EncryptionMode != chat.EncryptionMode ||
			existing.Username != desiredUsername {

			if err := s.repos.Chats.UpdateChannelMetadata(ctx, existing.ID, desiredName, chat.Description, chat.EncryptionMode, desiredUsername); err != nil {
				log().Warn("federated channel metadata could not be updated", "peer", peer, "chatID", chat.ID, "err", err)
				applied = false
			} else {
				existing.Name = desiredName
				existing.Description = chat.Description
				existing.EncryptionMode = chat.EncryptionMode
				existing.Username = desiredUsername
				view := s.EnrichChat(ctx, existing)
				for _, memberID := range existing.Members {
					s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: view})
				}
			}
		}
	}

	membersChanged := len(chat.Members) > 0 && !sameMemberSet(existing.Members, chat.Members)
	if !s.syncRemoteChatMembers(ctx, peer, existing, chat) {
		return false
	}
	if membersChanged {
		existing = s.chatAfterMemberSync(ctx, existing)
	}
	if !s.applyFederatedChatGroupCallAt(ctx, peer, existing, chat.ActiveGroupCall, snapshotAt) {
		applied = false
	}

	return applied
}

// chatAfterMemberSync reloads a chat after its membership was replaced. On a
// store miss it returns the value passed in, so the caller keeps the previous
// membership rather than dropping the chat.
func (s *Service) chatAfterMemberSync(ctx context.Context, chat *model.Chat) *model.Chat {
	updated, err := s.repos.Chats.GetChatE(ctx, chat.ID)
	if err != nil {
		log().Warn("federated chat reload after member sync failed", "chatID", chat.ID, "err", err)

		return chat
	}
	if updated != nil {
		return updated
	}

	return chat
}

// ensureBotChatReplica restores the local bot lookup when a federated chat
// replica carries bot metadata after a catch-up.
func (s *Service) ensureBotChatReplica(ctx context.Context, chat *model.Chat) {
	if chat.BotID == "" {
		return
	}
	bot, err := s.repos.Bots.GetBotE(ctx, chat.BotID)
	if err != nil {
		log().Warn("federated bot chat replica could not load bot", "chatID", chat.ID, "botID", chat.BotID, "err", err)

		return
	}
	if bot == nil {
		return
	}
	for _, memberID := range chat.Members {
		if memberID == chat.BotID {
			continue
		}
		if err := s.repos.Bots.CreateBotChat(ctx, chat.BotID, memberID, chat.ID); err != nil {
			log().Warn("federated bot chat replica could not be created", "chatID", chat.ID, "err", err)
		}
	}
}

// syncRemoteChatMembers applies the membership the peer reports to a chat
// this server already knows.
func (s *Service) syncRemoteChatMembers(ctx context.Context, peer string, existing *model.Chat, chat *FederatedChatDTO) bool {
	// An empty list would empty the chat. The peer always reports its
	// members, so an empty list means that the report is broken: applying it
	// would take the local users out of a chat they are still part of.
	if len(chat.Members) == 0 {
		log().Warn("federated chat without members, membership left untouched", "peer", peer, "chatID", chat.ID)
		return true
	}

	if sameMemberSet(existing.Members, chat.Members) {
		return true
	}
	if existing.Type == chatTypePrivate && !FederatedChatMembersValid(chat.Members, peer, s.ServerDomain()) {
		log().Warn("federated private chat membership shape rejected",
			"peer", peer, "chatID", existing.ID, "members", chat.Members)
		return true
	}

	if err := s.repos.Chats.ReplaceChatMembers(ctx, existing.ID, chat.Members); err != nil {
		log().Warn("federated chat membership could not be updated", "peer", peer, "chatID", chat.ID, "err", err)
		return false
	}

	updated, err := s.repos.Chats.GetChatE(ctx, existing.ID)
	if err != nil {
		log().Warn("federated chat reload after membership update failed", "chatID", existing.ID, "err", err)

		return false
	}
	if updated == nil {
		return true
	}

	enriched := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatUpdated, Data: enriched})
	}

	// Members the peer dropped learn about it right away instead of seeing a
	// stale chat until the next resync.
	reported := make(map[string]struct{}, len(chat.Members))
	for _, memberID := range chat.Members {
		reported[memberID] = struct{}{}
	}

	for _, memberID := range existing.Members {
		if _, ok := reported[memberID]; !ok {
			s.sendEvent(memberID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: existing.ID}})
		}
	}

	return true
}

// federatedChannelUsername stores a channel replica under the federated
// handle name@owner so it cannot collide with local handles and can be
// resolved by the same public lookup.
func federatedChannelUsername(username, ownerServer, chatType string) string {
	if chatType != chatTypeChannel || username == "" || strings.Contains(username, "@") {
		return username
	}

	return username + "@" + ownerServer
}

// federatedChatName bounds a peer-chosen chat name the same way a local
// rename is bounded: the name is copied into every member's chat list.
func federatedChatName(name string) string {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) <= groupNameMaxLen {
		return name
	}

	return string([]rune(name)[:groupNameMaxLen])
}

// errorsIsMessageNotFound reports whether the error says that the message is
// gone, which is the expected state for a repeated deletion.
func errorsIsMessageNotFound(err error) bool {
	return errors.Is(err, ErrMessageNotFound)
}
