package store

import (
	"context"
	"testing"
	"time"
)

// The statistics pass runs when there are none, then waits for age or growth
// before running again: ANALYZE holds the write lock, so it must not run on
// every check.
func TestRefreshPlannerStatistics(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()

	if got := statRows(t, s); got != 0 {
		t.Fatalf("a fresh database carries planner statistics: %d", got)
	}

	run := func() {
		t.Helper()

		if err := s.refreshPlannerStatistics(ctx); err != nil {
			t.Fatal(err)
		}
	}

	runs := func() int {
		_, count := s.plannerStatisticsState()

		return count
	}

	run()

	if got := statRows(t, s); got == 0 {
		t.Fatal("the first pass did not create the statistics")
	}
	if runs() != 1 {
		t.Fatalf("runs = %d, want 1 after the first pass", runs())
	}

	// The database has not grown and the statistics are fresh: no second pass.
	run()
	if runs() != 1 {
		t.Fatalf("runs = %d, want the fresh pass to be reused", runs())
	}

	// Growth reaches the threshold: the counts are based on a much smaller
	// database, so they are refreshed.
	s.plannerMu.Lock()
	s.plannerPages = 1
	s.plannerMu.Unlock()

	run()
	if runs() != 2 {
		t.Fatalf("runs = %d, want a pass after the growth", runs())
	}

	// Age reaches the limit even without growth.
	s.plannerMu.Lock()
	s.plannerAt = time.Now().UTC().Add(-plannerStatsMaxAge - time.Minute)
	s.plannerMu.Unlock()

	run()
	if runs() != 3 {
		t.Fatalf("runs = %d, want a pass after the age limit", runs())
	}

	run()
	if runs() != 3 {
		t.Fatalf("runs = %d, want no pass right after a refresh", runs())
	}
}

// RunPlannerStatistics analyses the database right away instead of waiting
// for the first tick, and stops with its context.
func TestRunPlannerStatisticsAnalysesOnStart(t *testing.T) {
	s := newTestStore(t)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})

	go func() {
		defer close(done)
		s.RunPlannerStatistics(ctx, time.Hour)
	}()

	deadline := time.Now().Add(5 * time.Second)
	for statRows(t, s) == 0 {
		if time.Now().After(deadline) {
			cancel()
			<-done
			t.Fatal("the worker did not analyse the database on start")
		}
		time.Sleep(time.Millisecond)
	}

	cancel()
	<-done
}
