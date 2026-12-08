package service

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

type dropProbePush struct {
	called chan struct{}
}

func (p dropProbePush) SendToUser(_ context.Context, _ []byte, _ []model.PushSubscription) {
	select {
	case p.called <- struct{}{}:
	default:
	}
}

type inFlightProbePush struct {
	entered chan context.Context
	release chan struct{}
	exitErr chan error
}

func (p *inFlightProbePush) SendToUser(ctx context.Context, _ []byte, _ []model.PushSubscription) {
	p.entered <- ctx
	<-p.release
	p.exitErr <- ctx.Err()
}

// Delivery already spawned must survive the caller's cancellation: the
// goroutine runs on a detached context, so cancelling the parent after the
// spawn neither aborts the send nor reports Canceled.
func TestSendPushBoundedInFlightSurvivesParentCancel(t *testing.T) {
	before := DroppedPushes()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	probe := &inFlightProbePush{
		entered: make(chan context.Context, 1),
		release: make(chan struct{}),
		exitErr: make(chan error, 1),
	}

	sendPushBounded(ctx, probe, []byte("x"),
		[]model.PushSubscription{{Endpoint: "https://fcm.googleapis.com/fcm/send/inflight"}})

	var detached context.Context

	select {
	case detached = <-probe.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("spawned delivery never started")
	}

	if detached == nil {
		t.Fatal("delivery started with a nil context")
	}

	// Cancel the caller after the spawn: the detached delivery must still
	// run to completion and never observe Canceled.
	cancel()
	close(probe.release)

	select {
	case err := <-probe.exitErr:
		if err != nil {
			t.Fatalf("in-flight delivery observed ctx err = %v, want nil (detached)", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("in-flight delivery did not finish after parent cancel")
	}

	if got := DroppedPushes(); got != before {
		t.Fatalf("dropped = %d, want %d (in-flight delivery must not count as dropped)", got, before)
	}
}

// A caller that already went away (cancelled ctx) must not spawn a delivery:
// the push is dropped and counted, fast, without touching the sender.
func TestSendPushBoundedCancelledContextDrops(t *testing.T) {
	before := DroppedPushes()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	called := make(chan struct{}, 1)

	start := time.Now()
	sendPushBounded(ctx, dropProbePush{called: called}, []byte("x"),
		[]model.PushSubscription{{Endpoint: "https://fcm.googleapis.com/fcm/send/cancel-test"}})
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("sendPushBounded with cancelled ctx took %v, want an immediate return", elapsed)
	}

	// The drop path spawns no goroutine, but wait briefly so a regression
	// that delivers asynchronously still fails instead of racing.
	select {
	case <-called:
		t.Fatal("cancelled ctx must drop the push, not deliver it")
	case <-time.After(200 * time.Millisecond):
	}

	if got := DroppedPushes(); got != before+1 {
		t.Fatalf("dropped = %d, want %d", got, before+1)
	}
}
