package store

import (
	"context"
	"log/slog"
	"time"
)

// Planner statistics: SQLite's query planner works without any, but some
// shapes need the row counts to pick the right index. Measured on 300k
// messages, the read-status delta went from 26ms to 0.12ms and the reaction
// aggregate delta from 20ms to 2.5ms once ANALYZE had run.
//
// PRAGMA analysis_limit must not be used here: limited sampling reads only the
// first N entries of each index, and on a skewed key that is misleading. On
// the same data it reported 1001 rows per thread key where the true number is
// 300 000, which sent the message delta back to a full scan of the chat
// (170ms instead of 2ms). The full pass costs about 380ms per 300k rows.
const (
	// plannerStatsMaxAge bounds how stale the statistics may get while the
	// database keeps its size.
	plannerStatsMaxAge = 24 * time.Hour
	// plannerStatsGrowth re-runs the pass after the database grew by this
	// factor, so a busy instance does not wait a full day for fresh counts.
	plannerStatsGrowth = 1.5
	// plannerStatsInterval is how often the worker checks the two conditions.
	// ANALYZE takes the write lock for the length of the pass, so the check
	// must not run on a short timer.
	plannerStatsInterval = time.Hour
)

// RunPlannerStatistics keeps the planner statistics fresh: it runs ANALYZE
// when the database has none, when they are older than a day, or when the
// database has grown by half. The first pass happens right away, so a fresh
// instance is analyzed before its first busy hour.
func (s *Store) RunPlannerStatistics(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = plannerStatsInterval
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		if err := s.refreshPlannerStatistics(ctx); err != nil {
			slog.Warn("planner statistics could not be refreshed", "err", err)
		}

		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// refreshPlannerStatistics runs ANALYZE if the statistics are missing, stale
// or based on a much smaller database.
func (s *Store) refreshPlannerStatistics(ctx context.Context) error {
	var haveStats int64
	if err := s.db.WithContext(ctx).
		Raw("SELECT count(*) FROM sqlite_master WHERE name = 'sqlite_stat1'").
		Scan(&haveStats).Error; err != nil {
		return err
	}

	var pages int64
	if err := s.db.WithContext(ctx).Raw("PRAGMA page_count").Scan(&pages).Error; err != nil {
		return err
	}

	s.plannerMu.Lock()
	lastRun, lastPages := s.plannerAt, s.plannerPages
	s.plannerMu.Unlock()

	due := haveStats == 0 ||
		time.Since(lastRun) >= plannerStatsMaxAge ||
		float64(pages) >= plannerStatsGrowth*float64(lastPages)
	if !due {
		return nil
	}

	started := time.Now()

	if err := s.db.WithContext(ctx).Exec("ANALYZE").Error; err != nil {
		return err
	}

	s.plannerMu.Lock()
	s.plannerAt = time.Now().UTC()
	s.plannerPages = pages
	s.plannerRuns++
	s.plannerMu.Unlock()

	slog.Info("planner statistics refreshed", "pages", pages, "took", time.Since(started).Round(time.Millisecond))

	return nil
}

// plannerStatisticsState reports when the last pass ran and how many runs
// happened, for the tests and for diagnostics.
func (s *Store) plannerStatisticsState() (time.Time, int) {
	s.plannerMu.Lock()
	defer s.plannerMu.Unlock()

	return s.plannerAt, s.plannerRuns
}
