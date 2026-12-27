package store

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

var (
	// ErrGroupCallKeyStale means the submitted E2EE key version is not newer
	// than the one already stored. The envelope set is append-only per call,
	// so an older or duplicate version must never overwrite a newer key.
	ErrGroupCallKeyStale = errors.New("group call key version is not newer than the stored one")
	// ErrGroupCallNotFound marks an operation on a call that does not exist.
	ErrGroupCallNotFound = errors.New("group call not found")
	// ErrGroupCallNotActive rejects key publication for an ended call.
	ErrGroupCallNotActive = errors.New("group call is not active")
	// ErrGroupCallIDConflict means the supplied call id already belongs to
	// another chat; reusing it would return a foreign call.
	ErrGroupCallIDConflict = errors.New("group call id already used by another chat")
	// ErrGroupCallStale rejects a replica update that is older than the call
	// already active in the chat or that tries to revive an ended call id.
	// Callers skip broadcasting stale state.
	ErrGroupCallStale = errors.New("federated group call is older than the active call")
	// ErrGroupCallInvalidReplica rejects a replica without an id, a chat id or
	// an owner server: such a row cannot be told apart from a local call.
	ErrGroupCallInvalidReplica = errors.New("federated group call requires id, chat id and owner server")
)

// CreateGroupCall starts a call or returns the one already active in the chat.
// The call row, its card message and the starter's nickname are written in one
// transaction, so a timeline never shows a card without its call row.
func (s *Store) CreateGroupCall(ctx context.Context, chatID, starterID, callID, cardMessageID string) (*model.GroupCall, *model.Message, error) {
	call, card, _, err := s.CreateGroupCallWithCreated(ctx, chatID, starterID, "", callID, cardMessageID)

	return call, card, err
}

// CreateGroupCallWithCreated is the shared implementation of the create paths.
// The bool reports whether this call inserted the row, so only the winner of a
// concurrent join announces the call to the chat.
func (s *Store) CreateGroupCallWithCreated(
	ctx context.Context, chatID, starterID, starterNick, callID, cardMessageID string,
) (*model.GroupCall, *model.Message, bool, error) {

	var call model.GroupCall

	var card *model.Message

	created := false

	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Check the chat first: a call row left behind by a deleted chat must
		// not make a recreated chat look busy.
		var chatCount int64
		if err := tx.Model(&model.Chat{}).Where("id = ?", chatID).Count(&chatCount).Error; err != nil {
			return err
		}
		if chatCount == 0 {
			return ErrChatNotFound
		}

		existing, found, err := findActiveGroupCall(tx, chatID, "")
		if err != nil {
			return err
		}
		if found {
			call = *existing

			card, err = ensureGroupCallCard(tx, &call, cardMessageID, groupCallCardNick(starterID, call.StartedBy, starterNick))
			return err
		}

		now := time.Now().UTC()
		call = model.GroupCall{
			ID:        callID,
			ChatID:    chatID,
			Room:      "chat:" + chatID,
			StartedBy: starterID,
			StartedAt: now,
			Status:    model.GroupCallStatusActive,
		}

		// A concurrent join can win between the lookup and the insert. The
		// partial unique index rejects the loser; it then reuses the winner.
		result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&call)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			existing, found, err := findActiveGroupCall(tx, chatID, "")
			if err != nil {
				return err
			}
			if found {
				call = *existing

				card, err = ensureGroupCallCard(tx, &call, cardMessageID, groupCallCardNick(starterID, call.StartedBy, starterNick))
				return err
			}

			// The conflict was on the call id itself. A retry of a finished
			// call lands here; returning that row is idempotent, and the
			// service rejects the non-active status. A row from another chat
			// is a conflict, not a result.
			if err := tx.First(&call, "id = ?", callID).Error; err != nil {
				return err
			}
			if call.ChatID != chatID {
				return ErrGroupCallIDConflict
			}

			card, err = ensureGroupCallCard(tx, &call, cardMessageID, groupCallCardNick(starterID, call.StartedBy, starterNick))
			return err
		}

		created = true

		fromNick := starterNick
		if fromNick == "" {
			var err error

			fromNick, err = groupCallStarterNick(tx, starterID)
			if err != nil {
				return err
			}
		}

		card, err = createGroupCallCard(tx, &call, starterID, fromNick, cardMessageID)
		return err
	})
	if err != nil {
		return nil, nil, false, err
	}

	return &call, card, created, nil
}

// groupCallCardNick keeps a caller-supplied name only when the caller is the
// starter. A different joiner must not author the starter's recreated card.
func groupCallCardNick(starterID, callStarterID, starterNick string) string {
	if starterID != callStarterID {
		return ""
	}

	return starterNick
}

// ensureGroupCallCard returns the card attached to a call, recreating it when
// the row was lost to moderation or a manual cleanup. Join must keep working:
// a missing card alone is not a reason to fail every participant. starterNick
// carries a remote starter's display name, which has no local users row.
func ensureGroupCallCard(tx *gorm.DB, call *model.GroupCall, cardMessageID, starterNick string) (*model.Message, error) {
	var card model.Message
	err := tx.Where("call_id = ? AND kind = ?", call.ID, model.MessageKindGroupCall).First(&card).Error
	if err == nil {
		return &card, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}

	fromNick := starterNick
	if fromNick == "" {
		fromNick, err = groupCallStarterNick(tx, call.StartedBy)
		if err != nil {
			return nil, err
		}
	}

	return createGroupCallCard(tx, call, call.StartedBy, fromNick, cardMessageID)
}

func createGroupCallCard(tx *gorm.DB, call *model.GroupCall, starterID, starterNick, cardMessageID string) (*model.Message, error) {
	createdAt := call.StartedAt
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	}

	card := model.Message{
		ID:        cardMessageID,
		ChatID:    call.ChatID,
		FromID:    starterID,
		FromNick:  starterNick,
		Kind:      model.MessageKindGroupCall,
		CallID:    call.ID,
		CreatedAt: createdAt,
		UpdatedAt: createdAt,
		Mentions:  []string{},
	}

	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&card).Error; err != nil {
		return nil, err
	}

	// A taken message id may belong to another chat or another call. Returning
	// that row would put a foreign card into this timeline, so treat it as a
	// conflict. The transaction rolls the new call back with it.
	if err := tx.First(&card, "id = ?", cardMessageID).Error; err != nil {
		return nil, err
	}
	if card.ChatID != call.ChatID || card.CallID != call.ID || card.Kind != model.MessageKindGroupCall {
		return nil, ErrMessageIDConflict
	}

	return &card, nil
}

// groupCallStarterNick resolves the author name the same way the message path
// does, falling back to the user id for a row that has no users entry.
func groupCallStarterNick(tx *gorm.DB, userID string) (string, error) {
	var user model.User

	err := tx.Select("username").First(&user, "id = ?", userID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return userID, nil
	}
	if err != nil {
		return "", err
	}

	return user.Username, nil
}

func findActiveGroupCall(tx *gorm.DB, chatID, excludeID string) (*model.GroupCall, bool, error) {
	query := tx.Where("chat_id = ? AND status = ?", chatID, model.GroupCallStatusActive)
	if excludeID != "" {
		query = query.Where("id <> ?", excludeID)
	}

	var call model.GroupCall
	err := query.First(&call).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}

	return &call, true, nil
}

// GetActiveGroupCall resolves the call currently running in a chat.
func (s *Store) GetActiveGroupCall(ctx context.Context, chatID string) (*model.GroupCall, bool) {
	return s.groupCall(ctx, "chat_id = ? AND status = ?", chatID, model.GroupCallStatusActive)
}

// GetGroupCall resolves a call by id, including an ended one: cards stay in the
// history and must keep rendering their final state.
func (s *Store) GetGroupCall(ctx context.Context, callID string) (*model.GroupCall, bool) {
	return s.groupCall(ctx, "id = ?", callID)
}

func (s *Store) groupCall(ctx context.Context, where string, args ...any) (*model.GroupCall, bool) {
	var call model.GroupCall

	err := s.db.WithContext(ctx).Where(where, args...).First(&call).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false
	}
	if err != nil {
		// Webhook and reconcile paths use this lookup; a database error must
		// be visible in logs instead of reading as "the call does not exist".
		slog.Warn("group call lookup failed", "err", err)
		return nil, false
	}

	return &call, true
}

// EndGroupCall moves an active call to ended. It is idempotent: a second
// webhook or the reconcile job returns the stored row without rewriting the
// original reason or end instant. An end instant before the start is clamped,
// so a skewed webhook cannot produce a negative duration.
func (s *Store) EndGroupCall(ctx context.Context, callID, reason string, endedAt time.Time) (*model.GroupCall, bool) {
	ended, _, err := s.EndActiveGroupCall(ctx, callID, reason, endedAt)
	if err != nil {
		slog.Warn("group call could not be ended", "call", callID, "err", err)
		return nil, false
	}
	if ended == nil {
		return nil, false
	}

	return ended, true
}

// EndActiveGroupCall transitions an active call to ended and reports whether
// this caller made the transition. An already ended row is returned unchanged
// with changed=false, so duplicate webhooks and racing reconcilers do not
// rebroadcast or close the room twice.
func (s *Store) EndActiveGroupCall(ctx context.Context, callID, reason string, endedAt time.Time) (*model.GroupCall, bool, error) {
	var call model.GroupCall

	err := s.db.WithContext(ctx).First(&call, "id = ?", callID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if call.Status == model.GroupCallStatusEnded {
		return &call, false, nil
	}

	if endedAt.IsZero() {
		endedAt = time.Now().UTC()
	} else {
		endedAt = endedAt.UTC()
	}
	if endedAt.Before(call.StartedAt) {
		endedAt = call.StartedAt
	}

	result := s.db.WithContext(ctx).Model(&model.GroupCall{}).
		Where("id = ? AND status = ?", callID, model.GroupCallStatusActive).
		Updates(map[string]any{
			colStatus:      model.GroupCallStatusEnded,
			fieldEndedAt:   endedAt,
			fieldEndReason: reason,
		})
	if result.Error != nil {
		return nil, false, result.Error
	}

	err = s.db.WithContext(ctx).First(&call, "id = ?", callID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}

	return &call, result.RowsAffected > 0, nil
}

// SetGroupCallPeak records a new high-water mark. Peaks only grow, so a webhook
// that arrives out of order cannot lower the value shown on the card.
func (s *Store) SetGroupCallPeak(ctx context.Context, callID string, peak int) error {
	return s.db.WithContext(ctx).Model(&model.GroupCall{}).
		Where("id = ? AND peak_participants < ?", callID, peak).
		UpdateColumn("peak_participants", peak).Error
}

// PutGroupCallKey stores a new key version for a call. Versions are monotonic:
// an older or duplicate version is rejected so a device cannot roll the key
// back for the rest of the room. Keys exist only while the call is active.
func (s *Store) PutGroupCallKey(ctx context.Context, key *model.GroupCallKey) error {
	stored := *key
	if stored.CreatedAt.IsZero() {
		stored.CreatedAt = time.Now().UTC()
	} else {
		stored.CreatedAt = stored.CreatedAt.UTC()
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var call model.GroupCall
		if err := tx.First(&call, "id = ?", key.CallID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrGroupCallNotFound
			}

			return err
		}
		if call.Status != model.GroupCallStatusActive {
			return ErrGroupCallNotActive
		}

		var latest model.GroupCallKey

		err := tx.Where("call_id = ?", key.CallID).Order("version DESC").First(&latest).Error
		switch {
		case err == nil && key.Version <= latest.Version:
			return ErrGroupCallKeyStale
		case err != nil && !errors.Is(err, gorm.ErrRecordNotFound):
			return err
		}

		result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&stored)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			// A concurrent writer published this version between the check
			// and the insert. The primary key makes it a duplicate.
			return ErrGroupCallKeyStale
		}

		return nil
	})
}

// LatestGroupCallKey returns the newest key version published for a call.
func (s *Store) LatestGroupCallKey(ctx context.Context, callID string) (*model.GroupCallKey, bool) {
	key, err := s.LatestGroupCallKeyE(ctx, callID)
	return key, err == nil && key != nil
}

// LatestGroupCallKeyE distinguishes "no key published yet" (nil, nil) from a
// storage failure.
//
//nolint:nilnil // a missing key is not a storage error
func (s *Store) LatestGroupCallKeyE(ctx context.Context, callID string) (*model.GroupCallKey, error) {
	var key model.GroupCallKey
	err := s.db.WithContext(ctx).Where("call_id = ?", callID).Order("version DESC").First(&key).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &key, nil
}

// ActiveGroupCallsByChats loads the running call of every requested chat in
// chunks, so a chat list does not cost one query per row.
func (s *Store) ActiveGroupCallsByChats(ctx context.Context, chatIDs []string) (map[string]*model.GroupCall, error) {
	out := make(map[string]*model.GroupCall, len(chatIDs))

	for chunk := range chunked(chatIDs, deleteBatchIDs) {
		var calls []model.GroupCall
		if err := s.db.WithContext(ctx).
			Where("chat_id IN ? AND status = ?", chunk, model.GroupCallStatusActive).
			Find(&calls).Error; err != nil {
			return nil, err
		}

		for i := range calls {
			out[calls[i].ChatID] = &calls[i]
		}
	}

	return out, nil
}

// ActiveGroupCalls lists every running call. The reconcile worker walks this
// set instead of querying per chat.
func (s *Store) ActiveGroupCalls(ctx context.Context) ([]model.GroupCall, error) {
	var calls []model.GroupCall
	if err := s.db.WithContext(ctx).Where("status = ?", model.GroupCallStatusActive).Find(&calls).Error; err != nil {
		return nil, err
	}

	return calls, nil
}

// GetGroupCallByRoom resolves a call from the LiveKit room name used by a
// webhook. Unknown rooms are ignored by the caller.
func (s *Store) GetGroupCallByRoom(ctx context.Context, room string) (*model.GroupCall, bool) {
	// A room name is reused by every call in the chat. Only the active row
	// belongs to the room that is currently live; ended rows are history.
	return s.groupCall(ctx, "room = ? AND status = ?", room, model.GroupCallStatusActive)
}

// DeleteGroupCallKeys drops every envelope of a call. Used when the chat is
// deleted: nothing may keep the wrapped keys around after the room is gone.
func (s *Store) DeleteGroupCallKeys(ctx context.Context, callID string) error {
	return s.db.WithContext(ctx).Where("call_id = ?", callID).Delete(&model.GroupCallKey{}).Error
}

// UpsertFederatedGroupCall stores a replica reported by the chat owner. A new
// active call ends the previous active replica of the same chat first; an
// ended row never replaces the current active call.
func (s *Store) UpsertFederatedGroupCall(ctx context.Context, call *model.GroupCall) error {
	if call.ID == "" || call.ChatID == "" || call.OwnerServer == "" {
		return ErrGroupCallInvalidReplica
	}
	if call.Status != model.GroupCallStatusActive && call.Status != model.GroupCallStatusEnded {
		return ErrGroupCallInvalidReplica
	}
	if call.ParticipantIDs == nil {
		call.ParticipantIDs = []string{}
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Save uses the primary key, so a row with this id in another chat
		// would be silently moved here instead of rejected.
		var stored model.GroupCall
		err := tx.Select("id", "chat_id", "status", "start_announced").First(&stored, "id = ?", call.ID).Error
		switch {
		case err == nil:
			if stored.ChatID != call.ChatID {
				return ErrGroupCallIDConflict
			}
			// An ended call id is terminal: a late active snapshot must not
			// resurrect it for members who already saw the end.
			if stored.Status == model.GroupCallStatusEnded && call.Status == model.GroupCallStatusActive {
				return ErrGroupCallStale
			}
			// The announcement is a one-way flag of this call row: a
			// participant snapshot or catch-up must not make it repeat.
			call.StartAnnounced = stored.StartAnnounced
		case !errors.Is(err, gorm.ErrRecordNotFound):
			return err
		}

		active, found, err := findActiveGroupCall(tx, call.ChatID, call.ID)
		if err != nil {
			return err
		}
		if found && call.Status == model.GroupCallStatusActive {
			// A delayed old started event must not replace a newer call.
			if active.StartedAt.After(call.StartedAt) {
				return ErrGroupCallStale
			}
			endedAt := time.Now().UTC()
			if endedAt.Before(active.StartedAt) {
				endedAt = active.StartedAt
			}
			if err := tx.Model(&model.GroupCall{}).
				Where("id = ? AND status = ?", active.ID, model.GroupCallStatusActive).
				Updates(map[string]any{
					colStatus:      model.GroupCallStatusEnded,
					fieldEndedAt:   endedAt,
					fieldEndReason: "replaced",
				}).Error; err != nil {
				return err
			}
		}

		return tx.Save(call).Error
	})
}

// SetGroupCallRekeyBy records the device that should publish the next key.
// The owner recomputes it from the live SFU; persisting it lets replicas and
// catch-up keep the last known value. A missing or ended call is a no-op,
// matching SetGroupCallPeak.
func (s *Store) SetGroupCallRekeyBy(ctx context.Context, callID, rekeyBy string) error {
	return s.db.WithContext(ctx).Model(&model.GroupCall{}).
		Where("id = ? AND status = ?", callID, model.GroupCallStatusActive).
		Update("rekey_by", rekeyBy).Error
}

// UpdateGroupCallParticipants stores the SFU snapshot and raises the peak.
func (s *Store) UpdateGroupCallParticipants(ctx context.Context, callID string, ids []string, peak int) error {
	if ids == nil {
		ids = []string{}
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var call model.GroupCall
		if err := tx.Select("id", "status").First(&call, "id = ?", callID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrGroupCallNotFound
			}

			return err
		}
		if call.Status != model.GroupCallStatusActive {
			return ErrGroupCallNotActive
		}
		if err := tx.Model(&model.GroupCall{}).Where("id = ?", callID).
			Select("ParticipantIDs").
			Updates(&model.GroupCall{ParticipantIDs: ids}).Error; err != nil {
			return err
		}
		return tx.Model(&model.GroupCall{}).
			Where("id = ? AND peak_participants < ?", callID, peak).
			UpdateColumn("peak_participants", peak).Error
	})
}

// MergeGroupCallParticipants unions ids with the stored snapshot and raises
// the peak. A concurrent webhook or join may have written newer participants
// between the caller's read and this write; the union preserves them instead of
// overwriting the whole snapshot.
//
// Narrow leave race: a participant that left right before this call can still
// be present in the stored snapshot, so the union keeps them until the next
// authoritative SFU snapshot. The member is already excluded from the chat,
// and the next UpdateGroupCallParticipants/webhook drops the id.
func (s *Store) MergeGroupCallParticipants(ctx context.Context, callID string, ids []string, peak int) error {
	if ids == nil {
		ids = []string{}
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var call model.GroupCall
		if err := tx.First(&call, "id = ?", callID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrGroupCallNotFound
			}

			return err
		}
		if call.Status != model.GroupCallStatusActive {
			return ErrGroupCallNotActive
		}

		merged := mergeGroupCallParticipantIDs(call.ParticipantIDs, ids)
		if len(merged) > peak {
			peak = len(merged)
		}
		if err := tx.Model(&model.GroupCall{}).Where("id = ?", callID).
			Select("ParticipantIDs").
			Updates(&model.GroupCall{ParticipantIDs: merged}).Error; err != nil {
			return err
		}

		return tx.Model(&model.GroupCall{}).
			Where("id = ? AND peak_participants < ?", callID, peak).
			UpdateColumn("peak_participants", peak).Error
	})
}

// MarkGroupCallStartAnnounced flips the one-way announcement flag. It reports
// whether this call performed the false→true transition; a retry of the same
// started event gets false and must stay silent.
//
// Callers mark before local fan-out on purpose: at-most-once is the contract,
// so two racing handlers cannot both push. A crash between the mark and the
// fan-out may lose the live notification; catch-up repairs the stored state.
func (s *Store) MarkGroupCallStartAnnounced(ctx context.Context, callID string) (bool, error) {
	result := s.db.WithContext(ctx).Model(&model.GroupCall{}).
		Where("id = ? AND start_announced = ?", callID, false).
		Update("start_announced", true)
	if result.Error != nil {
		return false, result.Error
	}

	return result.RowsAffected > 0, nil
}

// mergeGroupCallParticipantIDs keeps the stored order and appends new ids
// without duplicates.
func mergeGroupCallParticipantIDs(stored, incoming []string) []string {
	merged := make([]string, 0, len(stored)+len(incoming))
	seen := make(map[string]struct{}, len(stored)+len(incoming))
	for _, list := range [][]string{stored, incoming} {
		for _, id := range list {
			if _, ok := seen[id]; ok {
				continue
			}
			seen[id] = struct{}{}
			merged = append(merged, id)
		}
	}

	return merged
}

// UpsertGroupCallCard inserts a card once and reports whether it was new. A
// taken id is only accepted when it already points at this very card.
func (s *Store) UpsertGroupCallCard(ctx context.Context, card *model.Message) (bool, error) {
	if card.Kind != model.MessageKindGroupCall || card.CallID == "" {
		return false, ErrGroupCallInvalidReplica
	}
	if card.UpdatedAt.IsZero() {
		card.UpdatedAt = card.CreatedAt
	}
	result := s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(card)
	if result.Error != nil {
		return false, result.Error
	}
	if result.RowsAffected > 0 {
		return true, nil
	}

	var stored model.Message
	err := s.db.WithContext(ctx).Select("id", "chat_id", "call_id", "kind").
		First(&stored, "id = ?", card.ID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, ErrMessageIDConflict
	}
	if err != nil {
		return false, err
	}
	if stored.ChatID != card.ChatID || stored.CallID != card.CallID || stored.Kind != model.MessageKindGroupCall {
		return false, ErrMessageIDConflict
	}

	return false, nil
}

// DeleteFederatedGroupCall removes a replica row and its keys when the chat
// disappeared. A locally owned call is authoritative for its owner and must
// never be deleted from here.
func (s *Store) DeleteFederatedGroupCall(ctx context.Context, callID string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		result := tx.Where("id = ? AND owner_server <> ''", callID).Delete(&model.GroupCall{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return nil
		}

		return tx.Where("call_id = ?", callID).Delete(&model.GroupCallKey{}).Error
	})
}

// DeleteGroupCallsByChat drops every call row of a deleted chat together with
// its key envelopes. A federated chat replica disappears as a whole; keeping
// call rows or wrapped keys would leave data the owner already removed.
func (s *Store) DeleteGroupCallsByChat(ctx context.Context, chatID string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("call_id IN (SELECT id FROM group_calls WHERE chat_id = ?)", chatID).
			Delete(&model.GroupCallKey{}).Error; err != nil {
			return err
		}

		return tx.Where("chat_id = ?", chatID).Delete(&model.GroupCall{}).Error
	})
}

// GroupCallsByIDs loads the calls a page of cards points at, in one query per
// chunk. Cards keep their call after it ends, so this is not limited to active
// rows.
func (s *Store) GroupCallsByIDs(ctx context.Context, callIDs []string) (map[string]*model.GroupCall, error) {
	out := make(map[string]*model.GroupCall, len(callIDs))

	for chunk := range chunked(callIDs, deleteBatchIDs) {
		var calls []model.GroupCall
		if err := s.db.WithContext(ctx).Where("id IN ?", chunk).Find(&calls).Error; err != nil {
			return nil, err
		}

		for i := range calls {
			out[calls[i].ID] = &calls[i]
		}
	}

	return out, nil
}

// PruneGroupCallKeysBefore removes the key envelopes of calls that ended
// before the cutoff. The envelopes encrypt the media of a call; nothing joins
// a call that ended long ago, and the rows otherwise accumulate one per
// version per call forever.
func (s *Store) PruneGroupCallKeysBefore(ctx context.Context, before time.Time) (int64, error) {
	result := s.db.WithContext(ctx).
		Where("call_id IN (SELECT id FROM group_calls WHERE status = ? AND ended_at IS NOT NULL AND ended_at < ?)",
			model.GroupCallStatusEnded, before.UTC()).
		Delete(&model.GroupCallKey{})

	return result.RowsAffected, result.Error
}
