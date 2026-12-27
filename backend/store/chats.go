package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

const (
	chatTypePrivate = "private"
	chatTypeGroup   = "group"
	chatTypeChannel = "channel"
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
	ErrHandleTaken        = errors.New("handle is already taken")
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
		members = append(members, ChatMember{ChatID: id, UserID: memberID, Role: RoleMember, LastReadAt: &readAt})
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
	chat, _, err := s.CreateGroupChatWithIntent(ctx, "", name, ownerID, memberIDs, remoteServer)
	return chat, err
}

// CreateGroupChatWithIntent creates a group chat and records an idempotency
// key (ownerID, intentID) in the same transaction. A retry with the same key
// returns the already created chat with created=false instead of minting a
// duplicate group. An empty intentID keeps the legacy non-idempotent path.
func (s *Store) CreateGroupChatWithIntent(
	ctx context.Context,
	intentID, name, ownerID string,
	memberIDs []string,
	remoteServer string,
) (*model.Chat, bool, error) {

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
		return nil, false, ErrGroupChatNoMembers
	}

	var chat *model.Chat
	created := false
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if intentID != "" {
			var existing model.ChatIntent
			err := tx.Where("owner_id = ? AND intent_id = ?", ownerID, intentID).First(&existing).Error
			if err == nil {
				var found model.Chat
				if err := tx.First(&found, "id = ?", existing.ChatID).Error; err == nil {
					found.Members = dedup
					chat = &found
					return nil
				}
			} else if !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
		}

		id := GenerateID()
		now := time.Now().UTC()
		chat = &model.Chat{
			ID: id, Type: chatTypeGroup, Name: name, OwnerID: ownerID,
			RemoteServer: remoteServer, CreatedAt: now, Members: dedup,
		}
		members := make([]ChatMember, 0, len(dedup))
		for _, memberID := range dedup {
			readAt := now
			role := RoleMember
			if memberID == ownerID {
				role = RoleOwner
			}
			members = append(members, ChatMember{ChatID: id, UserID: memberID, Role: role, LastReadAt: &readAt})
		}
		if err := tx.Create(chat).Error; err != nil {
			return err
		}
		if err := tx.Create(&members).Error; err != nil {
			return err
		}
		if intentID != "" {
			if err := tx.Create(&model.ChatIntent{OwnerID: ownerID, IntentID: intentID, ChatID: id, CreatedAt: now}).Error; err != nil {
				return err
			}
		}
		created = true
		return nil
	})
	if err != nil {
		return nil, false, err
	}
	return chat, created, nil
}

// CreateChannel creates a broadcast chat owned by ownerID. Subscribers are not
// passed here: a channel is joined through an invite or its public handle, so
// creation only mints the owner's membership row.

// channelHandleFreeTx checks the shared user/channel handle namespace inside
// the current write transaction. A storage failure is returned, never folded
// into "free".
func channelHandleFreeTx(tx *gorm.DB, handle, currentChatID string) (bool, error) {
	var count int64
	if err := tx.Model(&model.User{}).Where("username = ?", handle).Count(&count).Error; err != nil {
		return false, err
	}
	if count > 0 {
		return false, nil
	}
	if err := tx.Model(&model.Chat{}).
		Where("type = ? AND username = ? AND id <> ?", chatTypeChannel, handle, currentChatID).
		Count(&count).Error; err != nil {
		return false, err
	}
	if count > 0 {
		return false, nil
	}
	var reservation model.ChannelHandleReservation
	err := tx.Where("handle = ?", handle).First(&reservation).Error
	if err == nil && reservation.ChatID != currentChatID &&
		!reservation.ReservedAt.IsZero() && time.Since(reservation.ReservedAt) < model.ChannelHandleReservationTTL {

		return false, nil
	}
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return false, err
	}
	return true, nil
}

func (s *Store) CreateChannel(
	ctx context.Context,
	name, ownerID, description, encryptionMode, username string,
) (*model.Chat, error) {

	id := GenerateID()
	now := time.Now().UTC()
	chat := &model.Chat{
		ID:             id,
		Type:           chatTypeChannel,
		Name:           name,
		OwnerID:        ownerID,
		Description:    description,
		EncryptionMode: encryptionMode,
		Username:       username,
		CreatedAt:      now,
	}

	member := ChatMember{ChatID: id, UserID: ownerID, Role: RoleOwner, LastReadAt: &now}

	if err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if username != "" {
			free, err := channelHandleFreeTx(tx, username, "")
			if err != nil {
				return err
			}
			if !free {
				return ErrHandleTaken
			}
		}
		if err := tx.Create(chat).Error; err != nil {
			return err
		}

		return tx.Create(&member).Error
	}); err != nil {
		msg := err.Error()
		if strings.Contains(msg, "UNIQUE constraint failed") && strings.Contains(msg, "username") {
			return nil, ErrHandleTaken
		}
		return nil, err
	}

	chat.Members = []string{ownerID}
	chat.Roles = map[string]string{ownerID: RoleOwner}

	return chat, nil
}

// SetMemberRole stores role for one member of chat. The caller decides which
// roles are allowed; the store only guarantees the row exists.
func (s *Store) SetMemberRole(ctx context.Context, chatID, userID, role string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&ChatMember{}).
			Where("chat_id = ? AND user_id = ?", chatID, userID).
			Update("role", role)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return ErrNotMember
		}
		if role == RoleSubscriber {
			if err := revokeInvitesCreatedBy(tx, chatID, userID); err != nil {
				return err
			}
		}
		return nil
	})
}

// revokeInvitesCreatedBy retires the join links an admin created when that
// admin loses the role (demotion or removal): a link they keep would still
// admit subscribers on their behalf.
func revokeInvitesCreatedBy(tx *gorm.DB, chatID, userID string) error {
	if !tx.Migrator().HasTable(&model.ChatInvite{}) {
		return nil
	}
	return tx.Model(&model.ChatInvite{}).
		Where("chat_id = ? AND created_by = ? AND revoked_at IS NULL", chatID, userID).
		Update("revoked_at", time.Now().UTC()).Error
}

// SetChannelKeyRotationRequired marks or clears the pending-key-rotation flag
// of an E2EE channel.
func (s *Store) SetChannelKeyRotationRequired(ctx context.Context, chatID string, required bool) error {
	result := s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("id = ? AND type = ?", chatID, chatTypeChannel).
		Update("key_rotation_required", required)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrChatNotFound
	}
	return nil
}

// GetChannelByUsername resolves a channel by its public handle.
func (s *Store) GetChannelByUsername(ctx context.Context, username string) (*model.Chat, error) {
	var chat model.Chat
	if err := s.db.WithContext(ctx).Where("username = ? AND type = ?", username, chatTypeChannel).First(&chat).Error; err != nil {
		return nil, err
	}

	return &chat, nil
}

// maxChannelSearchResults bounds one channel discovery query. The search box
// has no pagination, and a wildcard match must not load every channel.
const maxChannelSearchResults = 50

// SearchChannels finds public channels by name or handle. Only channels with
// a public handle are discoverable: private channels have none and remain
// reachable only by invite. The query is case-insensitive, with LIKE
// wildcards escaped.
func (s *Store) SearchChannels(ctx context.Context, query, viewerID string) []ChannelSearchHit {
	pattern := escapeLike(strings.ToLower(query))

	var chats []*model.Chat
	if err := s.db.WithContext(ctx).
		Where(`type = ? AND username <> '' AND (LOWER(name) LIKE ? ESCAPE '\' OR LOWER(username) LIKE ? ESCAPE '\')`,
			chatTypeChannel, "%"+pattern+"%", "%"+pattern+"%").
		Order("name COLLATE NOCASE, id").
		Limit(maxChannelSearchResults).
		Find(&chats).Error; err != nil {
		slog.Warn("SearchChannels failed", "err", err)
		return []ChannelSearchHit{}
	}
	if len(chats) == 0 {
		return []ChannelSearchHit{}
	}

	chatIDs := make([]string, 0, len(chats))
	for _, chat := range chats {
		chatIDs = append(chatIDs, chat.ID)
	}

	type countRow struct {
		ChatID string
		Count  int
	}
	var rows []countRow
	if err := s.db.WithContext(ctx).Model(&ChatMember{}).
		Select("chat_id, COUNT(*) AS count").
		Where("chat_id IN ?", chatIDs).
		Group("chat_id").
		Scan(&rows).Error; err != nil {
		slog.Warn("SearchChannels member counts failed", "err", err)
		return []ChannelSearchHit{}
	}
	counts := make(map[string]int, len(rows))
	for _, row := range rows {
		counts[row.ChatID] = row.Count
	}

	subscribed := make(map[string]struct{})
	if viewerID != "" {
		var subscribedIDs []string
		if err := s.db.WithContext(ctx).Model(&ChatMember{}).
			Where("user_id = ? AND chat_id IN ?", viewerID, chatIDs).
			Pluck("chat_id", &subscribedIDs).Error; err != nil {
			slog.Warn("SearchChannels memberships failed", "err", err)
			return []ChannelSearchHit{}
		}
		for _, id := range subscribedIDs {
			subscribed[id] = struct{}{}
		}
	}

	hits := make([]ChannelSearchHit, 0, len(chats))
	for _, chat := range chats {
		_, isSubscribed := subscribed[chat.ID]
		hits = append(hits, ChannelSearchHit{
			Chat:        chat,
			MemberCount: counts[chat.ID],
			Subscribed:  isSubscribed,
		})
	}

	return hits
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
			Create(&ChatMember{ChatID: chatID, UserID: userID, Role: RoleOwner, LastReadAt: &readAt}).Error; err != nil {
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

func (s *Store) findGroupChat(ctx context.Context, chatID string) (*model.Chat, error) {
	chat, err := s.GetChatE(ctx, chatID)
	if err != nil {
		return nil, err
	}
	if chat == nil {
		return nil, ErrChatNotFound
	}

	if chat.Type != chatTypeGroup && chat.Type != chatTypeChannel {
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
		Role   string
	}

	var rows []memberRow
	if err := s.db.WithContext(ctx).Model(&ChatMember{}).
		Where("chat_id IN ?", chatIDs).
		Select("chat_id, user_id, role").
		Scan(&rows).Error; err != nil {
		return nil, err
	}

	membersByChat := make(map[string][]string, len(chats))
	rolesByChat := make(map[string]map[string]string, len(chats))
	for _, r := range rows {
		membersByChat[r.ChatID] = append(membersByChat[r.ChatID], r.UserID)
		if r.Role != "" {
			if rolesByChat[r.ChatID] == nil {
				rolesByChat[r.ChatID] = make(map[string]string)
			}
			rolesByChat[r.ChatID][r.UserID] = r.Role
		}
	}

	for _, c := range chats {
		c.Members = membersByChat[c.ID]
		c.Roles = rolesByChat[c.ID]
	}

	return chats, nil
}

func (s *Store) GetChat(ctx context.Context, chatID string) (*model.Chat, bool) {
	chat, err := s.GetChatE(ctx, chatID)
	return chat, err == nil && chat != nil
}

// GetChatE distinguishes a missing chat (nil, nil) from a storage failure,
// including a failure while loading its members.
//
//nolint:nilnil // a missing chat is not a storage error
func (s *Store) GetChatE(ctx context.Context, chatID string) (*model.Chat, error) {
	var chat model.Chat

	err := s.db.WithContext(ctx).First(&chat, "id = ?", chatID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	var rows []struct {
		UserID string
		Role   string
	}

	if err := s.db.WithContext(ctx).Model(&ChatMember{}).
		Select("user_id", "role").
		Where("chat_id = ?", chatID).
		Scan(&rows).Error; err != nil {
		return nil, err
	}

	members := make([]string, 0, len(rows))
	roles := make(map[string]string, len(rows))
	for _, row := range rows {
		members = append(members, row.UserID)
		roles[row.UserID] = row.Role
	}
	chat.Members = members
	chat.Roles = roles

	return &chat, nil
}

// GetFederatedChatIDs lists the chats this server shares with remoteServer.
//
// A storage failure is returned, not folded into an empty list: the peer's
// catch-up interprets an empty delta as "nothing changed here" and moves its
// cursor past changes this server never managed to look up.
func (s *Store) GetFederatedChatIDs(ctx context.Context, remoteServer string) ([]string, error) {
	var chatIDs []string
	// Include chats this server owns but the peer participates in. The old
	// remote_server-only filter hid every locally created group from the
	// peer's catch-up, so a missed relay could never be recovered.
	memberSuffix := "%:" + escapeLike(remoteServer)
	if err := s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("remote_server = ? OR id IN (SELECT chat_id FROM chat_members WHERE user_id LIKE ? ESCAPE '\\')",
			remoteServer, memberSuffix).
		Pluck("id", &chatIDs).Error; err != nil {
		return nil, fmt.Errorf("federated chat ids: %w", err)
	}

	if len(chatIDs) == 0 {
		return []string{}, nil
	}

	return chatIDs, nil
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
		role := ""
		if chat.Type == chatTypeChannel {
			role = RoleSubscriber
		}
		dedup = append(dedup, ChatMember{ChatID: chat.ID, UserID: memberID, Role: role, LastReadAt: &readAt})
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

// UpdateChannelMetadata rewrites the full profile of a channel replica from
// the authoritative owner report.
func (s *Store) UpdateChannelMetadata(ctx context.Context, chatID, name, description, encryptionMode, username string) error {
	result := s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("id = ? AND type = ?", chatID, chatTypeChannel).
		Updates(map[string]any{
			"name":            name,
			"description":     description,
			"encryption_mode": encryptionMode,
			"username":        username,
		})
	if result.Error != nil {
		msg := result.Error.Error()
		if strings.Contains(msg, "UNIQUE constraint failed") && strings.Contains(msg, "username") {
			return ErrHandleTaken
		}

		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrChatNotFound
	}

	return nil
}

// UpdateChannelProfile writes the channel description and handle. A nil field
// is left untouched; an empty handle clears it. The partial unique index on
// chats.username rejects a collision, which the caller maps to ErrHandleTaken.
func (s *Store) UpdateChannelProfile(ctx context.Context, chatID string, description, username *string) error {
	updates := map[string]any{}
	if description != nil {
		updates["description"] = *description
	}
	if username != nil {
		updates["username"] = *username
	}
	if len(updates) == 0 {
		return nil
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if username != nil && *username != "" {
			free, err := channelHandleFreeTx(tx, *username, chatID)
			if err != nil {
				return err
			}
			if !free {
				return ErrHandleTaken
			}
		}
		result := tx.Model(&model.Chat{}).
			Where("id = ? AND type = ?", chatID, chatTypeChannel).
			Updates(updates)
		if result.Error != nil {
			msg := result.Error.Error()
			if strings.Contains(msg, "UNIQUE constraint failed") && strings.Contains(msg, "username") {
				return ErrHandleTaken
			}

			return result.Error
		}
		if result.RowsAffected == 0 {
			return ErrChatNotFound
		}
		return nil
	})
}
