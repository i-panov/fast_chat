package store

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"fast_chat/model"
)

// ErrPushEndpointInUse is returned when a browser endpoint is already
// subscribed by another account; an endpoint is a capability URL and must not
// be silently transferred between users.
var ErrPushEndpointInUse = errors.New("push endpoint is already subscribed")

// AddPushSubscriptionForSession creates or refreshes the subscription of a
// session. The endpoint is unique across the table; a row owned by another
// user is rejected instead of transferred.
func (s *Store) AddPushSubscriptionForSession(
	ctx context.Context,
	userID, sessionID, endpoint, p256dh, auth string,
) (*model.PushSubscription, error) {

	return s.AddPushSubscriptionWithSecretForSession(ctx, userID, sessionID, endpoint, p256dh, auth, "")
}

// AddPushSubscriptionWithSecretForSession stores the subscription and its
// per-device payload HMAC secret. An empty secret on a refresh keeps the
// previously registered secret.
func (s *Store) AddPushSubscriptionWithSecretForSession(
	ctx context.Context,
	userID, sessionID, endpoint, p256dh, auth, payloadSecret string,
) (*model.PushSubscription, error) {

	sub := &model.PushSubscription{
		ID:            GenerateID(),
		UserID:        userID,
		SessionID:     sessionID,
		Endpoint:      endpoint,
		P256DH:        p256dh,
		Auth:          auth,
		PayloadSecret: payloadSecret,
		CreatedAt:     time.Now().UTC(),
	}

	var stored model.PushSubscription
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var existing model.PushSubscription
		findErr := tx.Where("endpoint = ?", endpoint).First(&existing).Error
		switch {
		case findErr == nil && existing.UserID != userID:
			return ErrPushEndpointInUse
		case findErr != nil && !errors.Is(findErr, gorm.ErrRecordNotFound):
			return findErr
		}
		if err := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "endpoint"}},
			DoUpdates: clause.Assignments(map[string]any{
				colUserID:    userID,
				"session_id": sessionID,
				"p256_dh":    p256dh,
				"auth":       auth,
				"payload_secret": gorm.Expr(
					"CASE WHEN ? <> '' THEN ? ELSE payload_secret END",
					payloadSecret, payloadSecret,
				),
			}),
		}).Create(sub).Error; err != nil {
			return err
		}
		return tx.Where("endpoint = ?", endpoint).First(&stored).Error
	})
	if err != nil {
		return nil, err
	}
	return &stored, nil
}

// GetPushSubscriptionsByUsers loads subscriptions for many recipients in one
// query per chunk, so a group message fan-out does not cost two queries per
// member.
func (s *Store) GetPushSubscriptionsByUsers(ctx context.Context, userIDs []string) (map[string][]model.PushSubscription, error) {
	out := make(map[string][]model.PushSubscription, len(userIDs))
	if len(userIDs) == 0 {
		return out, nil
	}
	for chunk := range chunked(userIDs, deleteBatchIDs) {
		var subs []model.PushSubscription
		if err := s.db.WithContext(ctx).Where("user_id IN ?", chunk).Find(&subs).Error; err != nil {
			return nil, err
		}
		for i := range subs {
			out[subs[i].UserID] = append(out[subs[i].UserID], subs[i])
		}
	}
	return out, nil
}

func (s *Store) GetPushSubscriptionsByUser(ctx context.Context, userID string) ([]model.PushSubscription, error) {
	var subs []model.PushSubscription
	if err := s.db.WithContext(ctx).Where("user_id = ?", userID).Find(&subs).Error; err != nil {
		return nil, err
	}

	return subs, nil
}

// DeletePushSubscriptionForSession removes the subscription of one device.
// The endpoint is unique across the table, so it identifies the row, while the
// session guard keeps one device from deleting another device's subscription.
// When the endpoint has no row for the given session, a legacy subscription
// with an empty session id is removed instead.
func (s *Store) DeletePushSubscriptionForSession(ctx context.Context, userID, sessionID, endpoint string) error {
	res := s.db.WithContext(ctx).
		Where("user_id = ? AND endpoint = ? AND session_id = ?", userID, endpoint, sessionID).
		Delete(&model.PushSubscription{})
	if res.Error != nil {
		return res.Error
	}

	if res.RowsAffected > 0 || sessionID == "" {
		return nil
	}

	return s.db.WithContext(ctx).
		Where("user_id = ? AND endpoint = ? AND session_id = ''", userID, endpoint).
		Delete(&model.PushSubscription{}).Error
}

func (s *Store) DeletePushSubscriptionByEndpoint(ctx context.Context, endpoint string) error {
	return s.db.WithContext(ctx).Where("endpoint = ?", endpoint).Delete(&model.PushSubscription{}).Error
}

// DeletePushSubscriptionsBySession removes the subscriptions of one device
// session, leaving the other sessions of the user subscribed.
// DeletePushSubscriptionsBySession is kept for tests.
//
// Deprecated: session revocation deletes its push rows in the same
// transaction.
func (s *Store) DeletePushSubscriptionsBySession(ctx context.Context, sessionID string) error {
	// An empty session id identifies legacy rows of every user: never let it
	// widen into a delete-all.
	if sessionID == "" {
		return nil
	}

	return s.db.WithContext(ctx).Where("session_id = ?", sessionID).Delete(&model.PushSubscription{}).Error
}

// DeleteAllPushSubscriptions removes every subscription of the user, for
// every device. It is the logout-everywhere counterpart of
// DeletePushSubscriptionsBySession.
// DeleteAllPushSubscriptions is kept for tests.
//
// Deprecated: RevokeAllSessions deletes all push rows in the same
// transaction.
func (s *Store) DeleteAllPushSubscriptions(ctx context.Context, userID string) error {
	return s.db.WithContext(ctx).Where("user_id = ?", userID).Delete(&model.PushSubscription{}).Error
}
