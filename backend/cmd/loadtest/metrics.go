package main

import (
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxLatencySamples = 100_000

type LatencyStats struct {
	Samples int     `json:"samples"`
	MinMs   float64 `json:"minMs"`
	P50Ms   float64 `json:"p50Ms"`
	P95Ms   float64 `json:"p95Ms"`
	P99Ms   float64 `json:"p99Ms"`
	MaxMs   float64 `json:"maxMs"`
	MeanMs  float64 `json:"meanMs"`
}

type EndpointReport struct {
	Requests      int64            `json:"requests"`
	Statuses      map[string]int64 `json:"statuses"`
	NetworkErrors int64            `json:"networkErrors"`
	Bytes         int64            `json:"bytes"`
	Latency       LatencyStats     `json:"latency"`
}

type SSEReport struct {
	Subscribers      int64        `json:"subscribers"`
	Connected        int64        `json:"connected"`
	ConnectFailed    int64        `json:"connectFailed"`
	EventsReceived   int64        `json:"eventsReceived"`
	NewMessageEvents int64        `json:"newMessageEvents"`
	MatchedEvents    int64        `json:"matchedEvents"`
	ResyncEvents     int64        `json:"resyncEvents"`
	MessagesSent     int64        `json:"messagesSent"`
	SetupSec         float64      `json:"setupSec"`
	DeliveryLatency  LatencyStats `json:"deliveryLatency"`
}

type LimitReport struct {
	TooManyRequests int64 `json:"tooManyRequests"`
	RetryAfterValid int64 `json:"retryAfterValid"`
	RetryAfterMiss  int64 `json:"retryAfterMiss"`
	RetryAfterBad   int64 `json:"retryAfterBad"`
}

type Report struct {
	Scenario      string                     `json:"scenario"`
	BaseURL       string                     `json:"baseUrl"`
	VUs           int                        `json:"vUs"`
	DurationSec   float64                    `json:"durationSec"`
	TotalRequests int64                      `json:"totalRequests"`
	ThroughputRPS float64                    `json:"throughputRps"`
	NetworkErrors int64                      `json:"networkErrors"`
	Endpoints     map[string]*EndpointReport `json:"endpoints"`
	SSE           *SSEReport                 `json:"sse,omitempty"`
	Limits        *LimitReport               `json:"limits,omitempty"`
	Resources     *ResourceReport            `json:"resources,omitempty"`
	Notes         []string                   `json:"notes,omitempty"`
}

type endpointAccumulator struct {
	requests      int64
	statuses      map[string]int64
	networkErrors int64
	bytes         int64
	durations     []time.Duration
}

type sseAccumulator struct {
	subscribers      int64
	connected        int64
	connectFailed    int64
	eventsReceived   int64
	newMessageEvents int64
	matchedEvents    int64
	resyncEvents     int64
	messagesSent     int64
	setupDuration    time.Duration
	latencies        []time.Duration
}

type limitAccumulator struct {
	tooManyRequests int64
	retryValid      int64
	retryMissing    int64
	retryInvalid    int64
}

type statsCollector struct {
	mu               sync.Mutex
	rng              *fastRand
	measuredDuration time.Duration
	endpoints        map[string]*endpointAccumulator
	sse              sseAccumulator
	limits           limitAccumulator
}

func newStatsCollector() *statsCollector {
	return &statsCollector{
		rng:       newFastRand(0x51a7c0de),
		endpoints: make(map[string]*endpointAccumulator),
	}
}

func (s *statsCollector) reservoirSample(samples *[]time.Duration, seen int64, sample time.Duration) {
	if len(*samples) < maxLatencySamples {
		*samples = append(*samples, sample)
		return
	}
	index := s.rng.bounded(seen)
	if index < maxLatencySamples {
		(*samples)[index] = sample
	}
}

func (s *statsCollector) record(endpoint string, status int, duration time.Duration, bytes int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	acc := s.endpoints[endpoint]
	if acc == nil {
		acc = &endpointAccumulator{statuses: make(map[string]int64)}
		s.endpoints[endpoint] = acc
	}
	acc.requests++
	acc.bytes += bytes
	if status == 0 {
		acc.networkErrors++
		acc.statuses["network"]++
	} else {
		acc.statuses[strconv.Itoa(status)]++
	}
	s.reservoirSample(&acc.durations, acc.requests, duration)
}

func (s *statsCollector) sseSubscriber() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.subscribers++
}

func (s *statsCollector) sseConnected() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.connected++
}

func (s *statsCollector) sseConnectFailed() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.connectFailed++
}

func (s *statsCollector) sseEvent() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.eventsReceived++
}

func (s *statsCollector) sseNewMessage(matched bool, latency time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.newMessageEvents++
	if matched {
		s.sse.matchedEvents++
		s.reservoirSample(&s.sse.latencies, s.sse.matchedEvents, latency)
	}
}

func (s *statsCollector) sseResync() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.resyncEvents++
}

func (s *statsCollector) sseMessageSent() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.messagesSent++
}

func (s *statsCollector) setSSESetupDuration(duration time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sse.setupDuration = duration
}

func (s *statsCollector) setMeasuredDuration(duration time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.measuredDuration = duration
}

func (s *statsCollector) observeLimitResponse(resp *apiResponse) {
	if resp == nil || resp.Status != 429 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.limits.tooManyRequests++
	value := strings.TrimSpace(resp.Header.Get("Retry-After"))
	if value == "" {
		s.limits.retryMissing++
		return
	}
	seconds, err := strconv.Atoi(value)
	if err != nil || seconds <= 0 {
		s.limits.retryInvalid++
		return
	}
	s.limits.retryValid++
}

func (s *statsCollector) limitReport() LimitReport {
	s.mu.Lock()
	defer s.mu.Unlock()
	return LimitReport{
		TooManyRequests: s.limits.tooManyRequests,
		RetryAfterValid: s.limits.retryValid,
		RetryAfterMiss:  s.limits.retryMissing,
		RetryAfterBad:   s.limits.retryInvalid,
	}
}

func (s *statsCollector) report(scenario, baseURL string, vus int, elapsed time.Duration, includeSSE bool) *Report {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.measuredDuration > 0 {
		elapsed = s.measuredDuration
	}
	seconds := elapsed.Seconds()
	if seconds <= 0 {
		seconds = 0.000001
	}
	report := &Report{
		Scenario:      scenario,
		BaseURL:       baseURL,
		VUs:           vus,
		DurationSec:   math.Round(seconds*1000) / 1000,
		Endpoints:     make(map[string]*EndpointReport, len(s.endpoints)),
		ThroughputRPS: 0,
	}
	for name, acc := range s.endpoints {
		statuses := make(map[string]int64, len(acc.statuses))
		maps.Copy(statuses, acc.statuses)
		report.Endpoints[name] = &EndpointReport{
			Requests:      acc.requests,
			Statuses:      statuses,
			NetworkErrors: acc.networkErrors,
			Bytes:         acc.bytes,
			Latency:       summarizeLatencies(acc.durations),
		}
		report.TotalRequests += acc.requests
		report.NetworkErrors += acc.networkErrors
	}
	report.ThroughputRPS = math.Round(float64(report.TotalRequests)/seconds*100) / 100
	if includeSSE {
		report.SSE = &SSEReport{
			Subscribers:      s.sse.subscribers,
			Connected:        s.sse.connected,
			ConnectFailed:    s.sse.connectFailed,
			EventsReceived:   s.sse.eventsReceived,
			NewMessageEvents: s.sse.newMessageEvents,
			MatchedEvents:    s.sse.matchedEvents,
			ResyncEvents:     s.sse.resyncEvents,
			MessagesSent:     s.sse.messagesSent,
			SetupSec:         math.Round(s.sse.setupDuration.Seconds()*1000) / 1000,
			DeliveryLatency:  summarizeLatencies(s.sse.latencies),
		}
	}
	if scenario == scenarioLimits {
		report.Limits = &LimitReport{
			TooManyRequests: s.limits.tooManyRequests,
			RetryAfterValid: s.limits.retryValid,
			RetryAfterMiss:  s.limits.retryMissing,
			RetryAfterBad:   s.limits.retryInvalid,
		}
	}
	return report
}

func summarizeLatencies(samples []time.Duration) LatencyStats {
	if len(samples) == 0 {
		return LatencyStats{}
	}
	sorted := append([]time.Duration(nil), samples...)
	slices.Sort(sorted)
	var total time.Duration
	for _, sample := range sorted {
		total += sample
	}
	mean := total / time.Duration(len(sorted))
	return LatencyStats{
		Samples: len(sorted),
		MinMs:   durationMs(sorted[0]),
		P50Ms:   durationMs(percentileDuration(sorted, 0.50)),
		P95Ms:   durationMs(percentileDuration(sorted, 0.95)),
		P99Ms:   durationMs(percentileDuration(sorted, 0.99)),
		MaxMs:   durationMs(sorted[len(sorted)-1]),
		MeanMs:  durationMs(mean),
	}
}

func percentileDuration(sorted []time.Duration, fraction float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	index := max(int(math.Ceil(fraction*float64(len(sorted))))-1, 0)
	index = min(index, len(sorted)-1)
	return sorted[index]
}

func durationMs(value time.Duration) float64 {
	return math.Round(float64(value)/float64(time.Millisecond)*1000) / 1000
}

type fastRand struct {
	state uint64
}

func newFastRand(seed uint64) *fastRand {
	if seed == 0 {
		seed = 0x9e3779b97f4a7c15
	}
	return &fastRand{state: seed}
}

func (r *fastRand) next() uint64 {
	// xorshift64* is deliberate: load generation does not need crypto
	// randomness, and a per-worker PRNG avoids a shared lock.
	state := r.state
	state ^= state >> 12
	state ^= state << 25
	state ^= state >> 27
	r.state = state
	return state * 0x2545f4914f6cdd1d
}

func (r *fastRand) intn(n int) int {
	if n <= 1 {
		return 0
	}
	//nolint:gosec // n is a small positive slice bound and the result is bounded.
	return int(r.next() % uint64(n))
}

func (r *fastRand) bounded(n int64) int {
	if n <= 1 {
		return 0
	}
	//nolint:gosec // n is a positive sample count and the result is bounded.
	return int(r.next() % uint64(n))
}

func seedFromInt(value int) uint64 {
	if value <= 0 {
		return 1
	}
	return uint64(value)
}

func syntheticIP(worker int) string {
	worker %= 250 * 250
	return "10.77." + strconv.Itoa(worker/250) + "." + strconv.Itoa(worker%250+1)
}
