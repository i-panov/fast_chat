package store

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"gorm.io/gorm"

	"fast_chat/model"
)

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
func (s *Store) GetMessagesPaginated(ctx context.Context, chatID string, limit int, before string) ([]model.Message, string, bool) {
	return s.paginateMessages(ctx, chatScope(chatID), limit, before)
}

// GetMessagesPaginatedE reports database failures to the caller instead of
// collapsing them into an empty page.
func (s *Store) GetMessagesPaginatedE(ctx context.Context, chatID string, limit int, before string) ([]model.Message, string, bool, error) {
	return s.paginateMessagesE(ctx, chatScope(chatID), limit, before)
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
//
// The newest message of a chat is one descent down idx_messages_chat_created,
// run per chat: the chats drive the lookup, so an id without a chat row
// yields nothing. A ROW_NUMBER() window over "chat_id IN (...)" read and
// sorted the whole history of the page to keep one row per chat, and every
// chat list is built through this query.
func (s *Store) LastMessagesByChats(ctx context.Context, chatIDs []string) (map[string]*model.Message, error) {
	out := make(map[string]*model.Message, len(chatIDs))
	if len(chatIDs) == 0 {
		return out, nil
	}

	const query = `
		SELECT m.id, m.chat_id, m.from_id, m.created_at, m.encrypted, m.text, m.location, m.kind
		FROM chats c
		JOIN messages m ON m.id = (
			SELECT id FROM messages
			WHERE messages.chat_id = c.id AND messages.kind <> ?
			ORDER BY messages.created_at DESC, messages.id DESC
			LIMIT 1
		)
		WHERE c.id IN ?`

	for start := 0; start < len(chatIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(chatIDs))

		var messages []model.Message
		if err := s.db.WithContext(ctx).Raw(query, model.MessageKindGroupCall, chatIDs[start:end]).Scan(&messages).Error; err != nil {
			return nil, err
		}

		for i := range messages {
			out[messages[i].ChatID] = &messages[i]
		}
	}

	return out, nil
}
