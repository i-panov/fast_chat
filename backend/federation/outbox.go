package federation

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"fast_chat/model"
)

// Outbox is the durable queue of the operations waiting to be delivered to a
// peer. It is implemented by the store; the federation package only needs
// the four operations below.
type Outbox interface {
	EnqueueFederationOp(ctx context.Context, op *model.FederationOp) error
	DueFederationOps(ctx context.Context, limit int) ([]*model.FederationOp, error)
	DeleteFederationOp(ctx context.Context, id string) error
	RescheduleFederationOp(ctx context.Context, id string, attempts int, nextAttemptAt time.Time, lastError string) error
}

// DeadLetterStore keeps dropped operations across restarts. The client
// asserts it on the outbox, so a queue that only lives in memory (tests, the
// one-shot tools) keeps compiling and working.
type DeadLetterStore interface {
	AddFederationDeadLetter(ctx context.Context, letter *model.FederationDeadLetter) error
}

const (
	// outboxBatchSize bounds how many operations are sent per tick.
	outboxBatchSize = 32
	// outboxBaseDelay is the delay after the first failure. Every further
	// failure doubles it, up to outboxMaxDelay.
	outboxBaseDelay = 5 * time.Second
	// outboxMaxDelay caps the backoff: a peer that stays down must not turn
	// into a busy loop.
	outboxMaxDelay = 5 * time.Minute
	// outboxMaxAttempts bounds how long one operation may block the queue of
	// its peer. A peer that is down for hours must not freeze the queue
	// forever: the operation is dropped with a loud log after that many
	// attempts, and the queue moves on. The limit is high enough to survive a
	// long outage (with the capped backoff it is about four hours).
	outboxMaxAttempts = 50
	// outboxMissingAttempts is the shorter leash of an operation the peer
	// answers with 404. The answer usually means the resource will never
	// appear there (a message deleted before a member server joined, an
	// endpoint an older peer does not have), and such an operation must not
	// hold the queue of its peer for the whole attempt budget. The retries it
	// still gets cover the one case where the resource is on its way: the
	// peer learns of a missing chat through its own catch-up, which runs
	// every 30 seconds, and the delays before these attempts add up to more
	// than twice that.
	outboxMissingAttempts = 5
	// maxDeadLetters bounds the in-memory dead-letter queue: dropped
	// operations stay inspectable, but a peer that is gone for good must
	// not grow memory without bound.
	maxDeadLetters = 1000
)

// DeadLetter is an operation the outbox gave up on, kept for manual
// inspection instead of vanishing into a log line.
type DeadLetter struct {
	Op        model.FederationOp
	Reason    string
	DroppedAt time.Time
}

// outboxAttemptLimit returns how many attempts an operation gets for the
// failure err before it is dropped: a few for a resource the peer does not
// have, the full budget for a peer that cannot be reached.
func outboxAttemptLimit(err error) int {
	var statusErr *StatusError
	if errors.As(err, &statusErr) && statusErr.Status == http.StatusNotFound {
		return outboxMissingAttempts
	}

	return outboxMaxAttempts
}

// outboxDelay returns the delay before the next attempt of an operation that
// failed `attempts` times.
func outboxDelay(attempts int) time.Duration {
	if attempts < 1 {
		attempts = 1
	}

	delay := outboxBaseDelay
	for range attempts - 1 {
		delay *= 2
		if delay >= outboxMaxDelay {
			return outboxMaxDelay
		}
	}

	if delay > outboxMaxDelay {
		return outboxMaxDelay
	}

	return delay
}

// SetOutbox attaches the durable queue to the client. Without it the client
// falls back to sending the operations in the background, which is what the
// tests and the one-shot tools use.
//
// Call it once, before RunOutbox and before any traffic starts: the field is
// read without a lock by enqueue.
func (c *Client) SetOutbox(outbox Outbox) {
	c.outbox = outbox
}

// enqueue puts an operation into the durable queue. The operation is not sent
// inline: the caller answers the local user immediately, and the worker
// delivers the operation to the peer with retries.
func (c *Client) enqueue(ctx context.Context, remoteServer, method, path string, body any) {
	if remoteServer == "" {
		return
	}

	bodyBytes, err := marshalBody(body)
	if err != nil {
		slog.Error("federation operation could not be encoded", "method", method, "path", path, "err", err)
		c.deadLetter(ctx, &model.FederationOp{RemoteServer: remoteServer, Method: method, Path: path},
			"marshal failed: "+err.Error())
		return
	}

	if c.outbox != nil {
		op := &model.FederationOp{
			RemoteServer: remoteServer,
			Method:       method,
			Path:         path,
			Body:         string(bodyBytes),
		}

		if err := c.outbox.EnqueueFederationOp(ctx, op); err != nil {
			slog.Error("federation operation could not be queued", "method", method, "path", path, "err", err)
			// The local user already got success: the loss must at least stay
			// inspectable instead of vanishing into a log line.
			c.deadLetter(ctx, op, "enqueue failed: "+err.Error())

			return
		}

		// The worker picks the operation up right away instead of waiting for
		// the next tick: a message that reaches the peer in five seconds looks
		// like a broken chat.
		select {
		case c.wake <- struct{}{}:
		default:
		}

		return
	}

	c.background(ctx, remoteServer, path, method, body)
}

// EnqueueRaw queues an already serialized operation. It is the replay path of
// the dead-letter queue: the body of a stored operation is a JSON document, and
// marshaling it again would wrap it in a string.
func (c *Client) EnqueueRaw(ctx context.Context, remoteServer, method, path string, body []byte) {
	if remoteServer == "" {
		return
	}

	if c.outbox == nil {
		slog.Error("federation replay needs the outbox", "method", method, "path", path)
		return
	}

	op := &model.FederationOp{
		RemoteServer: remoteServer,
		Method:       method,
		Path:         path,
		Body:         string(body),
	}

	if err := c.outbox.EnqueueFederationOp(ctx, op); err != nil {
		slog.Error("federation replay could not be queued", "method", method, "path", path, "err", err)
		c.deadLetter(ctx, op, "replay enqueue failed: "+err.Error())

		return
	}

	select {
	case c.wake <- struct{}{}:
	default:
	}
}

func marshalBody(body any) ([]byte, error) {
	if body == nil {
		return nil, nil
	}

	return json.Marshal(body)
}

// RunOutbox delivers the queued operations to their peers. It runs until the
// context is cancelled.
//
// The order of the operations of one peer is preserved: the store only hands
// out the operations whose predecessors are already delivered, and a failure
// stops the queue of that peer for the rest of the drain. Peers drain in
// parallel, so one unreachable peer does not delay the others.
//
// Run it exactly once per client: there is no lease, so a second worker would
// deliver the same operations twice.
func (c *Client) RunOutbox(ctx context.Context, interval time.Duration) {
	if c.outbox == nil {
		return
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-c.wake:
			c.dispatchOutbox(ctx)
		case <-ticker.C:
			c.dispatchOutbox(ctx)
		}
	}
}

// dispatchOutbox starts one drain per idle peer and returns a WaitGroup that
// tracks them; RunOutbox does not wait so a slow peer cannot delay the next
// tick for the others. drainOutbox waits for tests and synchronous callers.
func (c *Client) dispatchOutbox(ctx context.Context) *sync.WaitGroup {
	ops, err := c.outbox.DueFederationOps(ctx, outboxBatchSize)
	if err != nil {
		slog.Error("federation outbox could not be read", "err", err)
		return nil
	}

	byPeer := make(map[string][]*model.FederationOp)
	for _, op := range ops {
		byPeer[op.RemoteServer] = append(byPeer[op.RemoteServer], op)
	}

	wg := &sync.WaitGroup{}
	for peer, peerOps := range byPeer {
		c.peerDrainMu.Lock()
		if c.peerDraining == nil {
			c.peerDraining = make(map[string]bool)
		}
		if c.peerDraining[peer] {
			c.peerDrainMu.Unlock()
			continue
		}
		c.peerDraining[peer] = true
		c.peerDrainMu.Unlock()

		wg.Add(1)
		go func(peer string, peerOps []*model.FederationOp) {
			defer wg.Done()
			defer func() {
				c.peerDrainMu.Lock()
				delete(c.peerDraining, peer)
				c.peerDrainMu.Unlock()
			}()
			c.drainPeer(ctx, peer, peerOps)
		}(peer, peerOps)
	}
	return wg
}

func (c *Client) drainOutbox(ctx context.Context) {
	if wg := c.dispatchOutbox(ctx); wg != nil {
		wg.Wait()
	}
}

// drainPeer delivers the operations of one peer in order. The first failure
// stops the queue of that peer: the operations behind it would arrive out of
// order, and the store keeps the same order across ticks.
func (c *Client) drainPeer(ctx context.Context, peer string, ops []*model.FederationOp) {
	for _, op := range ops {
		err := c.deliverOp(ctx, op)
		var statusErr *StatusError
		if errors.As(err, &statusErr) && statusErr.Status == http.StatusNotFound && op.Method == http.MethodDelete {
			// DELETE is idempotent: a resource that is already gone is the
			// desired postcondition, not a permanent failure to dead-letter.
			err = nil
		}
		if err == nil {
			if delErr := c.outbox.DeleteFederationOp(ctx, op.ID); delErr != nil {
				slog.Error("federation operation could not be removed from the queue", "opID", op.ID, "err", delErr)
			}

			continue
		}

		// A rejection that will repeat (the peer refuses the operation for
		// good) must not be retried forever: with the per-peer order of the
		// outbox it would block every later operation of that peer. The
		// operation is moved to the dead-letter queue with a loud log, and
		// the queue moves on.
		if IsPermanentError(err) {
			slog.Error("federation operation was rejected permanently, moving it to the dead-letter queue",
				"opID", op.ID, "peer", op.RemoteServer, "method", op.Method, "path", op.Path, "err", err)
			c.drop(ctx, op, err.Error())

			continue
		}

		attempts := op.Attempts + 1

		// The operation has blocked the queue of its peer long enough. It is
		// moved to the dead-letter queue with a loud log, so the queue of
		// the peer moves on and the loss stays visible and inspectable.
		if attempts >= outboxAttemptLimit(err) {
			slog.Error("federation operation gave up after too many attempts, moving it to the dead-letter queue",
				"opID", op.ID, "peer", op.RemoteServer, "method", op.Method, "path", op.Path, "attempts", attempts, "err", err)
			c.drop(ctx, op, err.Error())

			continue
		}

		delay := outboxDelay(attempts)

		if reschedErr := c.outbox.RescheduleFederationOp(ctx, op.ID, attempts, time.Now().UTC().Add(delay), err.Error()); reschedErr != nil {
			slog.Error("federation operation could not be rescheduled", "opID", op.ID, "err", reschedErr)
		}

		slog.Info("federation operation failed, will retry", "opID", op.ID, "peer", peer, "attempts", attempts, "err", err)

		return
	}
}

// drop moves an operation to the dead-letter queue and removes it from the
// outbox, so the queue of its peer moves on.
func (c *Client) drop(ctx context.Context, op *model.FederationOp, reason string) {
	c.deadLetter(ctx, op, reason)

	if err := c.outbox.DeleteFederationOp(ctx, op.ID); err != nil {
		slog.Error("federation operation could not be removed from the queue", "opID", op.ID, "err", err)
	}
}

// deliverOp sends a queued operation to its peer.
func (c *Client) deliverOp(ctx context.Context, op *model.FederationOp) error {
	url := c.URL(op.RemoteServer, op.Path)

	var body any
	if op.Body != "" {
		body = json.RawMessage(op.Body)
	}

	_, err := c.Request(ctx, op.Method, url, body)

	return err
}

// deadLetter preserves a dropped operation for manual inspection. The
// in-memory queue is bounded: beyond maxDeadLetters the oldest entry is
// evicted first and counted, so a permanently unreachable peer cannot grow
// memory without bound.
//
// When the outbox can store the row, the operation is persisted too: the
// in-memory copy is gone on restart, and a dropped operation must stay
// replayable after one.
func (c *Client) deadLetter(ctx context.Context, op *model.FederationOp, reason string) {
	droppedAt := time.Now().UTC()

	c.dlqMu.Lock()

	if len(c.deadLetters) >= maxDeadLetters {
		c.deadLetters = append(c.deadLetters[:0], c.deadLetters[1:]...)
		c.dlqDropped++
	}

	c.deadLetters = append(c.deadLetters, DeadLetter{
		Op:        *op,
		Reason:    reason,
		DroppedAt: droppedAt,
	})
	c.dlqMu.Unlock()

	persist, ok := c.outbox.(DeadLetterStore)
	if !ok {
		return
	}

	letter := &model.FederationDeadLetter{
		RemoteServer: op.RemoteServer,
		Method:       op.Method,
		Path:         op.Path,
		Body:         op.Body,
		Attempts:     op.Attempts,
		Reason:       reason,
		LastError:    op.LastError,
		CreatedAt:    op.CreatedAt,
		DroppedAt:    droppedAt,
	}
	if err := persist.AddFederationDeadLetter(ctx, letter); err != nil {
		slog.Error("federation dead letter could not be stored", "opID", op.ID, "err", err)
	}
}

// DeadLetters returns a copy of the operations the outbox gave up on.
func (c *Client) DeadLetters() []DeadLetter {
	c.dlqMu.Lock()
	defer c.dlqMu.Unlock()

	return append([]DeadLetter(nil), c.deadLetters...)
}

// DeadLetterDropped counts the dead letters evicted by the bound.
func (c *Client) DeadLetterDropped() int {
	c.dlqMu.Lock()
	defer c.dlqMu.Unlock()

	return c.dlqDropped
}
