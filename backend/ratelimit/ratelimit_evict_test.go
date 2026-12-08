package ratelimit

// Pin-тест BB10: переполнение maxEntries вытесняет самую старую запись
// и считает вытеснения. Политика вытеснения НЕ меняется — только счётчик.

import (
	"testing"
	"time"
)

func TestEvictionCounterCountsOverflow(t *testing.T) {
	rl := New(5, time.Minute, 2)
	defer rl.Close()

	if got := rl.Evicted(); got != 0 {
		t.Fatalf("Evicted() = %d, want 0 before overflow", got)
	}

	if !rl.Allow("a") {
		t.Fatal("a: first request blocked")
	}

	if !rl.Allow("b") {
		t.Fatal("b: first request blocked")
	}

	if got := rl.Evicted(); got != 0 {
		t.Fatalf("Evicted() = %d, want 0 while within capacity", got)
	}

	// Третий ключ при maxEntries=2 — переполнение: одна самая старая
	// запись вытесняется (fail-open), счётчик становится 1.
	if !rl.Allow("c") {
		t.Fatal("c: fresh key denied during overflow (fail-open must allow)")
	}

	if got := rl.Evicted(); got != 1 {
		t.Fatalf("Evicted() = %d, want 1 after one overflow eviction", got)
	}

	// Поведение лимитера то же: карта ограничена maxEntries.
	rl.mu.Lock()
	n := len(rl.entries)
	rl.mu.Unlock()

	if n > 2 {
		t.Fatalf("entries = %d, want at most maxEntries=2", n)
	}
}
