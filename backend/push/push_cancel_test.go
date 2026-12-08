package push

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

func fakeCancelSubs(n int) []model.PushSubscription {
	subs := make([]model.PushSubscription, n)
	for i := range subs {
		subs[i] = model.PushSubscription{
			Endpoint: "https://fcm.googleapis.com/fcm/send/cancel-test",
			P256DH:   "dGVzdA==",
			Auth:     "aHVl",
		}
	}

	return subs
}

// A cancelled parent context must abort the fan-out immediately: no delivery
// attempt and no waiting out the 30s overall deadline.
func TestSendToUserCancelledContextReturnsFast(t *testing.T) {
	svc := &Service{sem: make(chan struct{}, maxPushConcurrency)}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	start := time.Now()
	svc.SendToUser(ctx, []byte("{}"), fakeCancelSubs(3))
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("SendToUser with cancelled ctx took %v, want an immediate return", elapsed)
	}

	if got := svc.Dropped(); got != 3 {
		t.Fatalf("dropped = %d, want 3 (nothing may be sent on a cancelled ctx)", got)
	}
}

// The zero-value path (no semaphore) must honour cancellation the same way:
// return fast without attempting any delivery.
func TestSendToUserCancelledContextZeroValueReturnsFast(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	start := time.Now()
	(&Service{}).SendToUser(ctx, []byte("{}"), fakeCancelSubs(2))
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("zero-value SendToUser with cancelled ctx took %v, want an immediate return", elapsed)
	}
}

// Empty fan-out stays a fast no-op on a live context, as before.
func TestSendToUserEmptySubscriptionsReturnsFast(t *testing.T) {
	svc := &Service{sem: make(chan struct{}, maxPushConcurrency)}

	start := time.Now()
	svc.SendToUser(context.Background(), []byte("{}"), nil)
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("SendToUser with no subscriptions took %v, want an immediate return", elapsed)
	}
}
