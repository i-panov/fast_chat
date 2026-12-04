package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

const (
	chatTypePrivate = "private"
	chatTypeGroup   = "group"
	chatTypeSelf    = "self"
)

var (
	ErrChatNotFound       = errors.New("chat not found")
	ErrGroupChatNoMembers = errors.New("group chat must have at least one member (the owner)")
	ErrAddMemberToPrivate = errors.New("cannot add members to non-group chat")
	ErrTooManyMembers     = errors.New("too many members")
	ErrRemoveFromPrivate  = errors.New("cannot remove members from non-group chat")
	ErrRemoveLastMember   = errors.New("cannot remove the last member")
	ErrNotGroupChat       = errors.New("not a group chat")
	ErrDeleteNonGroup     = errors.New("cannot delete non-group chat")
	ErrDeleteGroupForUser = errors.New("group chats are deleted for everyone")
	ErrDeleteSelfChat     = errors.New("the favorites chat cannot be deleted")
	ErrSelfPrivateChat    = errors.New("private chat with self must use EnsureSelfChat")
	ErrNotMember          = errors.New("user is not a member of the chat")
)

func (s *Store) CreateChat(ctx context.Context, member1, member2, remoteServer string) (*model.Chat, error) {
	// A self-pair would never match findPrivateChat (COUNT DISTINCT = 2 is
	// unreachable) and mint a duplicate private chat per call. Self chats
	// live under EnsureSelfChat with a deterministic id and "self" type.
	if member1 == member2 {
		return nil, ErrSelfPrivateChat
	}

	id := GenerateID()
	chat := &model.Chat{
		ID:           id,
		Type:         chatTypePrivate,
		RemoteServer: remoteServer,
		CreatedAt:    time.Now().UTC(),
	}

	// A self-pair carries one membership row: two identical rows would hit
	// the (chat_id, user_id) primary key.
	memberIDs := []string{member1}
	if member2 != "" && member2 != member1 {
		memberIDs = append(memberIDs, member2)
	}

	members := make([]ChatMember, 0, len(memberIDs))
	now := time.Now().UTC()
	for _, memberID := range memberIDs {
		readAt := now
		members = append(members, ChatMember{ChatID: id, UserID: memberID, LastReadAt: &readAt})
	}

	// Lookup and insert share one write transaction: _txlock=immediate
	// serializes them, so two simultaneous "open the dialog" calls cannot
	// both see "no chat" and mint a duplicate pair whose messages split.
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		existing, ok, findErr := s.findPrivateChat(ctx, tx, member1, member2, remoteServer)
		if findErr != nil {
			return findErr
		}
		if ok {
			chat = existing

			return nil
		}

		if createErr := tx.Create(chat).Error; createErr != nil {
			return createErr
		}

		return tx.Create(&members).Error
	})
	if err != nil {
		return nil, err
	}

	if chat.Members == nil {
		chat.Members = memberIDs
	}

	return chat, nil
}

// findPrivateChat returns the existing private chat of the two members.
// ok=false means no such chat (or a lookup miss); err reports a database
// failure, which the caller must not mistake for "no chat".
func (s *Store) findPrivateChat(ctx context.Context, db *gorm.DB, member1, member2, remoteServer string) (*model.Chat, bool, error) {
	var chatIDs []string

	if err := db.WithContext(ctx).Model(&ChatMember{}).
		Select("chat_id").
		Where("user_id IN ?", []string{member1, member2}).
		Group("chat_id").
		Having("COUNT(DISTINCT user_id) = 2").
		Pluck("chat_id", &chatIDs).Error; err != nil {
		return nil, false, err
	}

	if len(chatIDs) == 0 {
		return nil, false, nil
	}

	var foundID string
	chatIDQuery := db.WithContext(ctx).Model(&model.Chat{}).
		Select("id").
		Where("id IN ? AND type = ?", chatIDs, chatTypePrivate)

	if scanErr := chatIDQuery.Limit(1).Row().Scan(&foundID); scanErr != nil {
		// Only a miss means "no private chat": a transient failure must
		// surface, or the caller mints a duplicate chat on top of it.
		if errors.Is(scanErr, sql.ErrNoRows) {
			return nil, false, nil
		}
		return nil, false, scanErr
	}

	var chat model.Chat
	if firstErr := db.WithContext(ctx).First(&chat, "id = ?", foundID).Error; firstErr != nil {
		if errors.Is(firstErr, gorm.ErrRecordNotFound) {
			return nil, false, nil
		}
		return nil, false, firstErr
	}

	chat.Members = []string{member1, member2}

	if remoteServer != "" && chat.RemoteServer == "" {
		if err := db.WithContext(ctx).Model(&model.Chat{}).Where("id = ?", chat.ID).Update("remote_server", remoteServer).Error; err != nil {
			return nil, false, err
		}

		chat.RemoteServer = remoteServer
	}

	return &chat, true, nil
}

func (s *Store) CreateGroupChat(ctx context.Context, name, ownerID string, memberIDs []string, remoteServer string) (*model.Chat, error) {
	seen := make(map[string]struct{}, len(memberIDs)+1)
	dedup := make([]string, 0, len(memberIDs)+1)
	add := func(id string) {
		if id == "" {
			return
		}

		if _, ok := seen[id]; ok {
			return
		}

		seen[id] = struct{}{}
		dedup = append(dedup, id)
	}

	add(ownerID)

	for _, m := range memberIDs {
		add(m)
	}

	if len(dedup) < 1 {
		return nil, ErrGroupChatNoMembers
	}

	id := GenerateID()
	chat := &model.Chat{
		ID:           id,
		Type:         chatTypeGroup,
		Name:         name,
		OwnerID:      ownerID,
		RemoteServer: remoteServer,
		CreatedAt:    time.Now().UTC(),
	}

	members := make([]ChatMember, 0, len(dedup))
	now := time.Now().UTC()
	for _, m := range dedup {
		readAt := now
		members = append(members, ChatMember{ChatID: id, UserID: m, LastReadAt: &readAt})
	}

	if err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(chat).Error; err != nil {
			return err
		}

		return tx.Create(&members).Error
	}); err != nil {
		return nil, err
	}

	chat.Members = dedup

	return chat, nil
}

func selfChatID(userID string) string {
	h := sha256.Sum256([]byte("self-chat:" + userID))
	return hex.EncodeToString(h[:16])
}

func (s *Store) EnsureSelfChat(ctx context.Context, userID string) (*model.Chat, error) {
	chatID := selfChatID(userID)

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&model.Chat{ID: chatID, Type: chatTypeSelf, CreatedAt: time.Now().UTC()}).Error; err != nil {
			return err
		}

		readAt := time.Now().UTC()
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&ChatMember{ChatID: chatID, UserID: userID, LastReadAt: &readAt}).Error; err != nil {
			return err
		}

		// Favorites have a deterministic id: after an admin delete the chat
		// is recreated under the same id, and the stale tombstone would hide
		// it forever.
		return tx.Where("chat_id = ? AND user_id = ?", chatID, userID).
			Delete(&model.DeletedChat{}).Error
	})

	if err != nil {
		return nil, err
	}

	var chat model.Chat
	if err := s.db.WithContext(ctx).First(&chat, "id = ?", chatID).Error; err != nil {
		return nil, err
	}

	var members []string
	if err := s.db.WithContext(ctx).Model(&ChatMember{}).Where("chat_id = ?", chatID).Pluck("user_id", &members).Error; err != nil {
		return nil, err
	}
	chat.Members = members

	return &chat, nil
}

func (s *Store) AddChatMember(ctx context.Context, chatID, userID string, maxMembers int) error {
	chat, ok := s.GetChat(ctx, chatID)
	if !ok {
		return ErrChatNotFound
	}

	if chat.Type != chatTypeGroup {
		return ErrAddMemberToPrivate
	}

	if slices.Contains(chat.Members, userID) {
		return nil
	}

	// The count check and insert run in a single write transaction so
	// concurrent AddChatMember calls cannot exceed maxMembers. SQLite
	// serializes write transactions, making this atomic. The insert is an
	// upsert so two concurrent adds of the same user do not race into a
	// UNIQUE failure after both passing the fast-path Contains above.
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&ChatMember{}).Where("chat_id = ?", chatID).Count(&count).Error; err != nil {
			return err
		}

		if maxMembers > 0 && count >= int64(maxMembers) {
			return ErrTooManyMembers
		}

		readAt := time.Now().UTC()
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&ChatMember{ChatID: chatID, UserID: userID, LastReadAt: &readAt}).Error; err != nil {
			return err
		}

		// A member who left or was removed earlier has a tombstone. Joining
		// again must unhide the chat, otherwise GetUserChats keeps it out of
		// the list and stops syncing its messages.
		return tx.Where("chat_id = ? AND user_id = ?", chatID, userID).
			Delete(&model.DeletedChat{}).Error
	})
}

// RemoveChatMember drops the membership and leaves a tombstone for the
// removed user.
//
// The tombstone is what tells a client that was offline during the removal
// that the chat is gone: without it the chat would stay in the local list
// forever, because the sync delta only carries the chats a user belongs to.
func (s *Store) RemoveChatMember(ctx context.Context, chatID, userID string) error {
	chat, ok := s.GetChat(ctx, chatID)
	if !ok {
		return ErrChatNotFound
	}

	if chat.Type != chatTypeGroup {
		return ErrRemoveFromPrivate
	}

	// The last-member guard lives inside the write transaction: checking the
	// snapshot above lets two concurrent removes from a two-member group
	// both see len==2 and empty the chat.
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var count int64
		if err := tx.Model(&ChatMember{}).Where("chat_id = ?", chatID).Count(&count).Error; err != nil {
			return err
		}

		if count == 0 {
			return ErrChatNotFound
		}

		if count <= 1 {
			return ErrRemoveLastMember
		}

		result := tx.Where("chat_id = ? AND user_id = ?", chatID, userID).Delete(&ChatMember{})
		if result.Error != nil {
			return result.Error
		}

		if result.RowsAffected == 0 {
			// Silently succeeding here made the service broadcast
			// "member removed" and a federation DELETE for someone who was
			// never in the group.
			return ErrNotMember
		}

		// A pin is per user: the removed member must not carry a row that
		// counts against the pin limit or resumes when they rejoin.
		if tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("chat_id = ? AND user_id = ?", chatID, userID).
				Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}

		return writeChatDeleteTombs(tx, chatID, []string{userID}, time.Now().UTC())
	})
}

// ReplaceChatMembers sets the membership of a chat to exactly the given
// list. It is used by the federation catch-up, where the peer is
// authoritative for the chat: a member that joined or left has to be applied
// even when the change happened while this server was offline.
//
// Every member that is dropped leaves a tombstone, the same way a local
// removal does: without it the chat of a removed member would stay in the
// local list forever, because the sync delta only carries the chats a user
// belongs to.
func (s *Store) ReplaceChatMembers(ctx context.Context, chatID string, members []string) error {
	wanted := make(map[string]struct{}, len(members))
	for _, memberID := range members {
		if memberID == "" {
			continue
		}

		wanted[memberID] = struct{}{}
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var chat model.Chat
		if err := tx.First(&chat, "id = ?", chatID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrChatNotFound
			}

			return err
		}

		var current []ChatMember
		if err := tx.Where("chat_id = ?", chatID).Find(&current).Error; err != nil {
			return err
		}

		removed := make([]string, 0, len(current))

		for _, member := range current {
			if _, ok := wanted[member.UserID]; ok {
				delete(wanted, member.UserID)
				continue
			}

			if err := tx.Where("chat_id = ? AND user_id = ?", chatID, member.UserID).
				Delete(&ChatMember{}).Error; err != nil {
				return err
			}

			removed = append(removed, member.UserID)
		}

		if len(wanted) > 0 {
			rows := make([]ChatMember, 0, len(wanted))
			added := make([]string, 0, len(wanted))
			readAt := time.Now().UTC()
			for memberID := range wanted {
				rows = append(rows, ChatMember{ChatID: chatID, UserID: memberID, LastReadAt: &readAt})
				added = append(added, memberID)
			}

			if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rows).Error; err != nil {
				return err
			}

			// Catch-up can add a member who was removed while this server was
			// offline; the old tombstone must not hide the chat afterwards.
			if err := tx.Where("chat_id = ? AND user_id IN ?", chatID, added).
				Delete(&model.DeletedChat{}).Error; err != nil {
				return err
			}
		}

		// Catch-up can drop a member: their pin must not outlive the
		// membership the peer reports.
		if len(removed) > 0 && tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("chat_id = ? AND user_id IN ?", chatID, removed).
				Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}

		return writeChatDeleteTombs(tx, chatID, removed, time.Now().UTC())
	})
}

func (s *Store) findGroupChat(ctx context.Context, chatID string) (*model.Chat, error) {
	chat, ok := s.GetChat(ctx, chatID)
	if !ok {
		return nil, ErrChatNotFound
	}

	if chat.Type != chatTypeGroup {
		return nil, ErrNotGroupChat
	}

	return chat, nil
}

func (s *Store) UpdateChatName(ctx context.Context, chatID, name string) (*model.Chat, error) {
	chat, err := s.findGroupChat(ctx, chatID)
	if err != nil {
		return nil, fmt.Errorf("cannot rename: %w", err)
	}

	if err := s.db.WithContext(ctx).Model(&model.Chat{}).Where("id = ?", chatID).Update("name", name).Error; err != nil {
		return nil, err
	}

	chat.Name = name

	return chat, nil
}

func (s *Store) UpdateChatAvatar(ctx context.Context, chatID, fileID string) (*model.Chat, error) {
	chat, err := s.findGroupChat(ctx, chatID)
	if err != nil {
		return nil, fmt.Errorf("cannot set avatar: %w", err)
	}

	if err := s.db.WithContext(ctx).Model(&model.Chat{}).Where("id = ?", chatID).Update("avatar_file_id", fileID).Error; err != nil {
		return nil, err
	}

	chat.AvatarFileID = fileID

	return chat, nil
}

func (s *Store) GetChatsByIDs(ctx context.Context, ids []string) ([]model.Chat, error) {
	var chats []model.Chat
	if err := s.db.WithContext(ctx).Where("id IN ?", ids).Find(&chats).Error; err != nil {
		return nil, err
	}

	var members []ChatMember
	if err := s.db.WithContext(ctx).Where("chat_id IN ?", ids).Find(&members).Error; err != nil {
		return nil, err
	}

	memberMap := make(map[string][]string, len(chats))
	for _, m := range members {
		memberMap[m.ChatID] = append(memberMap[m.ChatID], m.UserID)
	}

	for i := range chats {
		chats[i].Members = memberMap[chats[i].ID]
	}

	return chats, nil
}

func (s *Store) GetChatsByAvatarFileID(ctx context.Context, fileID string) ([]string, error) {
	var chatIDs []string

	err := s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("avatar_file_id = ?", fileID).
		Pluck("id", &chatIDs).
		Error

	if chatIDs == nil {
		return []string{}, nil
	}

	return chatIDs, err
}

func (s *Store) DeleteChat(ctx context.Context, chatID string) error {
	chat, ok := s.GetChat(ctx, chatID)
	if !ok {
		return ErrChatNotFound
	}

	if chat.Type != chatTypeGroup {
		return ErrDeleteNonGroup
	}

	return s.deleteChatTx(ctx, chat, nil)
}

// HideChatForUser removes a private chat from one member's list. The chat
// itself stays for the other side; the tombstone is the same record the sync
// delta uses to tell clients that the chat is gone. Groups are deleted for
// everyone and favorites are not deletable.
func (s *Store) HideChatForUser(ctx context.Context, chatID, userID string) error {
	chat, ok := s.GetChat(ctx, chatID)
	if !ok {
		return ErrChatNotFound
	}

	if chat.Type == chatTypeGroup {
		return ErrDeleteGroupForUser
	}

	if chat.Type == chatTypeSelf {
		return ErrDeleteSelfChat
	}

	if !slices.Contains(chat.Members, userID) {
		return ErrChatNotFound
	}

	tomb := model.DeletedChat{
		ChatID:    chatID,
		UserID:    userID,
		DeletedAt: time.Now().UTC(),
	}

	// The tombstone and the pin removal share one transaction: a failure of
	// the second statement would otherwise leave the chat hidden while its
	// pin keeps occupying one of the five slots.
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{UpdateAll: true}).
			Create(&tomb).Error; err != nil {
			return err
		}

		if tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("user_id = ? AND chat_id = ?", userID, chatID).
				Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}

		return nil
	})
}

// ClearChatDeletesForChat clears tombstones only for users who are members
// now. The caller's chat snapshot may predate a concurrent removal; using it
// would erase the tombstone of a user who was just removed and make the chat
// reappear for them forever.
func (s *Store) ClearChatDeletesForChat(ctx context.Context, chatID string) error {
	return s.db.WithContext(ctx).
		Where("chat_id = ? AND user_id IN (SELECT user_id FROM chat_members WHERE chat_id = ?)", chatID, chatID).
		Delete(&model.DeletedChat{}).Error
}

// ClearChatDeletes removes the tombstones after a chat is reopened: a member
// who deleted the chat gets it back when the other side starts it again.
func (s *Store) ClearChatDeletes(ctx context.Context, chatID string, userIDs ...string) error {
	if len(userIDs) == 0 {
		return nil
	}

	return s.db.WithContext(ctx).
		Where("chat_id = ? AND user_id IN ?", chatID, userIDs).
		Delete(&model.DeletedChat{}).Error
}

// DeleteChatAsAdmin removes a chat of any type. Moderation must be able to
// take down a private or self chat too; the store-level DeleteChat stays
// group-only for the owner-facing endpoint.
func (s *Store) DeleteChatAsAdmin(ctx context.Context, chatID string, audit *model.AdminAuditLog) error {
	chat, ok := s.GetChat(ctx, chatID)
	if !ok {
		return ErrChatNotFound
	}

	return s.deleteChatTx(ctx, chat, audit)
}

// endChatGroupCallsTx closes the active call of a deleted chat and drops its
// envelopes. Ended call rows stay so a card in the history still renders; the
// reconcile job also ends calls, but this closes the window until its tick.
func endChatGroupCallsTx(tx *gorm.DB, chatID string, now time.Time) error {
	if !tx.Migrator().HasTable(&model.GroupCall{}) {
		return nil
	}

	if err := tx.Model(&model.GroupCall{}).
		Where("chat_id = ? AND status = ?", chatID, model.GroupCallStatusActive).
		Updates(map[string]any{
			colStatus:      model.GroupCallStatusEnded,
			fieldEndedAt:   now,
			fieldEndReason: "chat_deleted",
		}).Error; err != nil {
		return err
	}

	if !tx.Migrator().HasTable(&model.GroupCallKey{}) {
		return nil
	}

	return tx.Where("call_id IN (SELECT id FROM group_calls WHERE chat_id = ?)", chatID).
		Delete(&model.GroupCallKey{}).Error
}

func (s *Store) deleteChatTx(ctx context.Context, chat *model.Chat, audit *model.AdminAuditLog) error {
	chatID := chat.ID

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		now := time.Now().UTC()

		// Re-read the members inside the transaction: the caller's snapshot
		// may predate a join, and a member who is not tombstoned would keep
		// the chat forever while the rows behind it are gone.
		var members []string
		if err := tx.Model(&ChatMember{}).Where("chat_id = ?", chatID).Pluck("user_id", &members).Error; err != nil {
			return err
		}
		if len(members) == 0 {
			members = chat.Members
		}

		if err := writeChatDeleteTombs(tx, chatID, members, now); err != nil {
			return err
		}

		if err := writeMessageDeleteTombs(tx, chatID, now); err != nil {
			return err
		}

		// Pins have no cascade of their own: an orphan row would make the
		// recreated chat (the favorites one has a deterministic id) serve
		// pinnedMessageIds pointing at messages that no longer exist.
		if err := tx.Where("chat_id = ?", chatID).Delete(&model.ChatPin{}).Error; err != nil {
			return err
		}

		// Chat pins are per user and have no cascade either.
		if tx.Migrator().HasTable(&model.PinnedChat{}) {
			if err := tx.Where("chat_id = ?", chatID).Delete(&model.PinnedChat{}).Error; err != nil {
				return err
			}
		}

		// Reactions have no chat id of their own: resolve them through the
		// messages before the message rows disappear.
		if err := tx.Where("message_id IN (SELECT id FROM messages WHERE chat_id = ?)", chatID).
			Delete(&model.MessageReaction{}).Error; err != nil {
			return err
		}
		if tx.Migrator().HasTable(&model.ReactionDeletion{}) {
			if err := tx.Where("message_id IN (SELECT id FROM messages WHERE chat_id = ?)", chatID).
				Delete(&model.ReactionDeletion{}).Error; err != nil {
				return err
			}
		}

		if err := tx.Where("chat_id = ?", chatID).Delete(&model.Thread{}).Error; err != nil {
			return err
		}

		if err := endChatGroupCallsTx(tx, chatID, now); err != nil {
			return err
		}

		if err := tx.Where("chat_id = ?", chatID).Delete(&ChatMember{}).Error; err != nil {
			return err
		}

		// A deleted bot chat must not leave bot_chats pointing at a missing
		// row: OpenBotChat would create a new chat but bot_chats would keep
		// the old id, and the bot could never answer again.
		if tx.Migrator().HasTable(&model.BotChat{}) {
			if err := tx.Where("chat_id = ?", chatID).Delete(&model.BotChat{}).Error; err != nil {
				return err
			}
		}

		if tx.Migrator().HasTable(&model.BotCallbackQuery{}) {
			if err := tx.Where("chat_id = ?", chatID).Delete(&model.BotCallbackQuery{}).Error; err != nil {
				return err
			}
		}

		if err := tx.Where("id = ?", chatID).Delete(&model.Chat{}).Error; err != nil {
			return err
		}

		return insertAuditTx(tx, audit)
	})
}

// writeChatDeleteTombs records that the given members no longer have the
// chat. A member can leave and come back, so an existing tombstone is
// refreshed instead of being kept: the timestamp has to describe the latest
// removal, otherwise a client whose cursor is past the first removal would
// never learn about the second one.
func writeChatDeleteTombs(tx *gorm.DB, chatID string, members []string, at time.Time) error {
	if len(members) == 0 {
		return nil
	}

	tombs := make([]model.DeletedChat, 0, len(members))
	for _, memberID := range members {
		tombs = append(tombs, model.DeletedChat{
			ChatID:    chatID,
			UserID:    memberID,
			DeletedAt: at,
		})
	}

	return tx.Clauses(clause.OnConflict{UpdateAll: true}).Create(&tombs).Error
}

// The driver rejects a statement binding more than sqliteMaxVariables
// parameters. A tombstone binds three columns and an IN list binds one per id,
// so a chat with more than about 10900 messages could not be deleted at all: the
// error came from inside the transaction, which rolled back everything and
// returned the same error on every retry.
//
// Measured on this driver: a 3-column bulk insert fails at 33000 parameters and
// an IN list at 33000 ids.
const sqliteMaxVariables = 32766

const (
	// deleteBatchRows bounds a batched tombstone insert. A tombstone binds three
	// columns, so the divisor leaves roughly 6000 parameters against a ceiling
	// of 32766, and deriving it keeps the two from drifting apart.
	deleteBatchRows = sqliteMaxVariables / 16

	// deleteBatchIDs bounds a batched IN list, which binds one parameter per id.
	deleteBatchIDs = sqliteMaxVariables / 16
)

func writeMessageDeleteTombs(tx *gorm.DB, chatID string, at time.Time) error {
	var msgIDs []string
	if err := tx.Model(&model.Message{}).Where("chat_id = ?", chatID).Pluck("id", &msgIDs).Error; err != nil {
		return err
	}

	if len(msgIDs) == 0 {
		return nil
	}

	for start := 0; start < len(msgIDs); start += deleteBatchRows {
		end := min(start+deleteBatchRows, len(msgIDs))

		tombs := make([]model.DeletedMessage, 0, end-start)
		for _, mid := range msgIDs[start:end] {
			tombs = append(tombs, model.DeletedMessage{
				ChatID:    chatID,
				MessageID: mid,
				DeletedAt: at,
			})
		}

		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&tombs).Error; err != nil {
			return err
		}
	}

	for start := 0; start < len(msgIDs); start += deleteBatchIDs {
		end := min(start+deleteBatchIDs, len(msgIDs))

		if err := tx.Where("message_id IN ?", msgIDs[start:end]).Delete(&model.MessageFile{}).Error; err != nil {
			return err
		}

		// Read receipts of deleted messages must go with them: otherwise
		// they linger forever and are still served for removed messages.
		// The table may not exist in older test schemas, so probe first.
		if tx.Migrator().HasTable(&model.MessageReadStatus{}) {
			if err := tx.Where("message_id IN ?", msgIDs[start:end]).Delete(&model.MessageReadStatus{}).Error; err != nil {
				return err
			}
		}
	}

	return tx.Where("chat_id = ?", chatID).Delete(&model.Message{}).Error
}

func (s *Store) GetUserChats(ctx context.Context, userID string) []*model.Chat {
	chats, err := s.GetUserChatsE(ctx, userID)
	if err != nil {
		slog.Warn("GetUserChats failed", "userID", userID, "err", err)
		return nil
	}

	return chats
}

// GetUserChatsE is the error-reporting form used by the sync path: an empty
// list means "no chats", while a storage failure must not advance a cursor.
func (s *Store) GetUserChatsE(ctx context.Context, userID string) ([]*model.Chat, error) {
	// The subquery keeps the statement size independent of how many chats
	// the user has hidden over time: a plain IN list would hit the driver's
	// SQLite variable limit and silently empty the whole list.
	memberQuery := s.db.WithContext(ctx).Model(&ChatMember{}).
		Where("user_id = ?", userID).
		Where("chat_id NOT IN (SELECT chat_id FROM deleted_chats WHERE user_id = ?)", userID)

	var chatIDs []string
	if err := memberQuery.Pluck("chat_id", &chatIDs).Error; err != nil {
		return nil, err
	}

	if len(chatIDs) == 0 {
		return nil, nil
	}

	var chats []*model.Chat

	chatsQuery := s.db.WithContext(ctx).Where("id IN ?", chatIDs).
		Order("created_at DESC")
	if err := chatsQuery.Find(&chats).Error; err != nil {
		return nil, err
	}

	// One query for all memberships across all of the user's chats,
	// instead of one query per chat. The lookup table is small enough
	// to keep in memory.
	type memberRow struct {
		ChatID string
		UserID string
	}

	var rows []memberRow
	if err := s.db.WithContext(ctx).Model(&ChatMember{}).
		Where("chat_id IN ?", chatIDs).
		Select("chat_id, user_id").
		Scan(&rows).Error; err != nil {
		return nil, err
	}

	membersByChat := make(map[string][]string, len(chats))
	for _, r := range rows {
		membersByChat[r.ChatID] = append(membersByChat[r.ChatID], r.UserID)
	}

	for _, c := range chats {
		c.Members = membersByChat[c.ID]
	}

	return chats, nil
}

func (s *Store) GetChat(ctx context.Context, chatID string) (*model.Chat, bool) {
	var chat model.Chat

	if err := s.db.WithContext(ctx).First(&chat, "id = ?", chatID).Error; err != nil {
		return nil, false
	}

	var members []string

	if err := s.db.WithContext(ctx).Model(&ChatMember{}).Where("chat_id = ?", chatID).Pluck("user_id", &members).Error; err != nil {
		slog.Warn("GetChat: failed to load members", "chatID", chatID, "err", err)
		return nil, false
	}
	chat.Members = members

	return &chat, true
}

func (s *Store) GetFederatedChatIDs(ctx context.Context, remoteServer string) []string {
	var chatIDs []string
	// Include chats this server owns but the peer participates in. The old
	// remote_server-only filter hid every locally created group from the
	// peer's catch-up, so a missed relay could never be recovered.
	memberSuffix := "%:" + escapeLike(remoteServer)
	if err := s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("remote_server = ? OR id IN (SELECT chat_id FROM chat_members WHERE user_id LIKE ? ESCAPE '\\')",
			remoteServer, memberSuffix).
		Pluck("id", &chatIDs).Error; err != nil {
		slog.Warn("GetFederatedChatIDs failed", "err", err)
		return []string{}
	}

	if len(chatIDs) == 0 {
		return []string{}
	}

	return chatIDs
}

func (s *Store) CreateRemoteChat(ctx context.Context, chat *model.Chat) error {
	if chat.Type == "" {
		chat.Type = chatTypePrivate
	}

	if chat.CreatedAt.IsZero() {
		chat.CreatedAt = time.Now().UTC()
	} else {
		chat.CreatedAt = chat.CreatedAt.UTC()
	}

	seen := make(map[string]struct{}, len(chat.Members))
	dedup := make([]ChatMember, 0, len(chat.Members))
	now := time.Now().UTC()
	for _, memberID := range chat.Members {
		if memberID == "" {
			continue
		}
		if _, ok := seen[memberID]; ok {
			continue
		}
		seen[memberID] = struct{}{}
		readAt := now
		dedup = append(dedup, ChatMember{ChatID: chat.ID, UserID: memberID, LastReadAt: &readAt})
	}

	// Idempotent: a concurrent federated receive of the same chat hits the
	// primary key and becomes a no-op instead of a conflict.
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(chat).Error; err != nil {
			return err
		}

		if len(dedup) == 0 {
			return nil
		}

		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&dedup).Error
	})
}

// PinChat pins a chat for one user. The pin is idempotent: pinning an
// already pinned chat keeps the original instant, so the order of the pinned
// list does not change on a repeated request.
func (s *Store) PinChat(ctx context.Context, userID, chatID string) error {
	return s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).
		Create(&model.PinnedChat{
			UserID:   userID,
			ChatID:   chatID,
			PinnedAt: time.Now().UTC(),
		}).Error
}

// PinChatLimited pins a chat only when the user has fewer than limit pins.
// The count and the insert run in one write transaction: _txlock=immediate
// serializes concurrent writers, so two simultaneous requests cannot both
// observe an empty slot. It reports false when the limit is already reached;
// re-pinning an existing chat still succeeds without consuming another slot.
func (s *Store) PinChatLimited(ctx context.Context, userID, chatID string, limit int) (bool, error) {
	pinned := false

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var existing int64
		if err := tx.Model(&model.PinnedChat{}).
			Where("user_id = ? AND chat_id = ?", userID, chatID).
			Count(&existing).Error; err != nil {
			return err
		}

		if existing > 0 {
			pinned = true

			return nil
		}

		if limit > 0 {
			var count int64
			if err := tx.Model(&model.PinnedChat{}).
				Where("user_id = ?", userID).
				Count(&count).Error; err != nil {
				return err
			}

			if count >= int64(limit) {
				return nil
			}
		}

		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&model.PinnedChat{
				UserID:   userID,
				ChatID:   chatID,
				PinnedAt: time.Now().UTC(),
			}).Error; err != nil {
			return err
		}

		pinned = true

		return nil
	})

	return pinned, err
}

// IsChatHidden reports whether the user hid the chat. A hidden chat is absent
// from the list, so pinning it would consume one of the slots invisibly.
func (s *Store) IsChatHidden(ctx context.Context, chatID, userID string) (bool, error) {
	var count int64
	if err := s.db.WithContext(ctx).Model(&model.DeletedChat{}).
		Where("chat_id = ? AND user_id = ?", chatID, userID).
		Count(&count).Error; err != nil {
		return false, err
	}

	return count > 0, nil
}

// UnpinChat removes a user's pin. It is idempotent: unpinning a chat that is
// not pinned succeeds.
func (s *Store) UnpinChat(ctx context.Context, userID, chatID string) error {
	return s.db.WithContext(ctx).
		Where("user_id = ? AND chat_id = ?", userID, chatID).
		Delete(&model.PinnedChat{}).Error
}

// PinnedChatsByUser returns the chats pinned by a user and the instant of the
// pin. The map is keyed by chat id.
func (s *Store) PinnedChatsByUser(ctx context.Context, userID string) (map[string]time.Time, error) {
	var pins []model.PinnedChat
	if err := s.db.WithContext(ctx).Where("user_id = ?", userID).Find(&pins).Error; err != nil {
		return nil, err
	}

	out := make(map[string]time.Time, len(pins))
	for _, pin := range pins {
		out[pin.ChatID] = pin.PinnedAt
	}

	return out, nil
}

// CountPinnedChats returns how many chats the user has pinned.
func (s *Store) CountPinnedChats(ctx context.Context, userID string) (int, error) {
	var count int64
	if err := s.db.WithContext(ctx).Model(&model.PinnedChat{}).
		Where("user_id = ?", userID).Count(&count).Error; err != nil {
		return 0, err
	}

	return int(count), nil
}
