package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"fast_chat/config"
	"fast_chat/service"
)

func TestSummarizeLatencies(t *testing.T) {
	t.Parallel()
	stats := summarizeLatencies([]time.Duration{
		10 * time.Millisecond,
		20 * time.Millisecond,
		30 * time.Millisecond,
		40 * time.Millisecond,
		50 * time.Millisecond,
	})
	if stats.Samples != 5 {
		t.Fatalf("samples = %d, want 5", stats.Samples)
	}
	if stats.P50Ms != 30 || stats.P95Ms != 50 || stats.P99Ms != 50 {
		t.Fatalf("percentiles = %+v", stats)
	}
	if stats.MinMs != 10 || stats.MaxMs != 50 || stats.MeanMs != 30 {
		t.Fatalf("summary = %+v", stats)
	}
}

func TestParseProcStat(t *testing.T) {
	t.Parallel()
	fields := make([]string, 22)
	for idx := range fields {
		fields[idx] = "0"
	}
	fields[0] = "S"
	fields[11] = "20"
	fields[12] = "10"
	fields[21] = "5"
	line := "1234 (comm with ) paren) " + strings.Join(fields, " ")
	parsed, ok := parseProcStat(line)
	if !ok {
		t.Fatal("parseProcStat failed")
	}
	if parsed.cpuTicks != 30 {
		t.Fatalf("cpuTicks = %d, want 30", parsed.cpuTicks)
	}
	wantRSS := int64(5 * os.Getpagesize())
	if parsed.rssBytes != wantRSS {
		t.Fatalf("rssBytes = %d, want %d", parsed.rssBytes, wantRSS)
	}
}

func TestReadSSEParsesEvents(t *testing.T) {
	t.Parallel()
	reader, writer := io.Pipe()
	go func() {
		io.WriteString(writer, "event: connected\ndata: {\"status\":\"ok\"}\n\n"+
			"event: new_message\ndata: {\"id\":\"m1\"}\n\n")
		_ = writer.Close()
	}()
	type event struct {
		name string
		data string
	}
	var events []event
	err := readSSE(context.Background(), reader, func(name string, data []byte) {
		events = append(events, event{name: name, data: string(data)})
	})
	if err != nil {
		t.Fatalf("readSSE: %v", err)
	}
	if len(events) != 2 || events[1].name != "new_message" || events[1].data != `{"id":"m1"}` {
		t.Fatalf("events = %+v", events)
	}
}

type countingCloser struct {
	reader io.Reader
	closes atomic.Int32
}

func (c *countingCloser) Read(buffer []byte) (int, error) {
	return c.reader.Read(buffer)
}

func (c *countingCloser) Close() error {
	c.closes.Add(1)
	return nil
}

func TestReadSSEClosesBodyOnce(t *testing.T) {
	t.Parallel()
	body := &countingCloser{reader: strings.NewReader("event: ping\ndata: {}\n\n")}
	var received []string
	err := readSSE(context.Background(), body, func(name string, _ []byte) {
		received = append(received, name)
	})
	if err != nil {
		t.Fatalf("readSSE: %v", err)
	}
	if len(received) != 1 || received[0] != "ping" {
		t.Fatalf("events = %v", received)
	}
	if body.closes.Load() != 1 {
		t.Fatalf("closes = %d, want 1", body.closes.Load())
	}
}

func testFixtures(baseURL string) *fixtureFile {
	return &fixtureFile{
		Version:   fixtureSchemaVersion,
		BaseURL:   baseURL,
		Prefix:    "lt",
		HotChatID: "chat-1",
		Chats: []fixtureChat{{
			ID:            "chat-1",
			Type:          chatTypeGroup,
			MemberIndices: []int{0, 1},
			MessageIDs:    []string{"m1"},
		}},
		Users: []fixtureUser{
			{Index: 0, UserID: "u1", Token: "tok1", ChatIDs: []string{"chat-1"}},
			{Index: 1, UserID: "u2", Token: "tok2", ChatIDs: []string{"chat-1"}},
		},
	}
}

func testRunOptions(scenario string) runOptions {
	return runOptions{
		Scenario:     scenario,
		VUs:          2,
		Duration:     120 * time.Millisecond,
		Think:        time.Millisecond,
		Senders:      1,
		FileSize:     defaultFileSize,
		MessageBytes: defaultMessageBytes,
		Timeout:      2 * time.Second,
		SpoofIP:      false,
	}
}

func TestRunScenarioReadAgainstMock(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/config":
			_, _ = w.Write([]byte(`{"version":"test"}`))
		case r.URL.Path == "/api/users/me":
			_, _ = w.Write([]byte(`{"id":"u1"}`))
		case r.URL.Path == "/api/chats":
			_, _ = w.Write([]byte(`{"chats":[{"id":"chat-1"}]}`))
		case strings.HasPrefix(r.URL.Path, "/api/chats/chat-1/messages"):
			_, _ = w.Write([]byte(`{"messages":[],"nextCursor":""}`))
		case r.URL.Path == "/api/sync":
			_, _ = w.Write([]byte(`{"chats":[],"serverNow":"2026-01-01T00:00:00Z"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	opts := testRunOptions(scenarioRead)
	report, err := runScenario(context.Background(), &opts, testFixtures(server.URL))
	if err != nil {
		t.Fatalf("runScenario: %v", err)
	}
	if report.TotalRequests == 0 {
		t.Fatal("no requests recorded")
	}
	if report.NetworkErrors != 0 {
		t.Fatalf("network errors = %d, want 0", report.NetworkErrors)
	}
	for name, endpoint := range report.Endpoints {
		if endpoint.Statuses["200"] == 0 {
			t.Fatalf("endpoint %s has no 200 traffic: %+v", name, endpoint)
		}
		for status := range endpoint.Statuses {
			if status != "200" {
				t.Fatalf("endpoint %s returned %s: %+v", name, status, endpoint)
			}
		}
		if endpoint.Bytes == 0 {
			t.Fatalf("endpoint %s recorded zero response bytes", name)
		}
	}
	list := report.Endpoints["list_messages"]
	if list == nil || list.Requests == 0 {
		t.Fatalf("list_messages missing in %+v", report.Endpoints)
	}
}

func TestClientPreservesStatusAndBytes(t *testing.T) {
	t.Parallel()
	var status atomic.Int32
	status.Store(http.StatusCreated)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(int(status.Load()))
		_, _ = w.Write([]byte(`{"chat":{"id":"chat-1"},"message":{"id":"m1"},"chats":[]}`))
	}))
	defer server.Close()
	client := newAPIClient(server.URL, time.Second)
	id, resp, err := client.sendMessage(context.Background(), "tok", "", "chat-1", "m1", "hello")
	if err != nil {
		t.Fatalf("sendMessage: %v", err)
	}
	if id != "m1" || resp == nil || resp.Status != http.StatusCreated || len(resp.Body) == 0 {
		t.Fatalf("sendMessage result id=%q resp=%+v", id, resp)
	}
	status.Store(http.StatusOK)
	chatResp, err := client.listChats(context.Background(), "tok", "")
	if err != nil {
		t.Fatalf("listChats: %v", err)
	}
	if chatResp == nil || chatResp.Status != http.StatusOK || len(chatResp.Body) == 0 {
		t.Fatalf("listChats resp=%+v", chatResp)
	}
}

func TestSeedAgainstMock(t *testing.T) {
	t.Parallel()
	var userCounter atomic.Int64
	var chatCounter atomic.Int64
	var messageCounter atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/auth/send-code":
			_, _ = w.Write([]byte(`{"status":"sent","debugCode":"123456"}`))
		case r.URL.Path == "/api/auth/verify-code":
			_, _ = w.Write([]byte(`{"isNew":true,"setupToken":"setup"}`))
		case r.URL.Path == "/api/auth/complete-registration":
			var req registrationRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			if _, ok := service.NormalizeUsername(req.Username); !ok || strings.HasSuffix(req.Username, "_bot") {
				http.Error(w, "invalid username", http.StatusBadRequest)
				return
			}
			id := userCounter.Add(1)
			_, _ = w.Write([]byte(`{"user":{"id":"id-` + strconv.FormatInt(id, 10) + `"},"token":"tok-` + strconv.FormatInt(id, 10) + `"}`))
		case r.URL.Path == "/api/chats":
			id := chatCounter.Add(1)
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"chat":{"id":"chat-` + strconv.FormatInt(id, 10) + `"}}`))
		case strings.HasPrefix(r.URL.Path, "/api/chats/") && strings.HasSuffix(r.URL.Path, "/messages"):
			id := messageCounter.Add(1)
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"message":{"id":"msg-` + strconv.FormatInt(id, 10) + `"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	outPath := filepath.Join(t.TempDir(), "fixtures.json")
	fixtures, err := runSeed(context.Background(), &seedOptions{
		BaseURL:         server.URL,
		Prefix:          "lt",
		OutPath:         outPath,
		Users:           4,
		Chats:           2,
		MessagesPerChat: 2,
		MessageBytes:    20,
		Concurrency:     2,
	})
	if err != nil {
		t.Fatalf("runSeed: %v", err)
	}
	if len(fixtures.Users) != 4 || len(fixtures.Chats) != 3 {
		t.Fatalf("unexpected fixtures: %d users, %d chats", len(fixtures.Users), len(fixtures.Chats))
	}
	if messageCounter.Load() != 4 {
		t.Fatalf("messages seeded = %d, want 4", messageCounter.Load())
	}
	if len(fixtures.Chats[0].MessageIDs) != 0 {
		t.Fatalf("hot chat unexpectedly received seed messages: %d", len(fixtures.Chats[0].MessageIDs))
	}
	if len(fixtures.Chats[1].MessageIDs) != 2 || len(fixtures.Chats[2].MessageIDs) != 2 {
		t.Fatalf("regular chats seeded wrong: %d, %d", len(fixtures.Chats[1].MessageIDs), len(fixtures.Chats[2].MessageIDs))
	}
	loaded, err := loadFixtures(outPath)
	if err != nil {
		t.Fatalf("loadFixtures: %v", err)
	}
	if loaded.HotChatID == "" || len(loaded.Users) != 4 {
		t.Fatalf("loaded fixtures incomplete: %+v", loaded)
	}
}

func TestSeedUsernameRules(t *testing.T) {
	t.Parallel()
	prefixes := []string{"lt", "loadtest", "a_b", "LT", "  lt  "}
	for _, raw := range prefixes {
		prefix, err := normalizeSeedPrefix(raw)
		if err != nil {
			t.Fatalf("normalizeSeedPrefix(%q): %v", raw, err)
		}
		for index := range 1000 {
			username := fixtureUsername(prefix, index)
			if _, ok := service.NormalizeUsername(username); !ok {
				t.Fatalf("username %q rejected by NormalizeUsername", username)
			}
			if !validLoadtestUsername(username) {
				t.Fatalf("username %q rejected by local validator", username)
			}
			if strings.HasSuffix(username, "_bot") {
				t.Fatalf("username %q collides with bot suffix", username)
			}
		}
	}
	for _, bad := range []string{"", "-bad", "bad-", "bad prefix", "bad__name", "trailing_", "bad/name"} {
		if _, err := normalizeSeedPrefix(bad); err == nil {
			t.Fatalf("normalizeSeedPrefix(%q) unexpectedly succeeded", bad)
		}
	}
}

func TestSSEEventAccountingAndTracker(t *testing.T) {
	t.Parallel()
	stats := newStatsCollector()
	tracker := newSSETrackerWithLimits(3, time.Minute)
	tracker.markSent("m1")
	tracker.markSent("m2")
	tracker.markSent("m3")
	tracker.markSent("m4")
	if _, ok := tracker.latency("m1"); ok {
		t.Fatal("oldest tracker entry was not evicted")
	}
	if _, ok := tracker.latency("m4"); !ok {
		t.Fatal("newest tracker entry is missing")
	}
	tracker.forget("m3")
	if _, ok := tracker.latency("m3"); ok {
		t.Fatal("forgotten entry is still tracked")
	}
	handleSSEEvent("connected", []byte(`{"status":"ok"}`), tracker, stats)
	handleSSEEvent("new_message", []byte(`{"id":"m4","chatId":"chat-1"}`), tracker, stats)
	handleSSEEvent("new_message", []byte(`not-json`), tracker, stats)
	handleSSEEvent("resync", []byte(`{"dropped":1}`), tracker, stats)
	report := stats.report(scenarioSSE, "http://test", 1, time.Second, true)
	if report.SSE.EventsReceived != 4 || report.SSE.NewMessageEvents != 2 ||
		report.SSE.MatchedEvents != 1 || report.SSE.ResyncEvents != 1 {

		t.Fatalf("unexpected SSE report: %+v", report.SSE)
	}
	if report.SSE.DeliveryLatency.Samples != 1 {
		t.Fatalf("delivery latency samples = %d, want 1", report.SSE.DeliveryLatency.Samples)
	}
}

func TestSSEScenarioRejectsUserCapOverflow(t *testing.T) {
	t.Parallel()
	fixtures := testFixtures("http://127.0.0.1:1")
	fixtures.Users = fixtures.Users[:1]
	fixtures.Users[0].ChatIDs = []string{"chat-1"}
	opts := testRunOptions(scenarioSSE)
	opts.VUs = sseConnectionsPerUser + 1
	client := newAPIClient(fixtures.BaseURL, time.Second)
	err := runSSEScenario(context.Background(), &opts, fixtures, client, newStatsCollector())
	if !errors.Is(err, errInvalidOptions) {
		t.Fatalf("runSSEScenario error = %v, want invalid options", err)
	}
}

func TestLimitsScenarioChecksRetryAfter(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Retry-After", "1")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"too many requests"}`))
	}))
	defer server.Close()
	opts := testRunOptions(scenarioLimits)
	opts.VUs = 1
	opts.Duration = 60 * time.Millisecond
	report, err := runScenario(context.Background(), &opts, testFixtures(server.URL))
	if err != nil {
		t.Fatalf("runScenario: %v", err)
	}
	if report.Limits == nil || report.Limits.TooManyRequests == 0 ||
		report.Limits.RetryAfterValid != report.Limits.TooManyRequests ||
		report.Limits.RetryAfterMiss != 0 || report.Limits.RetryAfterBad != 0 {

		t.Fatalf("unexpected limits report: %+v", report.Limits)
	}
}

func TestLimitsScenarioRejectsMissingRetryAfter(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"error":"too many requests"}`))
	}))
	defer server.Close()
	opts := testRunOptions(scenarioLimits)
	opts.VUs = 1
	opts.Duration = 60 * time.Millisecond
	report, err := runScenario(context.Background(), &opts, testFixtures(server.URL))
	if !errors.Is(err, errLimitProbe) {
		t.Fatalf("runScenario error = %v, want limit probe error", err)
	}
	if report.Limits == nil || report.Limits.RetryAfterMiss == 0 {
		t.Fatalf("missing Retry-After not counted: %+v", report.Limits)
	}
}

func TestValidateFixturesRejectsBrokenReferences(t *testing.T) {
	t.Parallel()
	fixtures := testFixtures("http://test")
	badVersion := *fixtures
	badVersion.Version = 99
	if err := validateFixtures(&badVersion); err == nil {
		t.Fatal("unsupported version was accepted")
	}
	badHot := *fixtures
	badHot.HotChatID = "missing"
	if err := validateFixtures(&badHot); err == nil {
		t.Fatal("missing hot chat was accepted")
	}
	badUser := *fixtures
	badUser.Users = append([]fixtureUser(nil), fixtures.Users...)
	badUser.Users[0].ChatIDs = []string{"missing"}
	if err := validateFixtures(&badUser); err == nil {
		t.Fatal("unknown user chat was accepted")
	}
}

func TestValidateRunOptions(t *testing.T) {
	t.Parallel()
	valid := testRunOptions(scenarioRead)
	cases := []struct {
		name   string
		mutate func(*runOptions)
	}{
		{"unknown scenario", func(opts *runOptions) { opts.Scenario = "bogus" }},
		{"zero senders", func(opts *runOptions) { opts.Senders = 0 }},
		{"ramp over duration", func(opts *runOptions) { opts.Ramp = opts.Duration + time.Second }},
		{"bad file size", func(opts *runOptions) { opts.FileSize = 0 }},
		{"bad timeout", func(opts *runOptions) { opts.Timeout = 0 }},
	}
	for _, testCase := range cases {
		opts := valid
		testCase.mutate(&opts)
		if err := validateRunOptions(&opts); err == nil {
			t.Fatalf("%s: validation unexpectedly succeeded", testCase.name)
		}
	}
}

func TestLoadTestConfigs(t *testing.T) {
	t.Parallel()
	loadConfig, err := config.Load(filepath.Join("..", "..", "..", "config", "loadtest.yaml"))
	if err != nil {
		t.Fatalf("load loadtest.yaml: %v", err)
	}
	limitsConfig, err := config.Load(filepath.Join("..", "..", "..", "config", "loadtest-limits.yaml"))
	if err != nil {
		t.Fatalf("load loadtest-limits.yaml: %v", err)
	}
	for name, cfg := range map[string]*config.Config{"loadtest": loadConfig, "limits": limitsConfig} {
		if !cfg.Email.DebugMode {
			t.Fatalf("%s must enable email.debug_mode for seeding", name)
		}
		if cfg.LiveKit.Enabled {
			t.Fatalf("%s must keep livekit disabled", name)
		}
	}
	if loadConfig.Database.Path != limitsConfig.Database.Path ||
		loadConfig.Uploads.Dir != limitsConfig.Uploads.Dir {

		t.Fatal("load-test configs must share the same database and uploads directory")
	}
	if limitsConfig.RateLimits.General.Limit != 600 || limitsConfig.RateLimits.General.Window != time.Minute {
		t.Fatalf("limits config did not inherit production general limit: %+v", limitsConfig.RateLimits.General)
	}
	if limitsConfig.RateLimits.SendCode.Limit != 5 || limitsConfig.RateLimits.Register.Limit != 5 {
		t.Fatalf("limits config did not inherit auth defaults: %+v", limitsConfig.RateLimits)
	}
	if loadConfig.RateLimits.General.Limit <= 600 {
		t.Fatalf("loadtest config general limit was not raised: %+v", loadConfig.RateLimits.General)
	}
}

type sseTestBroker struct {
	mu      sync.Mutex
	nextID  int
	streams map[int]chan string
}

func newSSETestBroker() *sseTestBroker {
	return &sseTestBroker{streams: make(map[int]chan string)}
}

func (b *sseTestBroker) subscribe() (int, chan string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.nextID++
	channel := make(chan string, 64)
	b.streams[b.nextID] = channel
	return b.nextID, channel
}

func (b *sseTestBroker) unsubscribe(id int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.streams, id)
}

func (b *sseTestBroker) broadcast(messageID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, channel := range b.streams {
		select {
		case channel <- messageID:
		default:
		}
	}
}

func writeSSEEvent(writer http.ResponseWriter, eventName, payload string) error {
	_, err := fmt.Fprintf(writer, "event: %s\ndata: %s\n\n", eventName, payload)
	return err
}

func TestSSEScenarioDeliversMatchedEvents(t *testing.T) {
	t.Parallel()
	broker := newSSETestBroker()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/events":
			if r.URL.Query().Get("connectionId") == "" {
				http.Error(w, "connectionId required", http.StatusBadRequest)
				return
			}
			flusher, ok := w.(http.Flusher)
			if !ok {
				http.Error(w, "streaming unsupported", http.StatusInternalServerError)
				return
			}
			streamID, events := broker.subscribe()
			defer broker.unsubscribe(streamID)
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			if err := writeSSEEvent(w, "connected", `{"status":"ok"}`); err != nil {
				return
			}
			flusher.Flush()
			for {
				select {
				case <-r.Context().Done():
					return
				case messageID := <-events:
					if err := writeSSEEvent(w, "new_message",
						fmt.Sprintf(`{"id":%q,"chatId":"chat-1"}`, messageID)); err != nil {
						return
					}
					flusher.Flush()
				}
			}
		case r.URL.Path == "/api/auth/sse-auth":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/messages"):
			var request messageRequest
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			broker.broadcast(request.ID)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"message":{"id":"` + request.ID + `"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	opts := testRunOptions(scenarioSSE)
	opts.Duration = 150 * time.Millisecond
	opts.Think = 10 * time.Millisecond
	report, err := runScenario(context.Background(), &opts, testFixtures(server.URL))
	if err != nil {
		t.Fatalf("runScenario: %v", err)
	}
	if report.SSE == nil || report.SSE.Connected != 2 || report.SSE.ConnectFailed != 0 {
		t.Fatalf("unexpected SSE connections: %+v", report.SSE)
	}
	if report.SSE.MessagesSent == 0 || report.SSE.MatchedEvents == 0 ||
		report.SSE.DeliveryLatency.Samples == 0 {

		t.Fatalf("SSE events were not matched: %+v", report.SSE)
	}
	if report.SSE.EventsReceived < report.SSE.NewMessageEvents {
		t.Fatalf("eventsReceived=%d < newMessageEvents=%d", report.SSE.EventsReceived, report.SSE.NewMessageEvents)
	}
	for name, endpoint := range report.Endpoints {
		if endpoint.NetworkErrors != 0 {
			t.Fatalf("endpoint %s network errors = %d", name, endpoint.NetworkErrors)
		}
	}
}

func TestClientUploadAndDownload(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/files/upload":
			if _, err := io.Copy(io.Discard, r.Body); err != nil {
				http.Error(w, "read body", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"file":{"id":"f1"}}`))
		case "/api/files/f1":
			_, _ = w.Write([]byte("hello-world"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	client := newAPIClient(server.URL, time.Second)
	id, uploadResp, err := client.uploadFile(context.Background(), "tok", "", "test.bin", []byte("data"))
	if err != nil {
		t.Fatalf("uploadFile: %v", err)
	}
	if id != "f1" || uploadResp == nil || uploadResp.Status != http.StatusOK || len(uploadResp.Body) == 0 {
		t.Fatalf("upload result id=%q resp=%+v", id, uploadResp)
	}
	result, err := client.downloadFile(context.Background(), "tok", "", "f1")
	if err != nil {
		t.Fatalf("downloadFile: %v", err)
	}
	if result.Status != http.StatusOK || result.Bytes != int64(len("hello-world")) {
		t.Fatalf("download result = %+v", result)
	}
}

func TestRunScenarioRejectsUnreadableTargetPID(t *testing.T) {
	t.Parallel()
	opts := testRunOptions(scenarioRead)
	opts.TargetPID = 1 << 30
	_, err := runScenario(context.Background(), &opts, testFixtures("http://127.0.0.1:1"))
	if !errors.Is(err, errInvalidOptions) {
		t.Fatalf("runScenario error = %v, want invalid options", err)
	}
}

func TestRunSmokeScenarioAgainstMock(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		path := r.URL.Path
		switch {
		case r.Method == http.MethodGet && path == "/api/chats":
			_, _ = w.Write([]byte(`{"chats":[{"id":"chat-1"}]}`))
		case r.Method == http.MethodGet && path == "/api/config":
			_, _ = w.Write([]byte(`{"version":"test"}`))
		case r.Method == http.MethodGet && strings.HasPrefix(path, "/api/chats/chat-1/messages"):
			_, _ = w.Write([]byte(`{"messages":[],"nextCursor":""}`))
		case r.Method == http.MethodPost && path == "/api/chats/chat-1/messages":
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"message":{"id":"m1"}}`))
		case r.Method == http.MethodPatch && strings.HasPrefix(path, "/api/chats/chat-1/messages/"):
			_, _ = w.Write([]byte(`{"message":{"id":"m1"}}`))
		case r.Method == http.MethodPost && strings.HasSuffix(path, "/reactions"):
			_, _ = w.Write([]byte(`{"reactions":[]}`))
		case r.Method == http.MethodPost && path == "/api/messages/read":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		case r.Method == http.MethodPost && path == "/api/chats/chat-1/typing":
			_, _ = w.Write([]byte(`{"status":"ok"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	opts := testRunOptions(scenarioSmoke)
	opts.VUs = 1
	opts.Duration = 120 * time.Millisecond
	opts.Think = time.Millisecond
	report, err := runScenario(context.Background(), &opts, testFixtures(server.URL))
	if err != nil {
		t.Fatalf("runScenario: %v", err)
	}
	expectedStatuses := map[string]string{
		"list_chats": "200", "list_messages": "200", "send_message": "201",
		"edit_message": "200", "add_reaction": "200", "mark_read": "200", "typing": "200",
	}
	for name, status := range expectedStatuses {
		endpoint := report.Endpoints[name]
		if endpoint == nil || endpoint.Statuses[status] == 0 {
			t.Fatalf("endpoint %s missing status %s: %+v", name, status, endpoint)
		}
		if endpoint.Bytes == 0 {
			t.Fatalf("endpoint %s recorded zero bytes", name)
		}
	}
	if report.NetworkErrors != 0 {
		t.Fatalf("network errors = %d", report.NetworkErrors)
	}
}

func TestResourceAccumulatorAverages(t *testing.T) {
	t.Parallel()
	empty := &resourceAccumulator{}
	if empty.toReport() != nil {
		t.Fatal("empty accumulator must return nil report")
	}
	acc := &resourceAccumulator{}
	acc.addSelf(10, 2*bytesPerMiB)
	acc.addSelf(30, 1*bytesPerMiB)
	acc.addTarget(20, 3*bytesPerMiB)
	acc.addStorage(4*bytesPerMiB, 1*bytesPerMiB)
	acc.addSample()
	report := acc.toReport()
	if report == nil || report.Samples != 1 {
		t.Fatalf("report = %+v", report)
	}
	if report.SelfCPUAvgPercent != 20 || report.SelfCPUMaxPercent != 30 ||
		report.TargetCPUAvgPct != 20 || report.TargetRSSMaxMiB != 3 ||
		report.DBSizeMaxMiB != 4 || report.WALSizeMaxMiB != 1 {

		t.Fatalf("unexpected resource report: %+v", report)
	}
}
