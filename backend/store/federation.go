package store

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

// federationCursorEpoch is the catch-up position of a peer that was never
// polled: everything it has for us is new to us.
var federationCursorEpoch = time.Unix(0, 0).UTC()

// EnqueueFederationOp stores a pending operation towards a peer. The
// operation is picked up by the outbox worker, which retries it until the
// peer accepts it.
func (s *Store) EnqueueFederationOp(ctx context.Context, op *model.FederationOp) error {
	if op.ID == "" {
		op.ID = GenerateID()
	}

	if op.CreatedAt.IsZero() {
		op.CreatedAt = time.Now().UTC()
	}

	if op.NextAttemptAt.IsZero() {
		op.NextAttemptAt = op.CreatedAt
	}

	return s.db.WithContext(ctx).Create(&op).Error
}

// defaultFederationOpsLimit bounds one outbox tick when the caller passes
// limit<=0. An unbounded tick would load the whole queue into memory.
const defaultFederationOpsLimit = 100

// DueFederationOps returns the operations that are ready to be sent, oldest
// first.
//
// The order matters: the peer applies the operations in the order they were
// created, so a chat has to exist before the messages in it.
//
// An operation is therefore only returned when no earlier operation of the
// same peer is still waiting. A failed operation is postponed, and until it is
// delivered it blocks the queue of its peer — also across the ticks: without
// that barrier the next tick would send the message of a chat whose creation
// is still queued, and the peer would answer 404.
//
// Ordering by created_at assumes the UTC normalization in InitDB: legacy rows
// carrying mixed offsets would sort by wall-clock digits instead of instants.
func (s *Store) DueFederationOps(ctx context.Context, limit int) ([]*model.FederationOp, error) {
	if limit <= 0 {
		limit = defaultFederationOpsLimit
	}

	var ops []*model.FederationOp

	now := time.Now().UTC()

	blockedByEarlier := `NOT EXISTS (
		SELECT 1 FROM federation_ops earlier
		WHERE earlier.remote_server = federation_ops.remote_server
			AND (earlier.created_at, earlier.id) < (federation_ops.created_at, federation_ops.id)
			AND earlier.next_attempt_at > ?
	)`

	query := s.db.WithContext(ctx).
		Where("next_attempt_at <= ?", now).
		Where(blockedByEarlier, now).
		Order("created_at ASC, id ASC").
		Limit(limit)

	if err := query.Find(&ops).Error; err != nil {
		return nil, err
	}

	return ops, nil
}

// DeleteFederationOp removes a delivered operation.
func (s *Store) DeleteFederationOp(ctx context.Context, id string) error {
	return s.db.WithContext(ctx).Where("id = ?", id).Delete(&model.FederationOp{}).Error
}

// RescheduleFederationOp puts a failed operation back into the queue with a
// later attempt time.
func (s *Store) RescheduleFederationOp(ctx context.Context, id string, attempts int, nextAttemptAt time.Time, lastError string) error {
	// The outbox compares against a UTC now; a local-zone value would be
	// ordered by wall-clock digits.
	return s.db.WithContext(ctx).Model(&model.FederationOp{}).Where("id = ?", id).
		Updates(map[string]any{
			"attempts":        attempts,
			"next_attempt_at": nextAttemptAt.UTC(),
			"last_error":      lastError,
		}).Error
}

// GetFederationCursor returns the catch-up position of a peer. A peer that was
// never polled starts at the epoch: everything it has for us is new to us.
func (s *Store) GetFederationCursor(ctx context.Context, remoteServer string) time.Time {
	var cursor model.FederationCursor

	// Find instead of First: a peer without a cursor is the normal case, and
	// the "record not found" error of First would be logged every poll.
	result := s.db.WithContext(ctx).Where("remote_server = ?", remoteServer).Limit(1).Find(&cursor)
	if result.Error != nil || result.RowsAffected == 0 {
		return federationCursorEpoch
	}

	return cursor.LastSyncAt
}

// SetFederationCursor stores the catch-up position of a peer.
func (s *Store) SetFederationCursor(ctx context.Context, remoteServer string, at time.Time) error {
	cursor := model.FederationCursor{RemoteServer: remoteServer, LastSyncAt: at.UTC()}

	return s.db.WithContext(ctx).
		Clauses(clause.OnConflict{UpdateAll: true}).
		Create(&cursor).Error
}

// GetFederatedServers returns the peers this server has a chat with. They
// are the servers the catch-up worker polls.
func (s *Store) GetFederatedServers(ctx context.Context) ([]string, error) {
	var servers []string

	if err := s.db.WithContext(ctx).Model(&model.Chat{}).
		Where("remote_server != ''").
		Distinct().
		Pluck("remote_server", &servers).Error; err != nil {
		return nil, err
	}

	return servers, nil
}

// federationDeadLetterLimit bounds the durable dead-letter queue. Dropped
// operations are kept for inspection, not forever: the oldest rows are
// evicted once the queue is full, like the in-memory mirror does.
const federationDeadLetterLimit = 1000

// AddFederationDeadLetter stores an operation the outbox gave up on and
// evicts the oldest rows beyond the retention bound. The insert must never
// cost the outbox loop anything: one extra delete on a small table.
func (s *Store) AddFederationDeadLetter(ctx context.Context, letter *model.FederationDeadLetter) error {
	if letter.ID == "" {
		letter.ID = GenerateID()
	}

	if letter.DroppedAt.IsZero() {
		letter.DroppedAt = time.Now().UTC()
	}

	if err := s.db.WithContext(ctx).Create(letter).Error; err != nil {
		return err
	}

	return s.db.WithContext(ctx).Exec(`DELETE FROM federation_dead_letters WHERE id NOT IN (
		SELECT id FROM federation_dead_letters ORDER BY dropped_at DESC, id DESC LIMIT ?
	)`, federationDeadLetterLimit).Error
}

// ListFederationDeadLetters returns the dropped operations, newest first.
func (s *Store) ListFederationDeadLetters(ctx context.Context, limit int) ([]model.FederationDeadLetter, error) {
	if limit <= 0 || limit > federationDeadLetterLimit {
		limit = federationDeadLetterLimit
	}

	var letters []model.FederationDeadLetter
	if err := s.db.WithContext(ctx).
		Order("dropped_at DESC, id DESC").
		Limit(limit).
		Find(&letters).Error; err != nil {
		return nil, err
	}

	return letters, nil
}

// ErrFederationDeadLetterNotFound reports a dead letter that is not in the
// queue (already replayed or evicted).
var ErrFederationDeadLetterNotFound = errors.New("federation dead letter not found")

// GetFederationDeadLetter loads one dropped operation.
func (s *Store) GetFederationDeadLetter(ctx context.Context, id string) (*model.FederationDeadLetter, error) {
	var letter model.FederationDeadLetter
	if err := s.db.WithContext(ctx).First(&letter, "id = ?", id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrFederationDeadLetterNotFound
		}

		return nil, err
	}

	return &letter, nil
}

// DeleteFederationDeadLetter removes one dropped operation (after a replay).
func (s *Store) DeleteFederationDeadLetter(ctx context.Context, id string) error {
	result := s.db.WithContext(ctx).Where("id = ?", id).Delete(&model.FederationDeadLetter{})
	if result.Error != nil {
		return result.Error
	}

	if result.RowsAffected == 0 {
		return ErrFederationDeadLetterNotFound
	}

	return nil
}

// ReplayFederationDeadLetter atomically moves a dead letter back into the
// outbox and removes it from the dead-letter queue, so a crash cannot replay
// the same operation twice.
func (s *Store) ReplayFederationDeadLetter(ctx context.Context, letterID string) (*model.FederationOp, error) {
	var op *model.FederationOp
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var letter model.FederationDeadLetter
		if err := tx.First(&letter, "id = ?", letterID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrFederationDeadLetterNotFound
			}
			return err
		}
		now := time.Now().UTC()
		op = &model.FederationOp{
			ID: GenerateID(), RemoteServer: letter.RemoteServer, Method: letter.Method,
			Path: letter.Path, Body: letter.Body, CreatedAt: now, NextAttemptAt: now,
		}
		if err := tx.Create(op).Error; err != nil {
			return err
		}
		return tx.Where("id = ?", letterID).Delete(&model.FederationDeadLetter{}).Error
	})
	if err != nil {
		return nil, err
	}
	return op, nil
}
