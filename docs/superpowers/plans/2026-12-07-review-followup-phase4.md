# Phase 4 (Backend Important batch) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the remaining backend Important findings from the review (B3, I1, I2, I3-doc, I5, I8, I10, minors, M5, L1) with tests; explicitly document the accepted-risk items (I4, I6-full, I7-fail-open, L2) instead of changing them.

**Architecture:** Small, local fixes; no transport/DB contract changes except additive admin read endpoint (BB11). Each task: failing/pinning test first, minimal implementation, affected package green. Full two-stage reviews (spec + quality) as in Phases 1–2.

**Tech Stack:** Go 1.26, GORM/SQLite, existing harnesses. No new deps. Offline (GOPROXY=off, GOCACHE=/tmp/gocache-review-phase1, /usr/local/go/bin/go).

---

### Task BB1: B3 — TrimSessions in one transaction
**Files:** `backend/store/sessions.go` (TrimSessions ~461-493, RevokeSession 348-384), test in `store/sessions_test.go`.
Model on existing `revokeAllSessionsTx` (391-448): select ids to revoke (keep newest N / keepID) → revoke in ONE txn (sessions update + push cleanup + device touch inside). Keep `keepID` semantics EXACTLY (newest kept). Idempotent retry safe.
- [ ] Failing test: concurrent trim + login under MaxSessionsPerUser → exactly N kept, no partial revocation, no SQLITE_BUSY with `-race`.
- [ ] Implement, full `./store/` green, `go vet`.

### Task BB2: I2 — SSE drop counter + resync signal
**Files:** `backend/sse/hub.go` (channelBuffer=128, select/default 353-357).
Per-connection dropped counter (atomic), surfaced in a `resync_required`-style event on next successful send OR piggybacked on heartbeat: client seeing the flag goes to `/sync` immediately. Simplest contract: counter + send `Event{Event:"resync_required"}` once when a drop happened and channel frees.
- [ ] Test: fill channel (128+ buffered sends without reader) → drop counted → flag event delivered.
- [ ] Implement, `./sse/` + transport SSE tests green.

### Task BB3: I5 — one traversal guard in filestage
**Files:** `backend/internal/filestage/filestage.go` (new `IsInsideUploads(root, path)`), callers: `transport/files.go:352-368` (replace), `service/files.go:89-107` (replace duplicate), `transport/federated.go:~843` (ADD missing check on serve path — the actual hole).
Keep semantics identical (`Rel` + `..` prefix + abs). Existing path tests must pass unchanged.
- [ ] Test: federated serve of `../../etc/passwd`-style StoragePath → rejected; normal path passes.
- [ ] Implement, `./transport/ ./service/ ./internal/...` green.

### Task BB4: minor unifications (bearerToken + IsHexString)
**Files:** helper for bearer extraction (unify `transport.go:221` TrimPrefix-only with `auth.go:490` TrimSpace(TrimPrefix) and `bots.go:37`); single `IsHexLowerOrAny`? — unify to ONE `IsHexString` in filestage (lowercase after ParseFileHash normalization already lowercases; keep both call sites compiling, same accepted inputs).
- [ ] Tests: `"Bearer  x"`/case variants pinned; hex upper/lower acceptance pinned.
- [ ] Implement, `./transport/ ./service/` green.

### Task BB5: I10 — CORS headers + SSE dup unify
**Files:** `backend/internal/server/middleware.go:18-41` + `backend/transport/transport.go:639-641` (SSE dup).
Add `Access-Control-Max-Age: 600` + `Expose-Headers: Retry-After` in ONE place both paths use; keep `"*"` dev comment. No behavior change besides the two headers.
- [ ] Test: existing CORS tests + assert the two headers.
- [ ] Implement, root + transport tests green.

### Task BB6: L1 — Permissions-Policy
One line in CSP/security headers (`geolocation=()`, `camera=()`, `microphone=()` + document why getUserMedia still works — page-level grants, not header block). Extend existing `main_test.go` security-header test (now in `internal/server/run_test.go` — find it).
- [ ] Test + 1-line implement. Root package green.

### Task BB7: M5 — untrack backend/.env
**Steps:** (1) `git log -p -- backend/.env | grep -iE "password|secret|token|key"` — if any real secret EVER committed → STOP, NEEDS_CONTEXT (rotation needed, do not proceed silently). (2) If clean: `git rm --cached backend/.env`, add `backend/.env.example` with the current non-secret keys, verify `.gitignore` covers `.env` (root already does — confirm). (3) Optional CI gate: fail if `git ls-files | grep -E '(^|/)\\.env$|prod\\.yaml|override'` — only if a natural home exists in CI workflow; otherwise document only.
- [ ] Implement, verify `git status` clean of secrets.

### Task BB8: I8 — push ctx propagation
**Files:** `backend/service/push.go:34-45`, `backend/push/push.go:82-132`, interface `service.go:31`.
Thread caller's ctx into `pushSender`/`SendToUser` (keep `pushOverallTimeout=30s` as cap via `context.WithTimeout(ctx, ...)` composition, keep semaphores). Shutdown path must still not hang (existing behavior preserved).
- [ ] Test: cancelled ctx → send aborts (no 30s wait); normal path unchanged.
- [ ] Implement, `./service/ ./push/` green.

### Task BB9: token hashing + ids fallback (accepted-risk + hardening, NO migration)
**Explicit scope (no HMAC-pepper migration — would invalidate sessions prod-wide; deferred with rationale):** (1) doc comment on `hashToken` stating the assumption (128-bit tokens, DB leak model, pepper deferred like B2); (2) `fallbackID` path: loud `slog.Warn` on first use per process (it means crypto/rand failed — operators must know); keep behavior otherwise identical.
- [ ] Tests: fallback warning fires once; hash output unchanged (golden).
- [ ] Implement, `./store/ ./internal/...` green.

### Task BB10: I7 — eviction metric (keep fail-open)
Keep the documented fail-open policy. Add: counter of evictions + debug log with rate (log at most 1/min to avoid log flood). No behavior change.
- [ ] Test: counter increments on forced overflow.
- [ ] Implement, `./ratelimit/` green.

### Task BB11: I1 — DLQ visibility (no order-semantics change)
**Explicit scope (no queue-order change — too risky for this batch):** add read-only admin endpoint listing dead letters (peer, method, path, attempts, reason, droppedAt) + count, reusing existing admin auth. Document operator runbook (where to look, what a stuck op means) in wiki `mod-federation` or deployment docs — check which page fits, 5 lines max.
- [ ] Test: dead-letter appears after maxAttempts (unit with small attempts override if testable, else cap test).
- [ ] Implement, `./transport/ ./service/ ./federation/` green.

### Task BB12: I3 + I4 + L2 + leftovers — document, don't change
Single doc task (code comments only, zero behavior change):
- I3: trust-boundary comment on `FileVisibleToServer` (peer enforces per-user ACL; inbound logs peer×fileID — check if log exists, add one line if missing).
- I4: honest `ValidateEncryptedPayload` comment (server = opaque courier; pinning is client-side; server-side verify needs protocol change — link as follow-up).
- L2: comment that HSTS/preload/proxy-narrowing is operator config (no code change).
- busy_timeout: set `_pragma busy_timeout` explicitly? Recon flags dispute with comment. DECISION: set it (fail-safe vs driver default change), keep pin test green. 5 lines.
- webhook provider per-request: move to closure at registration (cheap, no behavior change).
- botTokenPattern caption: add ONE test asserting caption redacted + no coords in push payload (code already correct per recon).
- SetWriteDeadline: no change (covered by global 30-min; add one-line comment saying so).

### Gates (Phase 4 backend batch)
- [ ] `make lint` (backend green; frontend untouched — quick biome/eslint no-op check optional)
- [ ] `make test` full (backend race + frontend vitest — frontend unchanged but run anyway)
- [ ] `make frontend:e2e` 15/15 (backend changed → mandatory)
- [ ] Report: per-item done/deferred with rationale; explicit list of accepted-risk items (B2-style)

---

## Self-review
1. **Spec coverage:** B3✔ I1✔(visibility, not reorder) I2✔ I3✔(doc+log) I4✔(doc) I5✔ I6✔(doc+log) I7✔(metric) I8✔ I10✔ L1✔ M5✔ minors✔ L2✔(doc). No placeholders: exact files/lines/commands from recon.
2. **Risk control:** no contract changes except additive admin GET; no migrations; no session invalidation; outbox order untouched; all behavior changes are additive headers/metrics/logs.
3. **Type consistency:** no new cross-package types except admin DTO (define next to endpoint).
