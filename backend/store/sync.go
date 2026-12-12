package store

import (
	"context"
	"time"

	"fast_chat/model"
)

// DefaultSyncPageLimit bounds one sync-delta page per list. The client and
// the federation catch-up loop on NextSince until no list is full, so a
// large offline backlog streams in bounded pages instead of one unbounded
// response. Every delta application is idempotent (upsert by id), so the
// intentional page overlap at the cursor is harmless.
const DefaultSyncPageLimit = 500

// DeltaPage is one bounded page of a sync delta list with its keyset
// continuation cursor. Empty NextSince (via HasMore=false) ends paging.
type DeltaPage[T any] struct {
	Rows      []T
	NextSince time.Time
	NextID    string
	HasMore   bool
}

// The thread filters of the delta compare a function of thread_id on purpose.
// A plain "thread_id = ”" is an indexable term, and without planner
// statistics the planner serves it from idx_messages_thread_created: nearly
// every message is a chat message, so the delta read all of them before
// keeping one page (measured 175ms instead of 2ms on 300k messages). Wrapped
// in ifnull() the term is a plain filter, and the rows are reached through
// the chat and the cursor instead, statistics or not. NULL still counts as
// chat level, like threadIDIsEmpty.
const (
	deltaChatLevel   = "ifnull(thread_id, '') = ''"
	deltaThreadLevel = "ifnull(thread_id, '') <> ''"
)

// messagesChangedSince is the shared core of the chat and thread deltas.
// threadFilter selects the container (deltaChatLevel vs deltaThreadLevel).
//
// Rows are ordered by the cursor (updated_at, id) so LIMIT cuts at a
// resumable boundary: the caller resumes strictly past (nextSince,
// nextSinceID) and never sees a row twice nor skips one, even when many
// rows share a timestamp. hasMore reports a full page. Failures are
// returned: an empty page is indistinguishable from "end of history" to
// the caller, which could then wrongly discard its cache.
func (s *Store) messagesChangedSince(
	ctx context.Context,
	threadFilter string,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) (DeltaPage[model.Message], error) {

	if len(chatIDs) == 0 {
		return DeltaPage[model.Message]{}, nil
	}

	if limit <= 0 {
		limit = DefaultSyncPageLimit
	}

	// Stored timestamps are UTC text; a cursor carrying a non-zero offset
	// would be compared lexicographically by wall-clock digits. Normalize
	// to UTC so the comparison is over the instant.
	since = since.UTC()

	// The cursor is compared as one row value. Spelled out as
	// "updated_at > ? OR (updated_at = ? AND id > ?)" it is an OR to the
	// planner, which cannot turn it into a single range on
	// (chat_id, updated_at).
	//
	// The index is named on purpose. The planner may also serve the page
	// from idx_messages_chat_updated, and that shape gathers and sorts
	// every remaining row of these chats before LIMIT applies: measured
	// 340ms for one page and a quadratic full-history sync (50s for 281
	// pages), against about 1ms through idx_messages_updated (migration
	// 00010), with or without planner statistics.
	var msgs []model.Message
	query := "chat_id IN ? AND " + threadFilter + " AND (updated_at, id) > (?, ?)"
	if err := s.db.WithContext(ctx).
		Table("messages INDEXED BY idx_messages_updated").
		Where(query, chatIDs, since, sinceID).
		Order("updated_at ASC, id ASC").
		Limit(limit).
		Find(&msgs).Error; err != nil {
		return DeltaPage[model.Message]{}, err
	}

	if len(msgs) == 0 {
		return DeltaPage[model.Message]{}, nil
	}

	ids := make([]string, len(msgs))
	for i := range msgs {
		ids[i] = msgs[i].ID
	}

	// GetMessageFilesBatch fans out in bounded chunks. A failure fails the
	// page: delivering messages without their files would advance the
	// cursor past them and hide the attachments until the next edit.
	filesByMsg, err := s.GetMessageFilesBatch(ctx, ids)
	if err != nil {
		return DeltaPage[model.Message]{}, err
	}

	for i := range msgs {
		msgs[i].Files = filesByMsg[msgs[i].ID]
	}

	last := msgs[len(msgs)-1]
	return DeltaPage[model.Message]{
		Rows:      msgs,
		NextSince: last.UpdatedAt,
		NextID:    last.ID,
		HasMore:   len(msgs) == limit,
	}, nil
}

// MessagesChangedSince returns a page of top-level messages in the given
// chats whose `updated_at` is >= `since`, plus their attached files. This
// includes newly created messages and edits.
//
// Thread messages are deliberately excluded: the client stores them in a
// separate IDB object, and the delta applier writes everything it receives
// into the chat message store, so including them would duplicate a thread
// into the chat feed. They are delivered by ThreadMessagesChangedSince, which
// the client routes into the thread store.
func (s *Store) MessagesChangedSince(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) (DeltaPage[model.Message], error) {

	return s.messagesChangedSince(ctx, deltaChatLevel, chatIDs, since, sinceID, limit)
}

// ThreadMessagesChangedSince returns a page of the messages of the threads
// of the given chats whose `updated_at` is >= `since`.
//
// The thread messages are delivered separately from the chat messages: the
// client keeps them in their own store, and a single list would put every
// thread message back into the chat feed.
func (s *Store) ThreadMessagesChangedSince(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) (DeltaPage[model.Message], error) {

	return s.messagesChangedSince(ctx, deltaThreadLevel, chatIDs, since, sinceID, limit)
}

// DeletedMessagesSince returns a page of tombstones for messages removed
// after `since` in the given chats. The keyset cursor is
// (deleted_at, message_id).
func (s *Store) DeletedMessagesSince(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) (DeltaPage[model.DeletedMessage], error) {

	if len(chatIDs) == 0 {
		return DeltaPage[model.DeletedMessage]{}, nil
	}

	if limit <= 0 {
		limit = DefaultSyncPageLimit
	}

	since = since.UTC()

	var tombs []model.DeletedMessage
	if err := s.db.WithContext(ctx).Where("chat_id IN ? AND (deleted_at > ? OR (deleted_at = ? AND message_id > ?))", chatIDs, since, since, sinceID).
		Order("deleted_at ASC, message_id ASC").
		Limit(limit).
		Find(&tombs).Error; err != nil {
		return DeltaPage[model.DeletedMessage]{}, err
	}

	if len(tombs) == 0 {
		return DeltaPage[model.DeletedMessage]{}, nil
	}

	last := tombs[len(tombs)-1]
	return DeltaPage[model.DeletedMessage]{
		Rows:      tombs,
		NextSince: last.DeletedAt,
		NextID:    last.MessageID,
		HasMore:   len(tombs) == limit,
	}, nil
}

// DeletedChatsSince returns a page of tombstones for chats (visible to a
// given user) that were deleted after `since`. Used to tell an offline user
// that a group chat they were in was removed. The keyset cursor is
// (deleted_at, chat_id).
func (s *Store) DeletedChatsSince(
	ctx context.Context,
	userID string,
	since time.Time,
	sinceID string,
	limit int,
) (DeltaPage[model.DeletedChat], error) {

	if limit <= 0 {
		limit = DefaultSyncPageLimit
	}

	since = since.UTC()

	var tombs []model.DeletedChat
	if err := s.db.WithContext(ctx).Where("user_id = ? AND (deleted_at > ? OR (deleted_at = ? AND chat_id > ?))", userID, since, since, sinceID).
		Order("deleted_at ASC, chat_id ASC").
		Limit(limit).
		Find(&tombs).Error; err != nil {
		return DeltaPage[model.DeletedChat]{}, err
	}

	if len(tombs) == 0 {
		return DeltaPage[model.DeletedChat]{}, nil
	}

	last := tombs[len(tombs)-1]
	return DeltaPage[model.DeletedChat]{
		Rows:      tombs,
		NextSince: last.DeletedAt,
		NextID:    last.ChatID,
		HasMore:   len(tombs) == limit,
	}, nil
}

// EditedMessagesSince returns a page of messages that were edited after the
// cursor, in the chats of the given page. The keyset cursor is (edited_at, id).
//
// The federated edit recovery rides on this: a live edit relayed through the
// outbox is lost when the peer cannot take it, and the changed text has to
// arrive through the catch-up instead. Local client sync does not use the
// list: an edit bumps updated_at, so the message delta already carries it.
func (s *Store) EditedMessagesSince(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) (DeltaPage[model.Message], error) {

	if len(chatIDs) == 0 {
		return DeltaPage[model.Message]{}, nil
	}

	if limit <= 0 {
		limit = DefaultSyncPageLimit
	}

	since = since.UTC()

	// INDEXED BY: the index is partial (edited rows only), and the named
	// predicate keeps SQLite free to use it without proving the implication.
	var msgs []model.Message
	if err := s.db.WithContext(ctx).
		Table("messages INDEXED BY idx_messages_edited").
		Where("chat_id IN ? AND edited_at IS NOT NULL AND (edited_at, id) > (?, ?)", chatIDs, since, sinceID).
		Order("edited_at ASC, id ASC").
		Limit(limit).
		Find(&msgs).Error; err != nil {
		return DeltaPage[model.Message]{}, err
	}

	if len(msgs) == 0 {
		return DeltaPage[model.Message]{}, nil
	}

	ids := make([]string, len(msgs))
	for i := range msgs {
		ids[i] = msgs[i].ID
	}

	filesByMsg, err := s.GetMessageFilesBatch(ctx, ids)
	if err != nil {
		return DeltaPage[model.Message]{}, err
	}

	for i := range msgs {
		msgs[i].Files = filesByMsg[msgs[i].ID]
	}

	last := msgs[len(msgs)-1]
	return DeltaPage[model.Message]{
		Rows:      msgs,
		NextSince: *last.EditedAt,
		NextID:    last.ID,
		HasMore:   len(msgs) == limit,
	}, nil
}
