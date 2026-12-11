package store

import (
	"context"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

const (
	statusRead      = "read"
	statusDelivered = "delivered"
	colMessageID    = "message_id"
	colUserID       = "user_id"
	colStatus       = "status"
	colReadAt       = "read_at"
)

// readStatusBulkChunk bounds one bulk upsert. A status row binds four
// columns, so this stays far below the driver's variable ceiling.
const readStatusBulkChunk = 2000

// MarkMessagesRead marks messages as read for a user. Uses upsert to
// handle the case where a status already exists (e.g. delivered -> read).
func (s *Store) MarkMessagesRead(ctx context.Context, messageIDs []string, userID string) error {
	return s.MarkMessagesReadAt(ctx, messageIDs, userID, time.Now().UTC())
}

// MarkMessagesReadAt is MarkMessagesRead with an explicit instant, so the
// read receipt broadcast to the authors carries the same timestamp the row
// holds.
func (s *Store) MarkMessagesReadAt(ctx context.Context, messageIDs []string, userID string, at time.Time) error {
	if len(messageIDs) == 0 {
		return nil
	}

	now := at.UTC()

	for start := 0; start < len(messageIDs); start += readStatusBulkChunk {
		end := min(start+readStatusBulkChunk, len(messageIDs))

		statuses := make([]model.MessageReadStatus, 0, end-start)
		for _, msgID := range messageIDs[start:end] {
			statuses = append(statuses, model.MessageReadStatus{
				MessageID: msgID,
				UserID:    userID,
				Status:    statusRead,
				ReadAt:    now,
			})
		}

		if err := s.db.WithContext(ctx).Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: colMessageID}, {Name: colUserID}},
			DoUpdates: clause.AssignmentColumns([]string{colStatus, colReadAt}),
		}).Create(&statuses).Error; err != nil {
			return err
		}
	}

	return nil
}

// SetChatLastRead moves the member's read mark forward. It never moves it
// backwards: an out-of-order mark-read request (a delayed one from another
// device) must not make already read messages unread again.
func (s *Store) SetChatLastRead(ctx context.Context, chatID, userID string, at time.Time) error {
	at = at.UTC()

	return s.db.WithContext(ctx).Model(&ChatMember{}).
		Where("chat_id = ? AND user_id = ? AND (last_read_at IS NULL OR last_read_at < ?)", chatID, userID, at).
		UpdateColumn("last_read_at", at).Error
}

// MarkMessagesDelivered marks messages as delivered for a user. Uses upsert
// but does not overwrite "read" status (read is higher priority than delivered).
func (s *Store) MarkMessagesDelivered(ctx context.Context, messageIDs []string, userID string) error {
	if len(messageIDs) == 0 {
		return nil
	}

	now := time.Now().UTC()

	for start := 0; start < len(messageIDs); start += readStatusBulkChunk {
		end := min(start+readStatusBulkChunk, len(messageIDs))

		statuses := make([]model.MessageReadStatus, 0, end-start)
		for _, msgID := range messageIDs[start:end] {
			statuses = append(statuses, model.MessageReadStatus{
				MessageID: msgID,
				UserID:    userID,
				Status:    statusDelivered,
				ReadAt:    now,
			})
		}

		if err := s.db.WithContext(ctx).Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: colMessageID}, {Name: colUserID}},
			DoUpdates: clause.Assignments(map[string]any{
				colStatus: gorm.Expr("CASE WHEN "+colStatus+" = ? THEN ? ELSE ? END", statusRead, statusRead, statusDelivered),
				colReadAt: gorm.Expr("CASE WHEN "+colStatus+" = ? THEN "+colReadAt+" ELSE ? END", statusRead, now),
			}),
		}).Create(&statuses).Error; err != nil {
			return err
		}
	}

	return nil
}

// ReadStatusChange is one read/delivery receipt changed since the cursor,
// with the chat it belongs to so the delta stays scoped to the requesting
// user's chats.
type ReadStatusChange struct {
	MessageID string
	ChatID    string
	UserID    string
	Status    string
	ReadAt    time.Time
}

// ReadStatusesChangedSince returns a page of read/delivery receipts of the
// given chats after the cursor. Both marks and re-marks (the upsert bumps
// read_at) move a row. The keyset cursor is
// (read_at, message_id|user_id), mirroring MessagesChangedSince, so the page
// joins the same nextSyncCursor merge.
func (s *Store) ReadStatusesChangedSince(
	ctx context.Context,
	chatIDs []string,
	since time.Time,
	sinceID string,
	limit int,
) (DeltaPage[ReadStatusChange], error) {

	if len(chatIDs) == 0 {
		return DeltaPage[ReadStatusChange]{}, nil
	}
	if limit <= 0 {
		limit = DefaultSyncPageLimit
	}
	since = since.UTC()
	parts := readStatusCursorParts(sinceID)

	var rows []ReadStatusChange
	if err := s.db.WithContext(ctx).Model(&model.MessageReadStatus{}).
		Select("messages.chat_id AS chat_id, message_read_statuses.message_id AS message_id, "+
			"message_read_statuses.user_id AS user_id, message_read_statuses.status AS status, "+
			"message_read_statuses.read_at AS read_at").
		Joins("JOIN messages ON messages.id = message_read_statuses.message_id").
		Where("messages.chat_id IN ?", chatIDs).
		Where("(message_read_statuses.read_at, message_read_statuses.message_id, message_read_statuses.user_id) > (?, ?, ?)",
			since, parts[0], parts[1]).
		Order("message_read_statuses.read_at ASC, message_read_statuses.message_id ASC, message_read_statuses.user_id ASC").
		Limit(limit).
		Scan(&rows).Error; err != nil {
		return DeltaPage[ReadStatusChange]{}, fmt.Errorf("read statuses since: %w", err)
	}
	if len(rows) == 0 {
		return DeltaPage[ReadStatusChange]{}, nil
	}

	last := rows[len(rows)-1]
	return DeltaPage[ReadStatusChange]{
		Rows:      rows,
		NextSince: last.ReadAt,
		NextID:    last.MessageID + "|" + last.UserID,
		HasMore:   len(rows) == limit,
	}, nil
}

// Cursors join generated IDs with "|": message and user IDs never contain
// a pipe, so SplitN is unambiguous.
func readStatusCursorParts(cursorID string) [2]string {
	parts := [2]string{"", ""}
	if cursorID == "" {
		return parts
	}
	split := strings.SplitN(cursorID, "|", 2)
	copy(parts[:], split)
	return parts
}

// GetMessageReadStatusesBatch returns read statuses for a user for the given messages.
// Returns map[messageID]status.
func (s *Store) GetMessageReadStatusesBatch(ctx context.Context, messageIDs []string, userID string) (map[string]string, error) {
	if len(messageIDs) == 0 {
		return map[string]string{}, nil
	}

	var statuses []model.MessageReadStatus
	for start := 0; start < len(messageIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(messageIDs))

		var chunk []model.MessageReadStatus
		if err := s.db.WithContext(ctx).
			Where(colMessageID+" IN ? AND "+colUserID+" = ?", messageIDs[start:end], userID).
			Find(&chunk).Error; err != nil {
			return nil, err
		}

		statuses = append(statuses, chunk...)
	}

	result := make(map[string]string, len(statuses))
	for _, st := range statuses {
		result[st.MessageID] = st.Status
	}

	return result, nil
}

// GetMessageReadStatusesForSender returns the list of user IDs who read
// each message. Used to show read receipts to the message sender.
// Returns map[messageID][]userID.
func (s *Store) GetMessageReadStatusesForSender(ctx context.Context, messageIDs []string, senderID string) (map[string][]string, error) {
	if len(messageIDs) == 0 {
		return map[string][]string{}, nil
	}

	// Find messages sent by the sender
	var sentMessages []*model.Message
	for start := 0; start < len(messageIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(messageIDs))

		var chunk []*model.Message
		if err := s.db.WithContext(ctx).
			Where("id IN ? AND from_id = ?", messageIDs[start:end], senderID).
			Find(&chunk).Error; err != nil {
			return nil, err
		}

		sentMessages = append(sentMessages, chunk...)
	}

	if len(sentMessages) == 0 {
		return map[string][]string{}, nil
	}

	sentIDs := make([]string, len(sentMessages))
	for i, m := range sentMessages {
		sentIDs[i] = m.ID
	}

	// Get read statuses for those messages (excluding the sender themselves)
	var readStatuses []model.MessageReadStatus
	for start := 0; start < len(sentIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(sentIDs))

		var chunk []model.MessageReadStatus
		if err := s.db.WithContext(ctx).
			Where(colMessageID+" IN ? AND "+colUserID+" != ? AND "+colStatus+" = ?", sentIDs[start:end], senderID, statusRead).
			Find(&chunk).Error; err != nil {
			return nil, err
		}

		readStatuses = append(readStatuses, chunk...)
	}

	result := make(map[string][]string, len(sentMessages))
	for _, st := range readStatuses {
		result[st.MessageID] = append(result[st.MessageID], st.UserID)
	}

	return result, nil
}

// GetMessageDeliveryStatuses returns delivery status for messages sent by a user.
// For each message, returns the highest status achieved:
// - "sent" if no delivery records exist
// - "delivered" if at least one recipient has delivered status
// - "read" if at least one recipient has read status
// Returns map[messageID]status.
func (s *Store) GetMessageDeliveryStatuses(ctx context.Context, messageIDs []string, senderID string) (map[string]string, error) {
	if len(messageIDs) == 0 {
		return map[string]string{}, nil
	}

	// Find messages sent by the sender
	var sentMessages []*model.Message
	for start := 0; start < len(messageIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(messageIDs))

		var chunk []*model.Message
		if err := s.db.WithContext(ctx).
			Where("id IN ? AND from_id = ?", messageIDs[start:end], senderID).
			Find(&chunk).Error; err != nil {
			return nil, err
		}

		sentMessages = append(sentMessages, chunk...)
	}

	if len(sentMessages) == 0 {
		return map[string]string{}, nil
	}

	sentIDs := make([]string, len(sentMessages))
	for i, m := range sentMessages {
		sentIDs[i] = m.ID
	}

	// Get all delivery statuses for those messages (excluding the sender)
	var readStatuses []model.MessageReadStatus
	for start := 0; start < len(sentIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(sentIDs))

		var chunk []model.MessageReadStatus
		if err := s.db.WithContext(ctx).
			Where(colMessageID+" IN ? AND "+colUserID+" != ?", sentIDs[start:end], senderID).
			Find(&chunk).Error; err != nil {
			return nil, err
		}

		readStatuses = append(readStatuses, chunk...)
	}

	// Calculate highest status per message
	result := make(map[string]string, len(sentMessages))

	// Initialize all as "sent"
	for _, id := range sentIDs {
		result[id] = "sent"
	}

	// Upgrade based on statuses
	for _, st := range readStatuses {
		current := result[st.MessageID]
		if st.Status == statusRead {
			result[st.MessageID] = statusRead
		} else if st.Status == statusDelivered && current != statusRead {
			result[st.MessageID] = statusDelivered
		}
	}

	return result, nil
}

// GetMessagesByIDs returns messages by their IDs filtered by chat ID.
// Used to verify message ownership before marking as read.
func (s *Store) GetMessagesByIDs(ctx context.Context, messageIDs []string, chatID string) ([]model.Message, error) {
	if len(messageIDs) == 0 {
		return []model.Message{}, nil
	}

	var messages []model.Message
	for start := 0; start < len(messageIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(messageIDs))

		var chunk []model.Message
		if err := s.db.WithContext(ctx).
			Where("id IN ? AND chat_id = ?", messageIDs[start:end], chatID).
			Find(&chunk).Error; err != nil {
			return nil, err
		}

		messages = append(messages, chunk...)
	}

	return messages, nil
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
