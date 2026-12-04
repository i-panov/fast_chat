package store

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

const (
	fieldText      = "text"
	fieldCreatedAt = "created_at"
	fieldEditedAt  = "edited_at"
	fieldUpdatedAt = "updated_at"
	fieldEndedAt   = "ended_at"
	fieldEndReason = "end_reason"
)

var (
	ErrMessageNotFound = errors.New("message not found")
	ErrNotYourMessage  = errors.New("not your message")
	// ErrSystemMessageReadOnly protects cards such as group calls: they are
	// derived from another row and must not be edited, deleted, reacted to or
	// used as a reply target.
	ErrSystemMessageReadOnly = errors.New("system messages cannot be changed")
	// ErrMessageIDConflict is returned when a client-supplied message id is
	// already taken by a message in a different chat or thread. The id is the
	// primary key, so it is unique table-wide, not per chat.
	ErrMessageIDConflict = errors.New("message id already used by another message")
)

// rejectSystemMessage is the store-level gate behind the UI rules for cards.
func rejectSystemMessage(msg *model.Message) error {
	if msg.Kind == model.MessageKindGroupCall {
		return ErrSystemMessageReadOnly
	}

	return nil
}

// GetMessageByID loads a message by its globally unique id. Federation
// deltas carry reaction rows without a chat id, so this is how the receiver
// resolves the chat they belong to.
func (s *Store) GetMessageByID(ctx context.Context, messageID string) (model.Message, error) {
	var msg model.Message
	if err := s.db.WithContext(ctx).First(&msg, "id = ?", messageID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.Message{}, ErrMessageNotFound
		}
		return model.Message{}, err
	}
	return msg, nil
}

func (s *Store) GetMessage(ctx context.Context, chatID, messageID string) (model.Message, error) {
	var msg model.Message

	if err := s.db.WithContext(ctx).Where("chat_id = ? AND id = ?", chatID, messageID).First(&msg).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.Message{}, ErrMessageNotFound
		}

		return model.Message{}, err
	}

	return msg, nil
}

func (s *Store) EditMessage(
	ctx context.Context,
	chatID, threadID, messageID, userID, newText string,
	location *model.Location,
	clearLocation bool,
	encrypted *bool,
	encryptedPayload *string,
) (model.Message, error) {

	if threadID != "" {
		var thread model.Thread

		if err := s.db.WithContext(ctx).First(&thread, "id = ?", threadID).Error; err != nil {
			return model.Message{}, ErrThreadNotFound
		}

		if thread.ChatID != chatID {
			return model.Message{}, ErrThreadNotFound
		}
	}

	var msg model.Message

	if err := s.db.WithContext(ctx).Where("chat_id = ? AND id = ?", chatID, messageID).First(&msg).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.Message{}, ErrMessageNotFound
		}

		return model.Message{}, err
	}

	if msg.FromID != userID {
		return model.Message{}, ErrNotYourMessage
	}
	if err := rejectSystemMessage(&msg); err != nil {
		return model.Message{}, err
	}

	// The message must live in the addressed container: without this a
	// thread id from the same chat addresses a chat-level message and vice
	// versa.
	if msg.ThreadID != threadID {
		return model.Message{}, ErrMessageNotFound
	}

	now := time.Now().UTC()
	msg.Text = newText
	msg.EditedAt = &now
	msg.UpdatedAt = now

	updates := map[string]any{
		fieldText:      newText,
		fieldEditedAt:  &now,
		fieldUpdatedAt: now,
	}

	// Patch semantics: only update encryption fields when the client
	// explicitly sent them. Otherwise a location-only edit would wipe
	// the ciphertext of an encrypted message.
	if encrypted != nil {
		msg.Encrypted = *encrypted
		updates["encrypted"] = *encrypted
	}
	if encryptedPayload != nil {
		msg.EncryptedPayload = *encryptedPayload
		updates["encrypted_payload"] = *encryptedPayload
	}

	switch {
	case clearLocation:
		updates["location"] = nil
		msg.Location = nil

	case location != nil:
		raw, err := json.Marshal(location)
		if err != nil {
			return model.Message{}, err
		}

		updates["location"] = string(raw)
		msg.Location = location
	}

	result := s.db.WithContext(ctx).Model(&model.Message{}).Where("chat_id = ? AND id = ?", chatID, messageID).Updates(updates)
	if result.Error != nil {
		return model.Message{}, result.Error
	}

	// A concurrent delete removes the row between the read above and this
	// write: Updates then reports success with zero affected rows. Verify
	// the row is still there instead of answering with a stale copy.
	if result.RowsAffected == 0 {
		return model.Message{}, ErrMessageNotFound
	}

	// The thread preview is a snapshot taken at creation: an edited parent
	// must not keep showing its old text in the thread list.
	if err := s.db.WithContext(ctx).Model(&model.Thread{}).
		Where("chat_id = ? AND parent_message_id = ?", chatID, messageID).
		Update("parent_message_text", newText).Error; err != nil {
		slog.Warn("failed to refresh the thread preview after an edit", "messageID", messageID, "err", err)
	}

	return msg, nil
}

// threadIDIsEmpty matches rows that are not thread messages.
//
// NULL counts as chat level on purpose: a row whose thread_id was never
// populated must still appear in the chat feed and in the sync delta, so
// comparing against the empty string alone is not safe here.
const threadIDIsEmpty = "(thread_id = '' OR thread_id IS NULL)"

// threadIDIsNotEmpty matches the messages that belong to a thread.
const threadIDIsNotEmpty = "(thread_id != '' AND thread_id IS NOT NULL)"

// messageScope is the predicate selecting the messages of one container: a
// chat's top-level messages, or the messages of a single thread.
type messageScope struct {
	where string
	args  []any
}

// chatScope selects the top-level messages of a chat.
//
// thread_id must be excluded explicitly: chat_id now always names the chat,
// so without this filter every thread message would also show up in the chat
// feed and in the chat message list.
func chatScope(chatID string) messageScope {
	return messageScope{where: "chat_id = ? AND " + threadIDIsEmpty, args: []any{chatID}}
}

// threadScope selects the messages of one thread.
func threadScope(threadID string) messageScope {
	return messageScope{where: "thread_id = ?", args: []any{threadID}}
}

// and returns a new scope narrowed by an extra condition. args is copied so a
// later append can never write into an array another query is still reading
// from, which a bare append(scope.args, ...) would allow whenever the backing
// array had spare capacity.
func (s messageScope) and(cond string, args ...any) messageScope {
	nested := make([]any, 0, len(s.args)+len(args))
	nested = append(nested, s.args...)
	nested = append(nested, args...)

	return messageScope{where: s.where + " AND " + cond, args: nested}
}

func (s *Store) SetMessageFiles(ctx context.Context, messageID string, fileIDs []string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Same existence gate as AddMessageFiles: link rows must not
		// dangle on a ghost id.
		var msg model.Message
		if err := tx.Select("id", "kind").Where("id = ?", messageID).First(&msg).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrMessageNotFound
			}

			return err
		}
		if err := rejectSystemMessage(&msg); err != nil {
			return err
		}

		if err := tx.Where("message_id = ?", messageID).Delete(&model.MessageFile{}).Error; err != nil {
			return err
		}

		if len(fileIDs) == 0 {
			return nil
		}

		rows := make([]model.MessageFile, 0, len(fileIDs))
		for _, fid := range fileIDs {
			rows = append(rows, model.MessageFile{MessageID: messageID, FileID: fid})
		}

		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error
	})
}

// AddMessage persists a message and reports whether this call created it.
//
// A retried send carries the same client-supplied id, so the insert can hit
// the primary key. That case returns the stored message with created=false:
// the caller must answer with the row that actually exists and must not fan
// out a second event, or the members would see text that was never stored.
// A collision with a message in a different container is refused instead —
// returning that row would hand one chat a message from another.
func (s *Store) AddMessage(
	ctx context.Context,
	chatID, threadID, fromID, fromNick, text, messageID, replyToID string,
	location *model.Location,
	encrypted bool,
	encryptedPayload string,
) (*model.Message, bool, error) {

	// The thread must exist and belong to this chat, so a thread id from
	// another chat cannot be used to write into it.
	scope := chatScope(chatID)

	if threadID != "" {
		var thread model.Thread

		if err := s.db.WithContext(ctx).First(&thread, "id = ?", threadID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, false, ErrThreadNotFound
			}

			return nil, false, err
		}

		if thread.ChatID != chatID {
			return nil, false, ErrThreadNotFound
		}

		scope = threadScope(threadID)
	} else {
		var chatCount int64
		if err := s.db.WithContext(ctx).Model(&model.Chat{}).Where("id = ?", chatID).Count(&chatCount).Error; err != nil {
			return nil, false, err
		}

		if chatCount == 0 {
			return nil, false, ErrChatNotFound
		}
	}

	var replyTo *model.ReplyToInfo

	if replyToID != "" {
		var replyMsg model.Message

		target := scope.and("id = ?", replyToID)

		if err := s.db.WithContext(ctx).Where(target.where, target.args...).First(&replyMsg).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, false, ErrMessageNotFound
			}

			return nil, false, err
		}
		if err := rejectSystemMessage(&replyMsg); err != nil {
			return nil, false, err
		}

		replyTo = &model.ReplyToInfo{
			MessageID: replyToID,
			Text:      replyMsg.Text,
			FromNick:  replyMsg.FromNick,
			Files:     s.GetMessageFilesForReply(ctx, replyMsg.ID),
			Location:  replyMsg.Location,
		}
	}

	id := messageID
	if id == "" {
		id = GenerateID()
	}

	now := time.Now().UTC()
	msg := model.Message{
		ID:               id,
		ChatID:           chatID,
		ThreadID:         threadID,
		FromID:           fromID,
		FromNick:         fromNick,
		Text:             text,
		Kind:             model.MessageKindText,
		Encrypted:        encrypted,
		EncryptedPayload: encryptedPayload,
		CreatedAt:        now,
		UpdatedAt:        now,
		ReplyTo:          replyTo,
		Location:         location,
	}

	// Idempotent insert: a retry from the offline outbox hits the primary key,
	// so the row that already exists is returned rather than the attempt. The
	// thread counter moves in the same transaction: a crash between the two
	// would leave a client-visible counter that never matches the messages.
	inserted := false

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&msg)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}

		inserted = true

		// Only count a message that was really added: a retry would
		// otherwise inflate the thread's counter on every replay.
		if threadID == "" {
			return nil
		}

		return tx.Model(&model.Thread{}).Where("id = ?", threadID).
			UpdateColumn("message_count", gorm.Expr("message_count + 1")).Error
	})
	if err != nil {
		return nil, false, err
	}

	if !inserted {
		return s.existingMessage(ctx, chatID, threadID, fromID, id)
	}

	return &msg, true, nil
}

// existingMessage resolves a message id that is already taken. The id is
// unique across the whole table, so it has to be checked against the container
// it was addressed to before it can be returned.
func (s *Store) existingMessage(
	ctx context.Context,
	chatID, threadID, fromID, messageID string,
) (*model.Message, bool, error) {

	var stored model.Message

	if err := s.db.WithContext(ctx).First(&stored, "id = ?", messageID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, false, ErrMessageNotFound
		}

		return nil, false, err
	}

	if stored.ChatID != chatID ||
		stored.ThreadID != threadID ||
		(fromID != "" && stored.FromID != fromID) {

		return nil, false, ErrMessageIDConflict
	}

	return &stored, false, nil
}

// AddRawMessage inserts a message the caller built itself. It is the write
// path used by the federation receiver, which assembles the row from the wire
// payload; the only fields it may not choose freely are the ones this store
// owns, so the chat and the thread are validated here rather than trusted.
// A non-empty ThreadID must exist and belong to ChatID.
func (s *Store) AddRawMessage(ctx context.Context, msg *model.Message) error {
	_, err := s.AddRawMessageOnce(ctx, msg)
	return err
}

// AddRawMessageOnce reports whether the row was actually inserted. The
// federation path uses it to avoid re-fanning out a replayed message.
func (s *Store) AddRawMessageOnce(
	ctx context.Context,
	msg *model.Message,
) (bool, error) {

	var count int64
	if err := s.db.WithContext(ctx).Model(&model.Chat{}).Where("id = ?", msg.ChatID).Count(&count).Error; err != nil {
		return false, err
	}

	if count == 0 {
		return false, ErrChatNotFound
	}

	if msg.ThreadID != "" {
		var thread model.Thread

		if err := s.db.WithContext(ctx).First(&thread, "id = ?", msg.ThreadID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return false, ErrThreadNotFound
			}

			return false, err
		}

		if thread.ChatID != msg.ChatID {
			return false, ErrThreadNotFound
		}
	}

	// Callers on the federation path build the message themselves, leaving the
	// timestamps to be auto-filled. Stamp them explicitly anyway: GORM's
	// auto-tracking is bypassed as soon as the field carries a `default:` tag
	// (see model.Message), which would store a frozen instant and hide the
	// message from the sync delta.
	now := time.Now().UTC()
	if msg.CreatedAt.IsZero() {
		msg.CreatedAt = now
	}

	if msg.UpdatedAt.IsZero() {
		msg.UpdatedAt = msg.CreatedAt
	}

	// Insert and the client-visible thread counter share one transaction: a
	// crash between them would leave a counter that never matches the rows.
	inserted := false

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(msg)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}

		inserted = true

		if msg.ThreadID == "" {
			return nil
		}

		return adjustThreadMessageCount(tx, msg.ThreadID, 1)
	})
	if err != nil {
		return false, err
	}

	if !inserted {
		// A replayed id is accepted only for the exact same row. An id already
		// used by another chat/thread/author must not be reported as delivered:
		// the sender would think its message arrived while it was dropped.
		var existing model.Message
		if err := s.db.WithContext(ctx).First(&existing, "id = ?", msg.ID).Error; err != nil {
			return false, err
		}
		if existing.ChatID != msg.ChatID ||
			existing.ThreadID != msg.ThreadID ||
			existing.FromID != msg.FromID {

			return false, ErrMessageIDConflict
		}
		return false, nil
	}

	return true, nil
}

func (s *Store) GetMessagesPaginated(ctx context.Context, chatID string, limit int, before string) ([]model.Message, string, bool) {
	return s.paginateMessages(ctx, chatScope(chatID), limit, before)
}

// GetMessagesPaginatedE reports database failures to the caller instead of
// collapsing them into an empty page.
func (s *Store) GetMessagesPaginatedE(ctx context.Context, chatID string, limit int, before string) ([]model.Message, string, bool, error) {
	return s.paginateMessagesE(ctx, chatScope(chatID), limit, before)
}

func (s *Store) DeleteMessage(ctx context.Context, chatID, messageID, userID string) error {
	var msg model.Message

	if err := s.db.WithContext(ctx).Where("chat_id = ? AND id = ?", chatID, messageID).First(&msg).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrMessageNotFound
		}

		return err
	}

	if msg.FromID != userID {
		return ErrNotYourMessage
	}
	if err := rejectSystemMessage(&msg); err != nil {
		return err
	}

	return s.deleteMessageTx(s.db.WithContext(ctx), chatID, messageID, nil)
}

// DeleteMessageAsAdmin removes a message regardless of its author. Moderation
// needs to take down content the admin did not write; the same transaction and
// tombstone as a normal delete are reused.
func (s *Store) DeleteMessageAsAdmin(ctx context.Context, chatID, messageID string, audit *model.AdminAuditLog) error {
	var msg model.Message

	if err := s.db.WithContext(ctx).Where("chat_id = ? AND id = ?", chatID, messageID).First(&msg).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrMessageNotFound
		}

		return err
	}
	if err := rejectSystemMessage(&msg); err != nil {
		return err
	}

	return s.deleteMessageTx(s.db.WithContext(ctx), chatID, messageID, audit)
}

// adjustThreadMessageCount keeps the denormalized counter in sync with the
// thread's actual messages. Counters are client-visible, so a stale value is
// a user-facing bug; a failed update is logged by the caller.
func adjustThreadMessageCount(tx *gorm.DB, threadID string, delta int) error {
	if threadID == "" {
		return nil
	}

	expr := "message_count + 1"
	if delta < 0 {
		expr = "CASE WHEN message_count > 0 THEN message_count - 1 ELSE 0 END"
	}

	return tx.Model(&model.Thread{}).
		Where("id = ?", threadID).
		UpdateColumn("message_count", gorm.Expr(expr)).Error
}

func (s *Store) deleteMessageTx(db *gorm.DB, chatID, messageID string, audit *model.AdminAuditLog) error {
	return db.Transaction(func(tx *gorm.DB) error {
		// Deleting a parent removes its thread together with every thread
		// message: a parent-less thread would still be listed and its
		// ParentMessageText would keep serving the deleted content.
		if err := s.deleteThreadOfParentTx(tx, chatID, messageID); err != nil {
			return err
		}

		if err := s.deleteMessageRowsTx(tx, chatID, messageID); err != nil {
			return err
		}

		return insertAuditTx(tx, audit)
	})
}

// deleteThreadOfParentTx deletes the thread rooted at messageID, if any, and
// all of its messages. Each removed message keeps its tombstone so offline
// clients drop it from the thread view.
func (s *Store) deleteThreadOfParentTx(tx *gorm.DB, chatID, messageID string) error {
	var thread model.Thread

	err := tx.Where("chat_id = ? AND parent_message_id = ?", chatID, messageID).First(&thread).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil
	}
	if err != nil {
		return err
	}

	var threadMessageIDs []string
	if err := tx.Model(&model.Message{}).
		Where("chat_id = ? AND thread_id = ?", chatID, thread.ID).
		Pluck("id", &threadMessageIDs).Error; err != nil {
		return err
	}

	for _, id := range threadMessageIDs {
		if err := s.deleteMessageRowsTx(tx, chatID, id); err != nil {
			return err
		}
	}

	return tx.Where("id = ?", thread.ID).Delete(&model.Thread{}).Error
}

// deleteMessageRowsTx removes one message row and everything attached to it,
// and records the tombstone the sync delta serves to offline clients.
func (s *Store) deleteMessageRowsTx(tx *gorm.DB, chatID, messageID string) error {
	var threadID string
	if err := tx.Model(&model.Message{}).
		Where("chat_id = ? AND id = ?", chatID, messageID).
		Pluck("thread_id", &threadID).Error; err != nil {
		return err
	}

	if err := tx.Where("message_id = ?", messageID).Delete(&model.MessageFile{}).Error; err != nil {
		return err
	}

	if tx.Migrator().HasTable(&model.MessageReadStatus{}) {
		if err := tx.Where("message_id = ?", messageID).Delete(&model.MessageReadStatus{}).Error; err != nil {
			return err
		}
	}

	if err := tx.Where("message_id = ?", messageID).Delete(&model.MessageReaction{}).Error; err != nil {
		return err
	}
	if tx.Migrator().HasTable(&model.ReactionDeletion{}) {
		if err := tx.Where("message_id = ?", messageID).Delete(&model.ReactionDeletion{}).Error; err != nil {
			return err
		}
	}

	if err := tx.Where("chat_id = ? AND message_id = ?", chatID, messageID).Delete(&model.ChatPin{}).Error; err != nil {
		return err
	}

	deleted := tx.Where("chat_id = ? AND id = ?", chatID, messageID).Delete(&model.Message{})
	if deleted.Error != nil {
		return deleted.Error
	}
	if deleted.RowsAffected > 0 {
		if err := adjustThreadMessageCount(tx, threadID, -1); err != nil {
			slog.Warn("failed to decrement thread message_count", "threadID", threadID, "err", err)
		}
	}

	// Tombstone: lets the /api/sync delta tell offline clients
	// that this message was removed. Upsert in case a previous
	// delete was retried and the tombstone already exists.
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&model.DeletedMessage{
		ChatID:    chatID,
		MessageID: messageID,
		DeletedAt: time.Now().UTC(),
	}).Error
}

func (s *Store) EditRawMessage(
	ctx context.Context,
	chatID, messageID, text string,
	editedAt time.Time,
	location *model.Location,
	clearLocation bool,
	encrypted *bool,
	encryptedPayload *string,
) error {

	var existing model.Message
	if err := s.db.WithContext(ctx).Select("id", "kind").
		Where("chat_id = ? AND id = ?", chatID, messageID).First(&existing).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrMessageNotFound
		}

		return err
	}
	if err := rejectSystemMessage(&existing); err != nil {
		return err
	}

	updates := map[string]any{
		fieldText:      text,
		fieldEditedAt:  &editedAt,
		fieldUpdatedAt: editedAt,
	}

	// Patch semantics: only update encryption fields when present.
	if encrypted != nil {
		updates["encrypted"] = *encrypted
	}
	if encryptedPayload != nil {
		updates["encrypted_payload"] = *encryptedPayload
	}

	if clearLocation {
		updates["location"] = nil
	} else if location != nil {
		raw, err := json.Marshal(location)
		if err != nil {
			return err
		}

		updates["location"] = string(raw)
	}

	result := s.db.WithContext(ctx).Model(&model.Message{}).Where("chat_id = ? AND id = ?", chatID, messageID).Updates(updates)

	if result.Error != nil {
		return result.Error
	}

	if result.RowsAffected == 0 {
		return ErrMessageNotFound
	}

	// Keep the thread preview of an edited parent in sync, exactly like the
	// local edit path does.
	if err := s.db.WithContext(ctx).Model(&model.Thread{}).
		Where("chat_id = ? AND parent_message_id = ?", chatID, messageID).
		Update("parent_message_text", text).Error; err != nil {
		slog.Warn("failed to refresh the thread preview after a raw edit", "messageID", messageID, "err", err)
	}

	return nil
}

func (s *Store) DeleteRawMessage(ctx context.Context, chatID, messageID string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var msg model.Message
		if err := tx.Select("id", "kind").Where("chat_id = ? AND id = ?", chatID, messageID).
			First(&msg).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrMessageNotFound
			}

			return err
		}
		if err := rejectSystemMessage(&msg); err != nil {
			return err
		}

		// Same cascade as a local delete: a peer's removal of a parent also
		// removes its thread instead of leaving the deleted text behind.
		if err := s.deleteThreadOfParentTx(tx, chatID, messageID); err != nil {
			return err
		}

		return s.deleteMessageRowsTx(tx, chatID, messageID)
	})
}

func (s *Store) paginateMessages(ctx context.Context, scope messageScope, limit int, before string) ([]model.Message, string, bool) {
	msgs, next, hasMore, err := s.paginateMessagesE(ctx, scope, limit, before)
	if err != nil {
		slog.Warn("paginateMessages failed", "err", err)
		return nil, "", false
	}

	return msgs, next, hasMore
}

// paginateMessagesE is the error-returning core of paginateMessages. The
// public wrappers keep the legacy (msgs, cursor, hasMore) shape for the
// service callers; new code should use this variant so a database failure is
// distinguishable from an empty history.
func (s *Store) paginateMessagesE(ctx context.Context, scope messageScope, limit int, before string) ([]model.Message, string, bool, error) {
	query := s.db.WithContext(ctx).Where(scope.where, scope.args...)

	if before != "" {
		cursorTime, cursorID, encoded := decodeMessageCursor(before)
		if !encoded {
			// Legacy cursor (bare message id): resolve its timestamp. A
			// deleted row would otherwise end the history silently; new
			// cursors carry the timestamp themselves.
			var beforeMsg struct {
				CreatedAt time.Time
			}

			// The cursor row must belong to the same container, otherwise a
			// client could page past the end of a chat using an id from
			// elsewhere.
			cursorScope := scope.and("id = ?", before)

			if err := s.db.WithContext(ctx).Model(&model.Message{}).
				Select(fieldCreatedAt).
				Where(cursorScope.where, cursorScope.args...).
				First(&beforeMsg).Error; err != nil {
				if errors.Is(err, gorm.ErrRecordNotFound) {
					return nil, "", false, nil
				}

				return nil, "", false, err
			}

			cursorTime = beforeMsg.CreatedAt
			cursorID = before
		}

		query = query.Where("(created_at < ? OR (created_at = ? AND id < ?))",
			cursorTime, cursorTime, cursorID)
	}

	// Fetch limit+1 in one query and use the extra row as a hasMore
	// signal — saves a separate COUNT round-trip per page.
	var msgs []model.Message

	if err := query.Order("created_at DESC, id DESC").Limit(limit + 1).Find(&msgs).Error; err != nil {
		return nil, "", false, err
	}

	hasMore := len(msgs) > limit
	if hasMore {
		msgs = msgs[:limit]
	}

	for i, j := 0, len(msgs)-1; i < j; i, j = i+1, j-1 {
		msgs[i], msgs[j] = msgs[j], msgs[i]
	}

	if len(msgs) == 0 {
		return nil, "", false, nil
	}

	nextCursor := ""

	if hasMore {
		nextCursor = encodeMessageCursor(&msgs[0])
	}

	return msgs, nextCursor, hasMore, nil
}

const messageCursorSeparator = "|"

// encodeMessageCursor keeps the timestamp in the cursor, so deleting the
// boundary message does not turn the next page into a silent end of history.
func encodeMessageCursor(msg *model.Message) string {
	return msg.CreatedAt.UTC().Format(time.RFC3339Nano) + messageCursorSeparator + msg.ID
}

func decodeMessageCursor(cursor string) (time.Time, string, bool) {
	rawTime, id, ok := strings.Cut(cursor, messageCursorSeparator)
	if !ok || rawTime == "" || id == "" {
		return time.Time{}, "", false
	}

	parsed, err := time.Parse(time.RFC3339Nano, rawTime)
	if err != nil {
		return time.Time{}, "", false
	}

	return parsed, id, true
}

// LastMessagesByChats returns the newest message of every chat in one query
// per chunk. Thread replies count: the unread counter includes them too, so
// the preview and the counter stay consistent. System cards are skipped; the
// kind column is NOT NULL, so the comparison cannot drop legacy rows through
// three-valued logic.
func (s *Store) LastMessagesByChats(ctx context.Context, chatIDs []string) (map[string]*model.Message, error) {
	out := make(map[string]*model.Message, len(chatIDs))
	if len(chatIDs) == 0 {
		return out, nil
	}

	const query = `
		SELECT id, chat_id, from_id, created_at, encrypted, text, location, kind FROM (
			SELECT id, chat_id, from_id, created_at, encrypted, text, location, kind,
				ROW_NUMBER() OVER (PARTITION BY chat_id ORDER BY created_at DESC, id DESC) AS rn
			FROM messages
			WHERE chat_id IN ? AND kind <> ?
		) WHERE rn = 1`

	for start := 0; start < len(chatIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(chatIDs))

		var messages []model.Message
		if err := s.db.WithContext(ctx).Raw(query, chatIDs[start:end], model.MessageKindGroupCall).Scan(&messages).Error; err != nil {
			return nil, err
		}

		for i := range messages {
			out[messages[i].ChatID] = &messages[i]
		}
	}

	return out, nil
}

// UnreadCountsByChats counts messages newer than the member's read mark and
// written by someone else. A nil last_read_at counts as zero: chats that
// predate the read mark must not show their whole history as unread. System
// cards do not count; kind is NOT NULL, so the filter cannot drop legacy rows.
func (s *Store) UnreadCountsByChats(ctx context.Context, userID string, chatIDs []string) (map[string]int, error) {
	out := make(map[string]int, len(chatIDs))
	for _, chatID := range chatIDs {
		out[chatID] = 0
	}
	if len(chatIDs) == 0 {
		return out, nil
	}

	type unreadRow struct {
		ChatID string
		Count  int
	}

	for start := 0; start < len(chatIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(chatIDs))

		var rows []unreadRow
		if err := s.db.WithContext(ctx).Model(&model.Message{}).
			Select("messages.chat_id AS chat_id, COUNT(*) AS count").
			Joins("JOIN chat_members ON chat_members.chat_id = messages.chat_id AND chat_members.user_id = ?", userID).
			Where("messages.chat_id IN ? AND messages.from_id <> ? AND messages.kind <> ? "+
				"AND chat_members.last_read_at IS NOT NULL "+
				"AND messages.created_at > chat_members.last_read_at", chatIDs[start:end], userID, model.MessageKindGroupCall).
			Group("messages.chat_id").
			Scan(&rows).Error; err != nil {
			return nil, err
		}

		for _, row := range rows {
			out[row.ChatID] = row.Count
		}
	}

	return out, nil
}
