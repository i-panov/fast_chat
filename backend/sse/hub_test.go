package sse

import (
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestRegisterGetConnection(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	if conn == nil || conn.ID != "c1" {
		t.Fatalf("Register returned %+v", conn)
	}

	if got := h.GetConnection("c1"); got != conn {
		t.Errorf("GetConnection mismatch: %p vs %p", got, conn)
	}
	if got := h.GetConnection("missing"); got != nil {
		t.Errorf("GetConnection missing should return nil, got %p", got)
	}
}

func TestUnregisterRemovesAndClosesChannel(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	h.AuthenticateSession("c1", "u1", "", time.Now().Add(time.Hour))

	h.Unregister("c1", conn)

	if h.GetConnection("c1") != nil {
		t.Error("connection should be removed after Unregister")
	}

	// Stale Unregister from an old handler must not panic or affect a
	// new connection with the same id.
	conn2 := h.Register("c2")
	h.Register("c1") // reconnect replaces c1
	h.Unregister("c1", conn)
	if h.GetConnection("c1") == nil {
		t.Error("stale Unregister must not remove the new connection")
	}
	_ = conn2
}

func TestAuthenticate(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	if err := h.AuthenticateSession("nope", "u1", "", time.Now()); !errors.Is(err, ErrConnectionNotFound) {
		t.Fatalf("expected ErrConnectionNotFound, got %v", err)
	}

	conn := h.Register("c1")
	exp := time.Now().Add(time.Hour)
	if err := h.AuthenticateSession("c1", "u1", "", exp); err != nil {
		t.Fatalf("Authenticate: %v", err)
	}

	if !conn.Authorized || conn.UserID != "u1" || !conn.ExpiresAt.Equal(exp) {
		t.Errorf("connection not populated: %+v", conn)
	}

	// Replaying auth for the same connection must not duplicate the entry.
	if err := h.AuthenticateSession("c1", "u1", "", exp); err != nil {
		t.Fatalf("re-auth: %v", err)
	}
	if len(h.userConns["u1"]) != 1 {
		t.Errorf("duplicate user connection entry: %v", h.userConns["u1"])
	}
}

func TestSendDeliversOnlyToAuthorizedCurrentUsers(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	// Authorized connection.
	a := h.Register("a")
	h.AuthenticateSession("a", "u1", "", time.Now().Add(time.Hour))

	// Unregistered connection (never authenticated).
	b := h.Register("b")

	_ = b

	ev := Event{Event: "message", Data: "hi"}
	h.Send("u1", ev)

	// Receiver must be on a's channel.
	select {
	case got := <-a.Channel:
		if got.Event != "message" || got.Data != "hi" {
			t.Errorf("unexpected event: %+v", got)
		}
	case <-time.After(time.Second):
		t.Fatal("expected event on a's channel")
	}

	// b's channel must be empty.
	select {
	case got := <-b.Channel:
		t.Errorf("unexpected event for b: %+v", got)
	default:
	}
}

func TestSendSkipsExpiredTokens(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	h.AuthenticateSession("c1", "u1", "", time.Now().Add(-time.Minute)) // expired

	h.Send("u1", Event{Event: "m", Data: "x"})

	select {
	case got := <-conn.Channel:
		t.Errorf("expired connection should not receive event, got %+v", got)
	default:
	}
}

func TestSendToUnknownUserIsNoop(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	h.Send("ghost", Event{Event: "m", Data: "x"}) // must not panic
	_ = t
}

func TestLastTyping(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	if _, ok := h.LoadLastTyping("key"); ok {
		t.Fatal("no typing state initially")
	}

	ts := time.Now()
	h.StoreLastTyping("key", ts)

	v, ok := h.LoadLastTyping("key")
	if !ok || v.(time.Time).UnixNano() != ts.UnixNano() {
		t.Errorf("LoadLastTyping = %v, %v", v, ok)
	}
}

func TestCleanupLastTypingRemovesStaleEntries(t *testing.T) {
	const interval = 20 * time.Millisecond
	h := NewHub(interval)
	defer h.Close()

	// Bound the "fresh" entry far into the future relative to any
	// cleanup cutoff so it is guaranteed to survive multiple ticks.
	h.StoreLastTyping("fresh", time.Now().Add(time.Minute))
	h.StoreLastTyping("stale", time.Now().Add(-time.Hour))

	// Wait well past several cleanup intervals so the stale entry is
	// swept while the far-future fresh entry remains.
	time.Sleep(interval * 8)

	if _, ok := h.LoadLastTyping("fresh"); !ok {
		t.Error("fresh typing entry should survive cleanup")
	}
	if _, ok := h.LoadLastTyping("stale"); ok {
		t.Error("stale typing entry should be removed by cleanup")
	}
}

func TestCloseClosesAllChannels(t *testing.T) {
	h := NewHub(time.Hour)

	a := h.Register("a")
	b := h.Register("b")

	h.Close()

	// Both channels must be closed (non-blocking read returns ok=false).
	_, ok := <-a.Channel
	if ok {
		t.Error("a channel should be closed")
	}
	_, ok = <-b.Channel
	if ok {
		t.Error("b channel should be closed")
	}

	// Closing twice must not panic.
	h.Close()
}

func TestRegisterDeduplicatesUserConnsOnReconnect(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	first := h.Register("c1")
	h.AuthenticateSession("c1", "u1", "", time.Now().Add(time.Hour))

	// Reconnect with the same id replaces the old connection.
	second := h.Register("c1")
	h.AuthenticateSession("c1", "u1", "", time.Now().Add(time.Hour))

	if h.GetConnection("c1") != second {
		t.Error("GetConnection should return the new connection")
	}
	if len(h.userConns["u1"]) != 1 {
		t.Errorf("userConns should have a single entry, got %v", h.userConns["u1"])
	}

	// The old channel is closed.
	if _, ok := <-first.Channel; ok {
		t.Error("old connection channel should be closed")
	}
}

func TestCloseSessionClosesOnlyItsConnections(t *testing.T) {
	h := NewHub(time.Minute)
	defer h.Close()

	first := h.Register("c1")
	second := h.Register("c2")
	if err := h.AuthenticateSession("c1", "u1", "s1", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := h.AuthenticateSession("c2", "u1", "s2", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	h.CloseSession("s1")

	select {
	case _, ok := <-first.Channel:
		if ok {
			t.Fatal("first channel must be closed")
		}
	default:
		t.Fatal("first channel must be closed synchronously")
	}
	select {
	case _, ok := <-second.Channel:
		if !ok {
			t.Fatal("second channel must stay open")
		}
	default:
	}
}

func TestAuthenticateSessionBindsSession(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	exp := time.Now().Add(time.Hour)

	if err := h.AuthenticateSession("missing", "u1", "s1", exp); !errors.Is(err, ErrConnectionNotFound) {
		t.Fatalf("expected ErrConnectionNotFound, got %v", err)
	}

	if err := h.AuthenticateSession("c1", "u1", "s1", exp); err != nil {
		t.Fatalf("AuthenticateSession: %v", err)
	}

	conn.Lock()
	authorized := conn.Authorized
	userID := conn.UserID
	sessionID := conn.SessionID
	connExpiry := conn.ExpiresAt
	conn.Unlock()

	if !authorized || userID != "u1" || sessionID != "s1" || !connExpiry.Equal(exp) {
		t.Errorf("connection not populated with the session: %+v", conn)
	}

	// Replaying auth for the same connection must not duplicate the entry.
	if err := h.AuthenticateSession("c1", "u1", "s1", exp); err != nil {
		t.Fatalf("re-auth: %v", err)
	}
	if len(h.userConns["u1"]) != 1 {
		t.Errorf("duplicate user connection entry: %v", h.userConns["u1"])
	}
}

func TestCloseUserSessionsClosesOnlyThatUsersConnections(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	first := h.Register("c1")
	second := h.Register("c2")
	other := h.Register("c3")
	if err := h.AuthenticateSession("c1", "u1", "s1", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := h.AuthenticateSession("c2", "u1", "s2", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err := h.AuthenticateSession("c3", "u2", "s3", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	h.CloseUserSessions("u1")

	for id, conn := range map[string]*Connection{"c1": first, "c2": second} {
		select {
		case _, open := <-conn.Channel:
			if open {
				t.Errorf("%s channel must be closed", id)
			}
		default:
			t.Errorf("%s channel must be closed synchronously", id)
		}
	}

	select {
	case _, open := <-other.Channel:
		if !open {
			t.Fatal("another user's channel must stay open")
		}
	default:
	}
}

func TestCloseSessionIgnoresEmptyAndUnknownIDs(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	if err := h.AuthenticateSession("c1", "u1", "s1", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	h.CloseSession("")
	h.CloseSession("unknown")

	if h.GetConnection("c1") != conn {
		t.Error("connection must survive an empty or unknown session close")
	}

	h.CloseSession("s1")

	if h.GetConnection("c1") != nil {
		t.Error("connection must be removed by CloseSession")
	}
}

func TestUpdateSessionExpiryOnlyAffectsItsSession(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	first := h.Register("c1")
	second := h.Register("c2")
	exp := time.Now().Add(time.Hour)
	if err := h.AuthenticateSession("c1", "u1", "s1", exp); err != nil {
		t.Fatal(err)
	}
	if err := h.AuthenticateSession("c2", "u1", "s2", exp); err != nil {
		t.Fatal(err)
	}

	refreshed := exp.Add(time.Hour)
	h.UpdateSessionExpiry("s1", refreshed)

	first.Lock()
	firstExpiry := first.ExpiresAt
	first.Unlock()

	second.Lock()
	secondExpiry := second.ExpiresAt
	second.Unlock()

	if !firstExpiry.Equal(refreshed) {
		t.Errorf("s1 expiry = %v, want %v", firstExpiry, refreshed)
	}
	if !secondExpiry.Equal(exp) {
		t.Errorf("s2 expiry = %v, want it untouched at %v", secondExpiry, exp)
	}

	// No-op for empty and unknown ids (must not touch any connection).
	h.UpdateSessionExpiry("", exp.Add(-time.Hour))
	h.UpdateSessionExpiry("unknown", exp.Add(-time.Hour))

	first.Lock()
	firstExpiry = first.ExpiresAt
	first.Unlock()

	if !firstExpiry.Equal(refreshed) {
		t.Errorf("empty/unknown session id changed the expiry: %v", firstExpiry)
	}
}

func TestCloseExpiredUnauthenticated(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	stale := h.Register("stale")
	h.Register("fresh")
	h.Register("auth")
	h.AuthenticateSession("auth", "u1", "", time.Now().Add(time.Hour))

	// Age only the stale connection past the auth deadline.
	stale.mu.Lock()
	stale.CreatedAt = time.Now().Add(-hubAuthTimeout - time.Minute)
	stale.mu.Unlock()

	if got := h.CloseExpiredUnauthenticated(time.Now()); got != 1 {
		t.Fatalf("reaped = %d, want 1", got)
	}

	if h.GetConnection("stale") != nil {
		t.Error("stale unauthenticated connection should be reclaimed")
	}

	if h.GetConnection("fresh") == nil || h.GetConnection("auth") == nil {
		t.Error("fresh and authenticated connections must survive the reap")
	}
}

func TestAuthenticateSessionRejectsRebinding(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	exp := time.Now().Add(time.Hour)
	if err := h.AuthenticateSession("c1", "u1", "s1", exp); err != nil {
		t.Fatalf("AuthenticateSession: %v", err)
	}

	// A different user and the same user with another session are both
	// rebindings: accepting either would leak presence from the first bind.
	if err := h.AuthenticateSession("c1", "u2", "s2", exp); !errors.Is(err, ErrConnectionInUse) {
		t.Errorf("rebind to another user = %v, want ErrConnectionInUse", err)
	}
	if err := h.AuthenticateSession("c1", "u1", "s2", exp); !errors.Is(err, ErrConnectionInUse) {
		t.Errorf("rebind to another session = %v, want ErrConnectionInUse", err)
	}

	conn.Lock()
	userID := conn.UserID
	sessionID := conn.SessionID
	conn.Unlock()
	if userID != "u1" || sessionID != "s1" {
		t.Fatalf("binding changed to %s/%s, want u1/s1", userID, sessionID)
	}

	// Replaying the same binding stays idempotent.
	if err := h.AuthenticateSession("c1", "u1", "s1", exp); err != nil {
		t.Fatalf("same-session replay: %v", err)
	}
	if len(h.userConns["u1"]) != 1 || len(h.userConns["u2"]) != 0 {
		t.Errorf("userConns = %v, want only one u1 entry", h.userConns)
	}
}

func TestSendIgnoresStaleUserIndexEntry(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	if err := h.AuthenticateSession("c1", "u2", "s2", time.Now().Add(time.Hour)); err != nil {
		t.Fatalf("AuthenticateSession: %v", err)
	}

	// Simulate a stale index entry pointing at a connection bound to another
	// user: Send must verify the binding instead of trusting the index.
	h.userConns["u1"] = append(h.userConns["u1"], "c1")

	h.Send("u1", Event{Event: "message", Data: "secret"})

	select {
	case got := <-conn.Channel:
		t.Fatalf("event leaked to another user's connection: %+v", got)
	default:
	}
}

func TestBindSessionReportsNewBindingOnce(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	if _, err := h.BindSession("missing", "u1", "s1", time.Now().Add(time.Hour)); !errors.Is(err, ErrConnectionNotFound) {
		t.Fatalf("missing connection = %v, want ErrConnectionNotFound", err)
	}

	conn := h.Register("c1")
	exp := time.Now().Add(time.Hour)
	newBinding, err := h.BindSession("c1", "u1", "s1", exp)
	if err != nil || !newBinding {
		t.Fatalf("first bind = %v/%v, want true/nil", newBinding, err)
	}

	// An expiry race can flip Authorized off for the very same binding; that
	// is still a replay and must only refresh the expiry.
	conn.Lock()
	conn.Authorized = false
	conn.Unlock()

	replayExpiry := exp.Add(time.Minute)
	newBinding, err = h.BindSession("c1", "u1", "s1", replayExpiry)
	if err != nil || newBinding {
		t.Fatalf("replay = %v/%v, want false/nil", newBinding, err)
	}

	conn.Lock()
	authorized := conn.Authorized
	gotExpiry := conn.ExpiresAt
	conn.Unlock()
	if !authorized || !gotExpiry.Equal(replayExpiry) {
		t.Fatalf("replay did not refresh the binding: authorized=%v expiry=%v", authorized, gotExpiry)
	}
	if len(h.userConns["u1"]) != 1 {
		t.Fatalf("userConns = %v, want one entry", h.userConns["u1"])
	}
}

func TestBindSessionRejectsAtCapWithoutEviction(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	exp := time.Now().Add(time.Hour)
	for i := range maxConnectionsPerUser {
		id := fmt.Sprintf("c%d", i)
		h.Register(id)
		if _, err := h.BindSession(id, "u1", fmt.Sprintf("s%d", i), exp); err != nil {
			t.Fatalf("bind %s: %v", id, err)
		}
	}

	h.Register("new")
	if _, err := h.BindSession("new", "u1", "s-new", exp); !errors.Is(err, ErrTooManyConnections) {
		t.Fatalf("bind over cap: err = %v, want ErrTooManyConnections", err)
	}

	if h.GetConnection("c0") == nil {
		t.Error("existing connections must not be evicted")
	}
	if h.GetConnection("new") == nil {
		t.Error("the rejected connection itself stays registered until closed")
	}

	h.mu.RLock()
	userCount := len(h.userConns["u1"])
	h.mu.RUnlock()

	if userCount != maxConnectionsPerUser {
		t.Errorf("user connections = %d, want %d", userCount, maxConnectionsPerUser)
	}
}

func TestBindSessionConcurrentReplaysCreateOneBinding(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()
	h.Register("c1")

	const workers = 8

	var (
		wg    sync.WaitGroup
		count atomic.Int64
		errs  = make(chan error, workers)
	)
	for range workers {
		wg.Go(func() {
			newBinding, err := h.BindSession("c1", "u1", "s1", time.Now().Add(time.Hour))
			if err != nil {
				errs <- err

				return
			}
			if newBinding {
				count.Add(1)
			}
		})
	}
	wg.Wait()
	close(errs)

	for err := range errs {
		t.Errorf("BindSession: %v", err)
	}
	if count.Load() != 1 {
		t.Fatalf("new bindings = %d, want exactly 1", count.Load())
	}
	if len(h.userConns["u1"]) != 1 {
		t.Fatalf("userConns = %v, want one entry", h.userConns["u1"])
	}
}

func TestDropCounterTriggersResyncEvent(t *testing.T) {
	h := NewHub(time.Hour)
	defer h.Close()

	conn := h.Register("c1")
	if err := h.AuthenticateSession("c1", "u1", "s1", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}

	// Fill the channel buffer without a reader.
	for i := range channelBuffer {
		h.Send("u1", Event{Event: "message", Data: i})
	}
	if got := len(conn.Channel); got != channelBuffer {
		t.Fatalf("channel len = %d, want %d", got, channelBuffer)
	}

	// Overflow: these events are silently dropped today; they must be counted.
	const drops = 5
	for i := range drops {
		h.Send("u1", Event{Event: "message", Data: "drop"})
		_ = i
	}
	if got := conn.droppedCount(); got != drops {
		t.Fatalf("droppedCount = %d, want %d", got, drops)
	}

	// Free several slots so the next successful send has room for the
	// resync marker that must follow in the SAME channel (ordering: the
	// marker must not overtake queued events out-of-band).
	for range 10 {
		<-conn.Channel
	}
	h.Send("u1", Event{Event: "message", Data: "after"})

	// Drain everything: exactly one resync event must be present, carrying
	// the drop count. Format contract (backward-compatible: old clients
	// have no "resync" listener and ignore it, see frontend useSse.ts):
	//   Event{Event: "resync", Data: map[string]any{"dropped": uint64(N)}}
	// New clients must treat it as "state was lost, go to /api/sync".
	var (
		seenResync int
		resyncDrop uint64
		rest       int
	)
	for {
		select {
		case evt := <-conn.Channel:
			if evt.Event == ResyncEvent {
				seenResync++
				m, ok := evt.Data.(map[string]any)
				if !ok {
					t.Fatalf("resync Data = %#v, want map[string]any", evt.Data)
				}
				n, ok := m["dropped"].(uint64)
				if !ok {
					t.Fatalf("resync dropped = %#v, want uint64", m["dropped"])
				}
				resyncDrop = n
			} else {
				rest++
			}
		default:
			goto drained
		}
	}
drained:
	if seenResync != 1 {
		t.Fatalf("resync events = %d, want exactly 1", seenResync)
	}
	if resyncDrop != drops {
		t.Fatalf("resync dropped = %d, want %d", resyncDrop, drops)
	}
	if rest == 0 {
		t.Fatal("queued events must still be delivered alongside resync")
	}
	if got := conn.droppedCount(); got != 0 {
		t.Fatalf("droppedCount after resync = %d, want 0 (one-shot)", got)
	}

	// One-shot: further successful sends without drops produce no resync.
	h.Send("u1", Event{Event: "message", Data: "next"})
	select {
	case evt := <-conn.Channel:
		if evt.Event == ResyncEvent {
			t.Fatal("unexpected second resync without new drops")
		}
	case <-time.After(time.Second):
		t.Fatal("expected the next event on the channel")
	}
	select {
	case evt := <-conn.Channel:
		t.Fatalf("unexpected extra event: %+v", evt)
	default:
	}
}

func TestSessionConnectionIndex(t *testing.T) {
	h := NewHub(time.Minute)
	t.Cleanup(h.Close)

	h.Register("c1")
	h.Register("c2")
	if _, err := h.BindSession("c1", "u1", "s1", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := h.BindSession("c2", "u1", "s1", time.Now().Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if got := len(h.sessionConnectionIDs("s1")); got != 2 {
		t.Fatalf("session index = %d, want 2", got)
	}

	h.CloseSession("s1")
	if got := len(h.sessionConnectionIDs("s1")); got != 0 {
		t.Fatalf("session index after close = %d, want 0", got)
	}
}
