package store

import (
	"context"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

var (
	ErrThreadNotFound = errors.New("thread not found")
	ErrThreadExists   = errors.New("thread already exists for this message")
)

func (s *Store) CreateThread(ctx context.Context, chatID, parentMessageID, parentText, parentFrom string) (*model.Thread, error) {
	if parentMessageID == "" {
		return nil, ErrMessageNotFound
	}

	var chatCount int64
	if err := s.db.WithContext(ctx).Model(&model.Chat{}).Where("id = ?", chatID).Count(&chatCount).Error; err != nil {
		return nil, err
	}

	if chatCount == 0 {
		return nil, ErrChatNotFound
	}

	// The parent must be a message of the same chat: without this a thread
	// can point at a missing row or at a message from another chat.
	var parentCount int64
	if err := s.db.WithContext(ctx).Model(&model.Message{}).
		Where("id = ? AND chat_id = ?", parentMessageID, chatID).
		Count(&parentCount).Error; err != nil {
		return nil, err
	}

	if parentCount == 0 {
		return nil, ErrMessageNotFound
	}

	var existing int64
	if err := s.db.WithContext(ctx).Model(&model.Thread{}).
		Where("chat_id = ? AND parent_message_id = ?", chatID, parentMessageID).
		Count(&existing).Error; err != nil {
		return nil, err
	}

	if existing > 0 {
		return nil, ErrThreadExists
	}

	// The thread id is derived from the parent message: every server that
	// receives a thread message can recreate the missing thread row without a
	// separate mapping. Message ids are globally unique, so this is too.
	id := parentMessageID
	thread := &model.Thread{
		ID:                id,
		ChatID:            chatID,
		ParentMessageID:   parentMessageID,
		ParentMessageText: parentText,
		ParentMessageFrom: parentFrom,
		CreatedAt:         time.Now().UTC(),
	}

	// The unique index on (chat_id, parent_message_id) makes the check
	// above safe under concurrency: the loser of a race hits the
	// constraint instead of creating a second thread.
	if err := s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(thread).Error; err != nil {
		if strings.Contains(err.Error(), "UNIQUE constraint failed") {
			return nil, ErrThreadExists
		}

		return nil, err
	}

	// OnConflict DoNothing reports success with zero rows on a conflict
	// when the index exists; without the index the pre-check above is the
	// guard. Re-read to distinguish the two, and return the stored row: the
	// local copy may differ from what a concurrent creator wrote.
	var check model.Thread
	if err := s.db.WithContext(ctx).First(&check, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrThreadExists
		}

		return nil, err
	}

	return &check, nil
}

// UpsertRemoteThread creates a thread row reported by a peer. It never
// overwrites a local row; the boolean reports whether the row was created so
// the caller can fan out the "thread created" event exactly once.
func (s *Store) UpsertRemoteThread(ctx context.Context, thread *model.Thread) (bool, error) {
	if thread == nil || thread.ID == "" || thread.ChatID == "" {
		return false, ErrThreadNotFound
	}
	if thread.CreatedAt.IsZero() {
		thread.CreatedAt = time.Now().UTC()
	}
	result := s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(thread)
	if result.Error != nil {
		return false, result.Error
	}
	return result.RowsAffected > 0, nil
}

func (s *Store) GetThread(ctx context.Context, threadID string) (model.Thread, bool) {
	thread, err := s.GetThreadE(ctx, threadID)
	if err != nil {
		return model.Thread{}, false
	}

	return thread, true
}

// GetThreadE reports a storage failure instead of folding it into "no such
// thread": the transport answered 404 for a database outage otherwise.
func (s *Store) GetThreadE(ctx context.Context, threadID string) (model.Thread, error) {
	var thread model.Thread

	if err := s.db.WithContext(ctx).First(&thread, "id = ?", threadID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return model.Thread{}, ErrThreadNotFound
		}

		return model.Thread{}, err
	}

	return thread, nil
}

func (s *Store) GetThreadByParentMessage(ctx context.Context, chatID, parentMessageID string) (model.Thread, bool) {
	thread, err := s.GetThreadByParentMessageE(ctx, chatID, parentMessageID)
	return thread, err == nil
}

// GetThreadByParentMessageE distinguishes "no thread for this parent"
// (ErrThreadNotFound) from a storage failure.
func (s *Store) GetThreadByParentMessageE(ctx context.Context, chatID, parentMessageID string) (model.Thread, error) {
	var thread model.Thread

	err := s.db.WithContext(ctx).Where("chat_id = ? AND parent_message_id = ?", chatID, parentMessageID).First(&thread).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return model.Thread{}, ErrThreadNotFound
	}
	if err != nil {
		return model.Thread{}, err
	}

	return thread, nil
}

func (s *Store) GetThreadsForChat(ctx context.Context, chatID string) []model.Thread {
	var threads []model.Thread

	s.db.WithContext(ctx).Where("chat_id = ?", chatID).Order("created_at ASC").Find(&threads)

	return threads
}

func (s *Store) GetThreadMessagesPaginated(ctx context.Context, threadID string, limit int, before string) ([]model.Message, string, bool) {
	return s.paginateMessages(ctx, threadScope(threadID), limit, before)
}

// GetThreadMessagesPaginatedE reports database failures to the caller.
func (s *Store) GetThreadMessagesPaginatedE(ctx context.Context, threadID string, limit int, before string) ([]model.Message, string, bool, error) {
	return s.paginateMessagesE(ctx, threadScope(threadID), limit, before)
}

// threadIDIsEmpty matches rows that are not thread messages.
//
// NULL counts as chat level on purpose: a row whose thread_id was never
// populated must still appear in the chat feed and in the sync delta, so
// comparing against the empty string alone is not safe here.
const threadIDIsEmpty = "(thread_id = '' OR thread_id IS NULL)"

// threadScope selects the messages of one thread.
func threadScope(threadID string) messageScope {
	return messageScope{where: "thread_id = ?", args: []any{threadID}}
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
