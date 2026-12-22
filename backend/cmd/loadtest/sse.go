package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	sseSetupTimeout       = 20 * time.Second
	sseScannerBufferSize  = 1 << 20
	sseTrackerMaxEntries  = 5_000
	sseTrackerTTL         = 2 * time.Minute
	sseTrackerCompaction  = 1024
	sseConnectionsPerUser = 8
)

type sseTrackerEntry struct {
	id     string
	sentAt time.Time
}

type sseTracker struct {
	mu         sync.Mutex
	sent       map[string]time.Time
	order      []sseTrackerEntry
	head       int
	maxEntries int
	ttl        time.Duration
}

func newSSETracker() *sseTracker {
	return newSSETrackerWithLimits(sseTrackerMaxEntries, sseTrackerTTL)
}

func newSSETrackerWithLimits(maxEntries int, ttl time.Duration) *sseTracker {
	return &sseTracker{
		sent:       make(map[string]time.Time),
		maxEntries: maxEntries,
		ttl:        ttl,
	}
}

func (t *sseTracker) markSent(messageID string) {
	now := time.Now()
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sent[messageID] = now
	t.order = append(t.order, sseTrackerEntry{id: messageID, sentAt: now})
	t.pruneLocked(now)
}

func (t *sseTracker) pruneLocked(now time.Time) {
	for t.head < len(t.order) {
		entry := t.order[t.head]
		expired := now.Sub(entry.sentAt) > t.ttl
		overflow := len(t.sent) > t.maxEntries
		if !expired && !overflow {
			break
		}
		if current, ok := t.sent[entry.id]; ok && current.Equal(entry.sentAt) {
			delete(t.sent, entry.id)
		}
		t.head++
	}
	if t.head == len(t.order) {
		t.order = t.order[:0]
		t.head = 0
		return
	}
	if t.head > sseTrackerCompaction && t.head*2 > len(t.order) {
		t.order = append([]sseTrackerEntry(nil), t.order[t.head:]...)
		t.head = 0
	}
}

func (t *sseTracker) forget(messageID string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.sent, messageID)
}

func (t *sseTracker) latency(messageID string) (time.Duration, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	sentAt, ok := t.sent[messageID]
	if !ok {
		return 0, false
	}
	return time.Since(sentAt), true
}

type sseStream struct {
	body io.ReadCloser
}

type sseMessagePayload struct {
	ID     string `json:"id"`
	ChatID string `json:"chatId"`
}

func statusFromError(err error) int {
	if statusErr, ok := errors.AsType[*httpStatusError](err); ok {
		return statusErr.StatusCode
	}
	return 0
}

func newSSEClient() *http.Client {
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          2048,
		MaxIdleConnsPerHost:   2048,
		IdleConnTimeout:       90 * time.Second,
		ResponseHeaderTimeout: 15 * time.Second,
		DisableCompression:    true,
	}
	return &http.Client{Transport: transport, Timeout: 0}
}

func openSSE(
	ctx context.Context,
	client *apiClient,
	sseClient *http.Client,
	token, connectionID, clientIP string,
) (*sseStream, error) {

	path := "/api/events?connectionId=" + url.QueryEscape(connectionID)
	req, err := client.buildRequest(ctx, http.MethodGet, path, "", clientIP, nil, "")
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "text/event-stream")
	//nolint:bodyclose // body ownership transfers to sseStream and is closed by readSSE.
	resp, err := sseClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("open SSE: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 2048))
		closeBody(resp.Body)
		body := ""
		if readErr == nil {
			body = string(data)
		}
		return nil, &httpStatusError{StatusCode: resp.StatusCode, Body: body}
	}
	authResp, authErr := client.requestJSON(
		ctx, http.MethodPost, "/api/auth/sse-auth", "", clientIP,
		sseAuthRequest{ConnectionID: connectionID, Token: token},
	)
	if authErr != nil {
		closeBody(resp.Body)
		return nil, authErr
	}
	if statusErr := expectStatus(authResp, http.StatusOK); statusErr != nil {
		closeBody(resp.Body)
		return nil, statusErr
	}
	return &sseStream{body: resp.Body}, nil
}

type sseAuthRequest struct {
	ConnectionID string `json:"connectionId"`
	Token        string `json:"token"`
}

func readSSE(ctx context.Context, body io.ReadCloser, onEvent func(name string, data []byte)) error {
	var closeOnce sync.Once
	closeStream := func() {
		closeOnce.Do(func() {
			closeBody(body)
		})
	}
	defer closeStream()
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
			closeStream()
		case <-done:
		}
	}()
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 16*1024), sseScannerBufferSize)
	eventName := ""
	var dataLines []string
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if len(dataLines) > 0 {
				onEvent(eventName, []byte(strings.Join(dataLines, "\n")))
			}
			eventName = ""
			dataLines = dataLines[:0]
			continue
		}
		switch {
		case strings.HasPrefix(line, "event:"):
			eventName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
		case strings.HasPrefix(line, "data:"):
			dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
		}
	}
	if ctx.Err() != nil {
		return nil
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("read SSE: %w", err)
	}
	return nil
}

func runSSEScenario(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
) error {

	requiredUsers := (opts.VUs + sseConnectionsPerUser - 1) / sseConnectionsPerUser
	if opts.VUs > sseConnectionsPerUser*len(fixtures.Users) {
		return fmt.Errorf(
			"%w: sse scenario requires at least %d fixture users (%d streams per user)",
			errInvalidOptions, requiredUsers, sseConnectionsPerUser,
		)
	}
	sseClient := newSSEClient()
	tracker := newSSETracker()
	runID := runIDFromTime()
	scenarioCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	setupStarted := time.Now()
	var subscribers sync.WaitGroup
	ready := make(chan struct{}, opts.VUs)
	for worker := range opts.VUs {
		delay := time.Duration(0)
		if opts.Ramp > 0 {
			delay = opts.Ramp * time.Duration(worker) / time.Duration(opts.VUs)
		}
		subscribers.Add(1)
		go func(workerIdx int, startDelay time.Duration) {
			defer subscribers.Done()
			if !sleepContext(scenarioCtx, startDelay) {
				return
			}
			runSSESubscriber(scenarioCtx, opts, fixtures, client, sseClient, stats, tracker, runID, workerIdx, ready)
		}(worker, delay)
	}
	waitForSubscribers(scenarioCtx, ready, opts.VUs, sseSetupTimeout+opts.Ramp)
	stats.setSSESetupDuration(time.Since(setupStarted))
	activeStarted := time.Now()
	senderStopCtx, cancelSenders := context.WithTimeout(scenarioCtx, opts.Duration)
	defer cancelSenders()
	var senders sync.WaitGroup
	for senderIdx := range opts.Senders {
		senders.Add(1)
		go func(idx int) {
			defer senders.Done()
			runSSESender(scenarioCtx, senderStopCtx, opts, fixtures, client, stats, tracker, runID, idx)
		}(senderIdx)
	}
	senders.Wait()
	activeDuration := time.Since(activeStarted)
	cancel()
	subscribers.Wait()
	stats.setMeasuredDuration(activeDuration)
	return nil
}

func waitForSubscribers(ctx context.Context, ready <-chan struct{}, count int, timeout time.Duration) {
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	for range count {
		select {
		case <-ready:
		case <-ctx.Done():
			return
		case <-timer.C:
			return
		}
	}
}

func runSSESubscriber(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	sseClient *http.Client,
	stats *statsCollector,
	tracker *sseTracker,
	runID string,
	worker int,
	ready chan<- struct{},
) {

	stats.sseSubscriber()
	userIdx := (worker / sseConnectionsPerUser) % len(fixtures.Users)
	user := &fixtures.Users[userIdx]
	connectionID := fmt.Sprintf("lt-%s-%d", runID, worker)
	clientIP := ""
	if opts.SpoofIP {
		clientIP = syntheticIP(worker)
	}
	started := time.Now()
	stream, err := openSSE(ctx, client, sseClient, user.Token, connectionID, clientIP)
	elapsed := time.Since(started)
	if err != nil {
		stats.record("sse_connect", statusFromError(err), elapsed, 0)
		stats.sseConnectFailed()
		ready <- struct{}{}
		return
	}
	stats.record("sse_connect", http.StatusOK, elapsed, 0)
	stats.sseConnected()
	ready <- struct{}{}
	err = readSSE(ctx, stream.body, func(name string, data []byte) {
		handleSSEEvent(name, data, tracker, stats)
	})
	if err != nil {
		stats.record("sse_stream", 0, 0, 0)
	}
}

func handleSSEEvent(name string, data []byte, tracker *sseTracker, stats *statsCollector) {
	stats.sseEvent()
	switch name {
	case "new_message":
		var message sseMessagePayload
		if err := json.Unmarshal(data, &message); err != nil || message.ID == "" {
			stats.sseNewMessage(false, 0)
			return
		}
		latency, matched := tracker.latency(message.ID)
		stats.sseNewMessage(matched, latency)
	case "resync":
		stats.sseResync()
	}
}

func runSSESender(
	requestCtx, stopCtx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
	tracker *sseTracker,
	runID string,
	senderIdx int,
) {

	user := &fixtures.Users[senderIdx%len(fixtures.Users)]
	clientIP := ""
	if opts.SpoofIP {
		clientIP = syntheticIP(2000 + senderIdx)
	}
	var sequence atomic.Uint64
	for {
		select {
		case <-stopCtx.Done():
			return
		default:
		}
		seq := sequence.Add(1)
		messageID := fmt.Sprintf("lt-%s-s%d-%d", runID, senderIdx, seq)
		tracker.markSent(messageID)
		//nolint:gosec // seq is bounded by scenario duration.
		text := buildLoadText(opts.MessageBytes, senderIdx, int(seq))
		started := time.Now()
		_, resp, err := client.sendMessage(requestCtx, user.Token, clientIP, fixtures.HotChatID, messageID, text)
		recordResponse(stats, "send_message", started, resp, err)
		if err != nil {
			tracker.forget(messageID)
		} else {
			stats.sseMessageSent()
		}
		if !sleepContext(stopCtx, opts.Think) {
			return
		}
	}
}

func sleepContext(ctx context.Context, delay time.Duration) bool {
	if delay <= 0 {
		select {
		case <-ctx.Done():
			return false
		default:
			return true
		}
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func buildLoadText(bytes, worker, sequence int) string {
	header := fmt.Sprintf("lt w%d s%d ", worker, sequence)
	if len(header) >= bytes {
		return header[:bytes]
	}
	return header + strings.Repeat("x", bytes-len(header))
}
