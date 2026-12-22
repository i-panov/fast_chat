package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	scenarioSmoke    = "smoke"
	scenarioRead     = "read"
	scenarioWrite    = "write"
	scenarioMixed    = "mixed"
	scenarioFiles    = "files"
	scenarioSSE      = "sse"
	scenarioLimits   = "limits"
	defaultDuration  = 30 * time.Second
	defaultThink     = 50 * time.Millisecond
	defaultTimeout   = 15 * time.Second
	maxVUs           = 5000
	maxMessageLength = 8000
)

var reactionEmojis = []string{"👍", "❤️", "🔥"}

type runOptions struct {
	BaseURL      string
	FixturesPath string
	Scenario     string
	VUs          int
	Duration     time.Duration
	Ramp         time.Duration
	Think        time.Duration
	Senders      int
	FileSize     int
	MessageBytes int
	SpoofIP      bool
	TargetPID    int
	DBPath       string
	OutPath      string
	Timeout      time.Duration
}

func isKnownScenario(scenario string) bool {
	switch scenario {
	case scenarioSmoke, scenarioRead, scenarioWrite, scenarioMixed,
		scenarioFiles, scenarioSSE, scenarioLimits:
		return true
	default:
		return false
	}
}

func validateRunOptions(opts *runOptions) error {
	if !isKnownScenario(opts.Scenario) {
		return fmt.Errorf("%w: %q", errInvalidScenario, opts.Scenario)
	}
	if opts.VUs < 1 || opts.VUs > maxVUs {
		return fmt.Errorf("%w: vus must be between 1 and %d", errInvalidOptions, maxVUs)
	}
	if opts.Duration <= 0 {
		return fmt.Errorf("%w: duration must be positive", errInvalidOptions)
	}
	if opts.Ramp < 0 {
		return fmt.Errorf("%w: ramp must not be negative", errInvalidOptions)
	}
	if opts.Ramp > opts.Duration {
		return fmt.Errorf("%w: ramp must not exceed duration", errInvalidOptions)
	}
	if opts.Think < 0 {
		return fmt.Errorf("%w: think must not be negative", errInvalidOptions)
	}
	if opts.Senders < 1 || opts.Senders > maxVUs {
		return fmt.Errorf("%w: senders must be between 1 and %d", errInvalidOptions, maxVUs)
	}
	if opts.FileSize < 1 || opts.FileSize > maxLoadtestFileSize {
		return fmt.Errorf("%w: file-size must be between 1 byte and %d MiB", errInvalidOptions, maxLoadtestFileSize>>20)
	}
	if opts.MessageBytes < 1 || opts.MessageBytes > maxMessageLength {
		return fmt.Errorf("%w: message-bytes must be between 1 and %d", errInvalidOptions, maxMessageLength)
	}
	if opts.Timeout <= 0 {
		return fmt.Errorf("%w: timeout must be positive", errInvalidOptions)
	}
	return nil
}

func runScenario(ctx context.Context, opts *runOptions, fixtures *fixtureFile) (*Report, error) {
	if err := validateRunOptions(opts); err != nil {
		return nil, err
	}
	if opts.TargetPID > 0 {
		if _, ok := readProcStat(opts.TargetPID); !ok {
			return nil, fmt.Errorf("%w: cannot read /proc/%d/stat", errInvalidOptions, opts.TargetPID)
		}
	}
	baseURL := opts.BaseURL
	if baseURL == "" {
		baseURL = fixtures.BaseURL
	}
	if baseURL == "" {
		return nil, fmt.Errorf("%w: base URL is required", errInvalidOptions)
	}
	client := newAPIClient(baseURL, opts.Timeout)
	stats := newStatsCollector()
	sampler := resourceSampler{targetPID: opts.TargetPID, dbPath: opts.DBPath}
	stopSampler := sampler.start(ctx)
	started := time.Now()
	var err error
	switch opts.Scenario {
	case scenarioSmoke:
		err = runSmokeScenario(ctx, opts, fixtures, client, stats)
	case scenarioRead:
		err = runReadScenario(ctx, opts, fixtures, client, stats)
	case scenarioWrite:
		err = runWriteScenario(ctx, opts, fixtures, client, stats)
	case scenarioMixed:
		err = runMixedScenario(ctx, opts, fixtures, client, stats)
	case scenarioSSE:
		err = runSSEScenario(ctx, opts, fixtures, client, stats)
	case scenarioFiles:
		err = runFilesScenario(ctx, opts, fixtures, client, stats)
	case scenarioLimits:
		err = runLimitsScenario(ctx, opts, client, stats)
	default:
		err = fmt.Errorf("%w: %q", errInvalidScenario, opts.Scenario)
	}
	elapsed := time.Since(started)
	report := stats.report(opts.Scenario, baseURL, opts.VUs, elapsed, opts.Scenario == scenarioSSE)
	report.Resources = stopSampler()
	if opts.Scenario == scenarioLimits && report.Limits != nil {
		report.Notes = append(report.Notes, fmt.Sprintf(
			"rate limit probe: 429=%d retry_after_valid=%d missing=%d invalid=%d",
			report.Limits.TooManyRequests, report.Limits.RetryAfterValid,
			report.Limits.RetryAfterMiss, report.Limits.RetryAfterBad,
		))
	}
	if opts.Scenario == scenarioSSE {
		report.Notes = append(report.Notes,
			"Delivery latency is matched by message id with reservoir sampling up to 100k events.",
			"DurationSec measures the active sender/stream phase; subscriber setup is reported in sse.setupSec.",
			"sse-auth limit is 60/min per IP unless config/loadtest.yaml trusts the load generator proxy IP.",
		)
	}
	if err != nil {
		return report, err
	}
	return report, nil
}

func runTimed(
	ctx context.Context,
	opts *runOptions,
	worker func(requestCtx, stopCtx context.Context, worker int),
) error {

	stopCtx, cancelStop := context.WithTimeout(ctx, opts.Duration)
	defer cancelStop()
	requestCtx, cancelRequests := context.WithCancel(ctx)
	defer cancelRequests()
	return runWorkers(stopCtx, opts.VUs, opts.Ramp, func(workerIdx int) {
		worker(requestCtx, stopCtx, workerIdx)
	})
}

func runWorkers(ctx context.Context, vus int, ramp time.Duration, worker func(int)) error {
	var waitGroup sync.WaitGroup
	for workerIdx := range vus {
		waitGroup.Add(1)
		delay := time.Duration(0)
		if ramp > 0 {
			delay = ramp * time.Duration(workerIdx) / time.Duration(vus)
		}
		go func(index int, startDelay time.Duration) {
			defer waitGroup.Done()
			if !sleepContext(ctx, startDelay) {
				return
			}
			worker(index)
		}(workerIdx, delay)
	}
	waitGroup.Wait()
	return nil
}

func runSmokeScenario(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
) error {

	return runTimed(ctx, opts, func(requestCtx, stopCtx context.Context, worker int) {
		user := &fixtures.Users[worker%len(fixtures.Users)]
		clientIP := workerIP(opts, worker)
		state := &writeWorkerState{
			rng:         newFastRand(seedFromInt(worker + 2001)),
			runID:       runIDFromTime(),
			worker:      worker,
			lastMessage: map[string]string{},
		}
		for {
			if stopCtx.Err() != nil {
				return
			}
			runSmokeIteration(requestCtx, opts, client, stats, user, clientIP, state)
			if !sleepContext(stopCtx, opts.Think) {
				return
			}
		}
	})
}

func runSmokeIteration(
	ctx context.Context,
	opts *runOptions,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP string,
	state *writeWorkerState,
) {

	chatID := user.ChatIDs[0]
	started := time.Now()
	resp, err := client.listChats(ctx, user.Token, clientIP)
	recordResponse(stats, "list_chats", started, resp, err)
	started = time.Now()
	resp, err = client.getConfig(ctx, user.Token, clientIP)
	recordResponse(stats, "get_config", started, resp, err)
	doListMessages(ctx, client, stats, user, clientIP, chatID, &readWorkerState{
		rng: state.rng, cursors: map[string]string{},
	})
	doSendMessage(ctx, opts, client, stats, user, clientIP, chatID, state)
	messageID := state.lastMessage[chatID]
	if messageID == "" {
		return
	}
	started = time.Now()
	resp, err = client.editMessage(
		ctx, user.Token, clientIP, chatID, messageID,
		buildLoadText(opts.MessageBytes, state.worker, state.sequence)+" edit",
	)
	recordResponse(stats, "edit_message", started, resp, err)
	started = time.Now()
	resp, err = client.addReaction(ctx, user.Token, clientIP, chatID, messageID, reactionEmojis[0])
	recordResponse(stats, "add_reaction", started, resp, err)
	started = time.Now()
	resp, err = client.markRead(ctx, user.Token, clientIP, chatID, messageID)
	recordResponse(stats, "mark_read", started, resp, err)
	started = time.Now()
	resp, err = client.sendTyping(ctx, user.Token, clientIP, chatID)
	recordResponse(stats, "typing", started, resp, err)
}

func runReadScenario(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
) error {

	return runTimed(ctx, opts, func(requestCtx, stopCtx context.Context, worker int) {
		user := &fixtures.Users[worker%len(fixtures.Users)]
		clientIP := workerIP(opts, worker)
		state := &readWorkerState{rng: newFastRand(seedFromInt(worker + 1)), cursors: map[string]string{}}
		for {
			if stopCtx.Err() != nil {
				return
			}
			doReadOp(requestCtx, client, stats, user, clientIP, state)
			if !sleepContext(stopCtx, opts.Think) {
				return
			}
		}
	})
}

func runWriteScenario(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
) error {

	return runTimed(ctx, opts, func(requestCtx, stopCtx context.Context, worker int) {
		user := &fixtures.Users[worker%len(fixtures.Users)]
		clientIP := workerIP(opts, worker)
		state := &writeWorkerState{
			rng:         newFastRand(seedFromInt(worker + 101)),
			runID:       runIDFromTime(),
			worker:      worker,
			lastMessage: map[string]string{},
		}
		for {
			if stopCtx.Err() != nil {
				return
			}
			doWriteOp(requestCtx, opts, fixtures, client, stats, user, clientIP, state)
			if !sleepContext(stopCtx, opts.Think) {
				return
			}
		}
	})
}

func runMixedScenario(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
) error {

	return runTimed(ctx, opts, func(requestCtx, stopCtx context.Context, worker int) {
		user := &fixtures.Users[worker%len(fixtures.Users)]
		clientIP := workerIP(opts, worker)
		rng := newFastRand(seedFromInt(worker + 501))
		readState := &readWorkerState{rng: newFastRand(seedFromInt(worker + 502)), cursors: map[string]string{}}
		writeState := &writeWorkerState{
			rng:         newFastRand(seedFromInt(worker + 503)),
			runID:       runIDFromTime(),
			worker:      worker,
			lastMessage: map[string]string{},
		}
		for {
			if stopCtx.Err() != nil {
				return
			}
			if rng.intn(100) < 75 {
				doReadOp(requestCtx, client, stats, user, clientIP, readState)
			} else {
				doWriteOp(requestCtx, opts, fixtures, client, stats, user, clientIP, writeState)
			}
			if !sleepContext(stopCtx, opts.Think) {
				return
			}
		}
	})
}

func runLimitsScenario(
	ctx context.Context,
	opts *runOptions,
	client *apiClient,
	stats *statsCollector,
) error {

	limitsOpts := *opts
	limitsOpts.SpoofIP = false
	err := runTimed(ctx, &limitsOpts, func(requestCtx, stopCtx context.Context, _ int) {
		for {
			if stopCtx.Err() != nil {
				return
			}
			started := time.Now()
			resp, reqErr := client.getConfig(requestCtx, "", "")
			recordResponse(stats, "limit_probe", started, resp, reqErr)
			stats.observeLimitResponse(resp)
			if !sleepContext(stopCtx, limitsOpts.Think) {
				return
			}
		}
	})
	if err != nil {
		return err
	}
	summary := stats.limitReport()
	if summary.TooManyRequests == 0 {
		return fmt.Errorf("%w: no 429 observed; increase duration or VUs", errLimitProbe)
	}
	if summary.RetryAfterMiss > 0 || summary.RetryAfterBad > 0 {
		return fmt.Errorf(
			"%w: 429 responses without valid Retry-After: missing=%d invalid=%d",
			errLimitProbe, summary.RetryAfterMiss, summary.RetryAfterBad,
		)
	}
	return nil
}

type readWorkerState struct {
	rng     *fastRand
	cursors map[string]string
}

type writeWorkerState struct {
	rng         *fastRand
	runID       string
	worker      int
	sequence    int
	lastMessage map[string]string
}

func workerIP(opts *runOptions, worker int) string {
	if !opts.SpoofIP {
		return ""
	}
	return syntheticIP(worker)
}

func recordResponse(
	stats *statsCollector,
	endpoint string,
	started time.Time,
	resp *apiResponse,
	err error,
) {

	status := 0
	bytesRead := int64(0)
	if resp != nil {
		status = resp.Status
		bytesRead = int64(len(resp.Body))
	} else if err != nil {
		status = statusFromError(err)
	}
	stats.record(endpoint, status, time.Since(started), bytesRead)
}

func doReadOp(
	ctx context.Context,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP string,
	state *readWorkerState,
) {

	roll := state.rng.intn(100)
	chatID := user.ChatIDs[state.rng.intn(len(user.ChatIDs))]
	switch {
	case roll < 60:
		doListMessages(ctx, client, stats, user, clientIP, chatID, state)
	case roll < 89:
		started := time.Now()
		resp, err := client.listChats(ctx, user.Token, clientIP)
		recordResponse(stats, "list_chats", started, resp, err)
	case roll < 94:
		started := time.Now()
		resp, err := client.getConfig(ctx, user.Token, clientIP)
		recordResponse(stats, "get_config", started, resp, err)
	case roll < 99:
		started := time.Now()
		resp, err := client.getMe(ctx, user.Token, clientIP)
		recordResponse(stats, "get_me", started, resp, err)
	default:
		started := time.Now()
		resp, err := client.sync(ctx, user.Token, clientIP)
		recordResponse(stats, "sync", started, resp, err)
	}
}

func doListMessages(
	ctx context.Context,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP, chatID string,
	state *readWorkerState,
) {

	before := state.cursors[chatID]
	started := time.Now()
	nextCursor, resp, err := client.listMessages(ctx, user.Token, clientIP, chatID, before, 50)
	recordResponse(stats, "list_messages", started, resp, err)
	if err != nil {
		return
	}
	if nextCursor == "" {
		delete(state.cursors, chatID)
	} else {
		state.cursors[chatID] = nextCursor
	}
}

func doWriteOp(
	ctx context.Context,
	opts *runOptions,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP string,
	state *writeWorkerState,
) {

	roll := state.rng.intn(100)
	chatID := user.ChatIDs[state.rng.intn(len(user.ChatIDs))]
	switch {
	case roll < 60:
		doSendMessage(ctx, opts, client, stats, user, clientIP, chatID, state)
	case roll < 75:
		doEditMessage(ctx, opts, client, stats, user, clientIP, chatID, state)
	case roll < 85:
		doReaction(ctx, fixtures, client, stats, user, clientIP, chatID, state)
	case roll < 95:
		doMarkRead(ctx, fixtures, client, stats, user, clientIP, chatID, state)
	default:
		started := time.Now()
		resp, err := client.sendTyping(ctx, user.Token, clientIP, chatID)
		recordResponse(stats, "typing", started, resp, err)
	}
}

func doSendMessage(
	ctx context.Context,
	opts *runOptions,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP, chatID string,
	state *writeWorkerState,
) {

	state.sequence++
	messageID := fmt.Sprintf("lt-%s-w%d-%d", state.runID, state.worker, state.sequence)
	text := buildLoadText(opts.MessageBytes, state.worker, state.sequence)
	started := time.Now()
	savedID, resp, err := client.sendMessage(ctx, user.Token, clientIP, chatID, messageID, text)
	recordResponse(stats, "send_message", started, resp, err)
	if err == nil {
		if savedID == "" {
			savedID = messageID
		}
		state.lastMessage[chatID] = savedID
	}
}

func doEditMessage(
	ctx context.Context,
	opts *runOptions,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP, chatID string,
	state *writeWorkerState,
) {

	messageID := state.lastMessage[chatID]
	if messageID == "" {
		doSendMessage(ctx, opts, client, stats, user, clientIP, chatID, state)
		return
	}
	text := buildLoadText(opts.MessageBytes, state.worker, state.sequence) + " edit"
	started := time.Now()
	resp, err := client.editMessage(ctx, user.Token, clientIP, chatID, messageID, text)
	recordResponse(stats, "edit_message", started, resp, err)
}

func doReaction(
	ctx context.Context,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP, chatID string,
	state *writeWorkerState,
) {

	messageID := pickSeedMessage(fixtures, chatID, state)
	if messageID == "" {
		return
	}
	emoji := reactionEmojis[state.rng.intn(len(reactionEmojis))]
	started := time.Now()
	resp, err := client.addReaction(ctx, user.Token, clientIP, chatID, messageID, emoji)
	recordResponse(stats, "add_reaction", started, resp, err)
}

func doMarkRead(
	ctx context.Context,
	fixtures *fixtureFile,
	client *apiClient,
	stats *statsCollector,
	user *fixtureUser,
	clientIP, chatID string,
	state *writeWorkerState,
) {

	messageID := pickSeedMessage(fixtures, chatID, state)
	if messageID == "" {
		return
	}
	started := time.Now()
	resp, err := client.markRead(ctx, user.Token, clientIP, chatID, messageID)
	recordResponse(stats, "mark_read", started, resp, err)
}

func pickSeedMessage(fixtures *fixtureFile, chatID string, state *writeWorkerState) string {
	for idx := range fixtures.Chats {
		if fixtures.Chats[idx].ID == chatID && len(fixtures.Chats[idx].MessageIDs) > 0 {
			return fixtures.Chats[idx].MessageIDs[state.rng.intn(len(fixtures.Chats[idx].MessageIDs))]
		}
	}
	return state.lastMessage[chatID]
}

func writeReport(outPath string, report *Report) error {
	if outPath == "" {
		return nil
	}
	data, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return fmt.Errorf("encode report: %w", err)
	}
	if err = os.MkdirAll(filepath.Dir(outPath), 0o700); err != nil {
		return fmt.Errorf("create report directory: %w", err)
	}
	if err = os.WriteFile(outPath, append(data, '\n'), 0o600); err != nil {
		return fmt.Errorf("write report: %w", err)
	}
	return nil
}

func printReport(report *Report, outPath string) {
	printOutf(
		"\nscenario=%s vus=%d duration=%.2fs total=%d rps=%.2f network_errors=%d\n",
		report.Scenario, report.VUs, report.DurationSec, report.TotalRequests,
		report.ThroughputRPS, report.NetworkErrors,
	)
	names := make([]string, 0, len(report.Endpoints))
	for name := range report.Endpoints {
		names = append(names, name)
	}
	sort.Strings(names)
	printOutf("%-16s %8s %7s %7s %7s %7s %7s  %s\n",
		"endpoint", "requests", "p50ms", "p95ms", "p99ms", "maxms", "rps", "statuses")
	for _, name := range names {
		endpoint := report.Endpoints[name]
		rps := 0.0
		if report.DurationSec > 0 {
			rps = float64(endpoint.Requests) / report.DurationSec
		}
		printOutf(
			"%-16s %8d %7.2f %7.2f %7.2f %7.2f %7.2f  %s\n",
			name, endpoint.Requests, endpoint.Latency.P50Ms, endpoint.Latency.P95Ms,
			endpoint.Latency.P99Ms, endpoint.Latency.MaxMs, rps, formatStatuses(endpoint.Statuses),
		)
	}
	if report.SSE != nil {
		printOutf(
			"SSE: subscribers=%d connected=%d connect_failed=%d events=%d new_messages=%d matched=%d resync=%d sent=%d setup=%.2fs\n",
			report.SSE.Subscribers, report.SSE.Connected, report.SSE.ConnectFailed,
			report.SSE.EventsReceived, report.SSE.NewMessageEvents, report.SSE.MatchedEvents,
			report.SSE.ResyncEvents, report.SSE.MessagesSent, report.SSE.SetupSec,
		)
		printOutf(
			"SSE delivery: p50=%.2fms p95=%.2fms p99=%.2fms max=%.2fms\n",
			report.SSE.DeliveryLatency.P50Ms, report.SSE.DeliveryLatency.P95Ms,
			report.SSE.DeliveryLatency.P99Ms, report.SSE.DeliveryLatency.MaxMs,
		)
	}
	if report.Limits != nil {
		printOutf(
			"limits: 429=%d retry_after_valid=%d missing=%d invalid=%d\n",
			report.Limits.TooManyRequests, report.Limits.RetryAfterValid,
			report.Limits.RetryAfterMiss, report.Limits.RetryAfterBad,
		)
	}
	if report.Resources != nil {
		printOutf(
			"resources: self_cpu_avg=%.2f%% self_cpu_max=%.2f%% self_rss_max=%.1fMiB\n",
			report.Resources.SelfCPUAvgPercent, report.Resources.SelfCPUMaxPercent,
			report.Resources.SelfRSSMaxMiB,
		)
		printOutf(
			"resources: target_cpu_avg=%.2f%% target_cpu_max=%.2f%% target_rss_max=%.1fMiB db_max=%.1fMiB wal_max=%.1fMiB\n",
			report.Resources.TargetCPUAvgPct, report.Resources.TargetCPUMaxPct,
			report.Resources.TargetRSSMaxMiB, report.Resources.DBSizeMaxMiB,
			report.Resources.WALSizeMaxMiB,
		)
	}
	for _, note := range report.Notes {
		printOutf("note: %s\n", note)
	}
	if outPath != "" {
		printOutf("report: %s\n", outPath)
	}
}

func formatStatuses(statuses map[string]int64) string {
	keys := make([]string, 0, len(statuses))
	for code := range statuses {
		keys = append(keys, code)
	}
	sort.Slice(keys, func(left, right int) bool {
		leftNum, leftErr := strconv.Atoi(keys[left])
		rightNum, rightErr := strconv.Atoi(keys[right])
		if leftErr == nil && rightErr == nil {
			return leftNum < rightNum
		}
		return keys[left] < keys[right]
	})
	parts := make([]string, 0, len(keys))
	for _, code := range keys {
		parts = append(parts, code+":"+strconv.FormatInt(statuses[code], 10))
	}
	return strings.Join(parts, ",")
}
