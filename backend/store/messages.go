package store

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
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
func (s *Store) EditMessage(
	ctx context.Context,
	chatID, threadID, messageID, userID, newText string,
	location *model.Location,
	clearLocation bool,
	encrypted *bool,
	encryptedPayload *string,
) (model.Message, error) {

	return s.EditMessageWithExtras(ctx, chatID, threadID, messageID, userID, newText,
		location, clearLocation, encrypted, encryptedPayload, MessageEditExtras{})
}

// EditMessageWithExtras applies the message edit and all optional side
// updates (reply markup, mentions, attachments) in one write transaction.
//
//nolint:funlen,gocyclo,cyclop,gocognit,gocritic // one validation/update transaction shared with the legacy wrapper
func (s *Store) EditMessageWithExtras(
	ctx context.Context,
	chatID, threadID, messageID, userID, newText string,
	location *model.Location,
	clearLocation bool,
	encrypted *bool,
	encryptedPayload *string,
	extras MessageEditExtras,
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

	var result model.Message
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var msg model.Message
		if err := tx.Where("chat_id = ? AND id = ?", chatID, messageID).First(&msg).Error; err != nil {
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
		if msg.ThreadID != threadID {
			return ErrMessageNotFound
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
				return err
			}
			updates["location"] = string(raw)
			msg.Location = location
		}
		update := tx.Model(&model.Message{}).Where("chat_id = ? AND id = ?", chatID, messageID).Updates(updates)
		if update.Error != nil {
			return update.Error
		}
		if update.RowsAffected == 0 {
			return ErrMessageNotFound
		}

		if extras.SetReplyMarkup {
			data, err := json.Marshal(extras.ReplyMarkup)
			if err != nil {
				return err
			}
			if err := tx.Model(&model.Message{}).Where("id = ?", messageID).
				Update("reply_markup", string(data)).Error; err != nil {
				return err
			}
			msg.ReplyMarkup = extras.ReplyMarkup
		}
		if extras.SetMentions {
			mentions := extras.Mentions
			if mentions == nil {
				mentions = []string{}
			}
			data, err := json.Marshal(mentions)
			if err != nil {
				return err
			}
			if err := tx.Model(&model.Message{}).Where("id = ?", messageID).
				Update("mentions", string(data)).Error; err != nil {
				return err
			}
			msg.Mentions = mentions
		}
		if extras.SetFiles {
			if err := tx.Where("message_id = ?", messageID).Delete(&model.MessageFile{}).Error; err != nil {
				return err
			}
			if len(extras.FileIDs) > 0 {
				rows := make([]model.MessageFile, 0, len(extras.FileIDs))
				for _, fid := range extras.FileIDs {
					rows = append(rows, model.MessageFile{MessageID: messageID, FileID: fid})
				}
				if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error; err != nil {
					return err
				}
			}
		}

		// The thread preview is a snapshot taken at creation: an edited parent
		// must not keep showing its old text in the thread list.
		if err := tx.Model(&model.Thread{}).
			Where("chat_id = ? AND parent_message_id = ?", chatID, messageID).
			Update("parent_message_text", newText).Error; err != nil {
			slog.Warn("failed to refresh the thread preview after an edit", "messageID", messageID, "err", err)
		}
		result = msg
		return nil
	})
	if err != nil {
		return model.Message{}, err
	}
	return result, nil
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
		// A nil slice serializes to SQL NULL through gorm's JSON serializer,
		// which the NOT NULL mentions column rejects. Store an empty list so
		// a message without mentions writes "[]" like the column default.
		Mentions: []string{},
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
	//
	// updated_at is the instant the row lands here, not the created_at of its
	// source. The catch-up applies a message with the timestamp it was sent
	// with, which can lie hours behind the cursor of a client that was online
	// all along: with updated_at = created_at the delta would never show it
	// that message.
	now := time.Now().UTC()
	if msg.CreatedAt.IsZero() {
		msg.CreatedAt = now
	}

	if msg.UpdatedAt.IsZero() {
		msg.UpdatedAt = now
	}
	if msg.Mentions == nil {
		msg.Mentions = []string{}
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

// EditRawMessage applies an edit whose edit instant is also the moment the
// row changes. See EditRawMessageAt for the two-instant case.
func (s *Store) EditRawMessage(
	ctx context.Context,
	chatID, messageID, text string,
	editedAt time.Time,
	location *model.Location,
	clearLocation bool,
	encrypted *bool,
	encryptedPayload *string,
) error {

	return s.EditRawMessageAt(ctx, chatID, messageID, text, editedAt, editedAt, location, clearLocation, encrypted, encryptedPayload)
}

// EditRawMessageAt applies an edit with its source instant kept apart from the
// moment this server applies it. The catch-up path needs both: edited_at is
// the owner's instant that orders edits, while updated_at must be the apply
// time, or a correction replayed hours later stays behind the cursor of every
// client that synced in between and is never downloaded (the same trap as a
// restored message, see AddRawMessageOnce).
func (s *Store) EditRawMessageAt(
	ctx context.Context,
	chatID, messageID, text string,
	editedAt, updatedAt time.Time,
	location *model.Location,
	clearLocation bool,
	encrypted *bool,
	encryptedPayload *string,
) error {

	// Timestamps cross the wire in the federation DTOs; an offset other than
	// UTC would sort by wall-clock digits against every UTC comparison.
	editedAt = editedAt.UTC()
	updatedAt = updatedAt.UTC()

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
		fieldUpdatedAt: updatedAt,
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

func (s *Store) SetMessageMentions(ctx context.Context, messageID string, mentions []string) error {
	if mentions == nil {
		mentions = []string{}
	}
	data, err := json.Marshal(mentions)
	if err != nil {
		return err
	}
	return s.db.WithContext(ctx).Model(&model.Message{}).
		Where("id = ?", messageID).
		Update("mentions", string(data)).Error
}

// SetMessageSecretExpiry marks a message whose text carries a one-time secret
// that must be redacted at expiresAt.
func (s *Store) SetMessageSecretExpiry(ctx context.Context, messageID string, expiresAt time.Time) error {
	return s.db.WithContext(ctx).Model(&model.Message{}).
		Where("id = ?", messageID).
		Update("secret_expires_at", expiresAt.UTC()).Error
}

// ClearMessageSecretExpiry removes the expiry marker after the message was
// redacted through the regular edit path.
func (s *Store) ClearMessageSecretExpiry(ctx context.Context, messageID string) error {
	return s.db.WithContext(ctx).Model(&model.Message{}).
		Where("id = ?", messageID).
		Update("secret_expires_at", nil).Error
}

// ExpireSecretMessages redacts every message whose secret expiry has passed.
// It works directly in the store so a disabled bot or a process restart cannot
// leave a plaintext token in the database. It returns the affected chat and
// message ids (and chat ids for broadcasting).
func (s *Store) ExpireSecretMessages(ctx context.Context, now time.Time, replacement string) ([]model.Message, error) {
	var rows []model.Message
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("secret_expires_at IS NOT NULL AND secret_expires_at <= ?", now.UTC()).
			Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		ids := make([]string, len(rows))
		for i := range rows {
			ids[i] = rows[i].ID
		}
		return tx.Model(&model.Message{}).Where("id IN ?", ids).Updates(map[string]any{
			"text":              replacement,
			"encrypted_payload": "",
			"updated_at":        now.UTC(),
			"secret_expires_at": nil,
		}).Error
	})
	if err != nil {
		return nil, err
	}
	return rows, nil
}
