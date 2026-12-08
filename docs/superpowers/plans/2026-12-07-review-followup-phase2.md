# Phase 2 (Libraries + Shared Cores) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the two remaining duplication cores (busy checks, federated proxy) with single shared implementations, and move one-shot DB migrations under version control.

**Architecture:** Behavior-preserving refactors (no REST/SSE/E2EE format changes); one new external dependency (goose, pinned v3.30.2); each task ends green on affected packages; phase ends with `make lint`, `make test`, `make frontend:e2e`.

**Tech Stack:** Go 1.26 (chi, Huma, GORM, glebarez/sqlite), pressly/goose v3.30.2, existing repo harnesses.

**Decisions carried in (do not relitigate):**
- P2.1 chi RequestID — DROPPED. Evidence: chi accepts any inbound ID (no validation), sets no response header, keeps its own ctx key (downstream `httputil.GetRequestID` would go blind), and generates `host/b64-000001` IDs (hostname leak, `/` fails our charset). Wrapping chi to preserve behavior keeps ~80 of our 98 lines. Custom middleware stays.
- B2 (Phase 1) — in-memory codes are accepted risk, documented.

---

## File structure

| File | Responsibility in this phase |
|---|---|
| `backend/service/call_busy.go` (new) | `mediaBusy` predicate: one media session per user |
| `backend/service/calls.go` | StartCall/AcceptCall/startFederatedCall migrate to `mediaBusy`, codes unchanged |
| `backend/service/calls_federated.go` | HandleFederatedInvite/acceptFederatedCall migrate to `mediaBusy` |
| `backend/service/group_calls.go` | `checkGroupCallCallerBusy` becomes thin wrapper (or call sites use `mediaBusy` directly) |
| `backend/service/group_calls_federated.go` | Join proxy migrates to `mediaBusy` + `doSignedFederated` + unified mapper |
| `backend/service/*_test.go` (busy/calls/group) | Predicate unit test; existing busy tests must pass unchanged |
| `backend/service/federated_proxy.go` (new) | `doSignedFederated` helper: signed request + capped body + typed StatusError |
| `backend/store/migrations/*.go` (new, goose) | One version per existing one-shot step (see P2.2) |
| `backend/store/db.go` | `InitDB`: replace migrate-call sequence with `goose.Up`; keep AutoMigrate ONLY as migration #1 content |
| `backend/store/migrations_test.go` (new) | Fresh + double-Up (no-op) + upgrade path |

---

### Task P2.2: goose migrations (GATED — needs `go get` first)

**Gate (user runs, has network):**
```bash
cd /home/ilya/Projects/fast_chat/.worktrees/review-phase1/backend && go get github.com/pressly/goose/v3@v3.30.2 && go mod tidy && go build ./...
```
Report back `go build` result. Only then dispatch the implementer.

**Files:**
- Modify: `backend/store/db.go`, `backend/go.mod`, `backend/go.sum`
- Create: `backend/store/migrations/` + `backend/store/migrations_test.go`

- [ ] **Step 0 (spike, FIRST): dialect check.** Write a throwaway test (delete after): open our sqlite DSN via `gorm.Open(sqlite.Open(...))`, take `sqlDB, _ := db.DB()`, `goose.SetDialect("sqlite3")`, run `goose.Up` with ONE trivial migration (create temp table). If the driver/dialect pair fails → STOP, return BLOCKED with the exact error (fallback: hand-rolled `schema_migrations`, needs user decision — do NOT invent it silently).
- [ ] **Step 1: failing test** in `backend/store/migrations_test.go`: fresh temp DB → run migrations entrypoint → assert `goose` version table exists and latest version applied; run twice → second is no-op; assert all tables from today's AutoMigrate list exist (`User`, `Session`, `Chat`, `Message`, `GroupCall`, ... — copy the model list from `db.go`).
- [ ] **Step 2: run to verify it fails** (no entrypoint yet). `GOCACHE=/tmp/gocache-review-phase1 TZ=America/New_York go test -race -count=1 ./store/ -run TestMigrations -v` → FAIL (undefined).
- [ ] **Step 3: implement.** Create `backend/store/migrations/` with ordered Go migrations (up-only, no down logic beyond table drops where trivial — goose requires a Down func; make it explicit no-op with comment where irreversible):
  1. `00001_baseline.go`: the full current AutoMigrate model list + `createIndexes` content (exactly as `InitDB` does today).
  2. `00002_legacy_user_columns.go`: `migrateLegacyUserColumnNames` body.
  3. `00003_chat_last_read.go`: `backfillChatLastReadAt` body.
  4. `00004_delete_noemail_users.go`: the `email = '' OR NULL` delete.
  5. `00005_legacy_token_mirror.go`: `migrateLegacyUserColumns` body.
  6. `00006_thread_id.go`: `backfillMessageThreadID` body.
  7. `00007_utc_normalize.go`: `normalizeTimestampsToUTC` body.
  8. `00008_frozen_repair.go`: `repairFrozenUpdatedAt` body.
  Move bodies verbatim (same SQL/GORM calls, package-adjusted); `InitDB` becomes: open → `goose.Up(sqlDB, migrations dir/embed)` → done. Delete the old direct calls. Embed via `go:embed` or goose `AddMigrationContext` — pick what compiles against v3.30.2 API (check `go doc github.com/pressly/goose/v3` after get).
- [ ] **Step 4: green.** Same test command → PASS. Full `./store/` suite PASS (existing tests must pass unchanged — they use InitDB or test DBs; if a test builds schema by hand, leave it). `go vet ./store/`.
- [ ] **Step 5: commit** (AGENTS.md note: only with explicit user command).

### Task P2.3: unified CallBusyPolicy

**Files:**
- Create: `backend/service/call_busy.go`
- Modify: `backend/service/calls.go`, `calls_federated.go`, `group_calls.go`, `group_calls_federated.go`
- Test: new `TestMediaBusy` + all existing busy/call/group tests unchanged

- [ ] **Step 1: recon (read, no changes).** List every busy decision point with its current predicate + returned code: `calls.go:146` (caller group→BusyCaller), `:159` (callee group→BusyCallee), `:199` (which check? read it), AcceptCall `userInGroupCall` (code?), `calls_federated.go:59` (shadow conflict→BusyCallee), `:203/:210` (read), `:514` (read), `group_calls.go:163,191` (via checkGroupCallCallerBusy→BusyCaller), `group_calls_federated.go:360` (read). Note which check direct-registry vs group.
- [ ] **Step 2: failing test** (new file or `calls_test.go` — follow nearest busy test): `mediaBusy(ctx, userID, exceptChatID)` table: live direct call→true; ended direct→false; federated shadow ringing→true; live group call→true (owned + replica snapshot); exceptChatID skips that chat only; no sessions→false.
- [ ] **Step 3: run red** → FAIL (undefined).
- [ ] **Step 4: implement** in `backend/service/call_busy.go`:
```go
// mediaBusy reports whether userID already holds a live media session:
// a non-ended direct call (local or federated shadow, via CurrentCall)
// or any live group call except exceptChatID. Rejoining exceptChatID is
// idempotent and never counts as busy.
func (s *Service) mediaBusy(ctx context.Context, userID, exceptChatID string) bool
```
Body = today's `checkGroupCallCallerBusy` logic (CurrentCall non-ended → true; else `userInGroupCallExcept`). Migrate call sites: replace `userInGroupCall(ctx, X)` / `userInGroupCallExcept` / inline CurrentCall checks with `mediaBusy`, KEEPING each site's existing error code (caller-side→ErrBusyCaller, callee-side→ErrBusyCallee). `checkGroupCallCallerBusy` becomes a thin wrapper or is inlined at its 2 sites (delete if unused — compiler verifies).
- [ ] **Step 5: green.** `go test -race -count=1 ./service/ -run 'TestBusy|TestCall|TestGroupCall|TestFederat' -v` then full `./service/`. `go vet`.
- [ ] **Step 6: commit** (AGENTS.md note).

### Task P2.4: federated proxy helper + unified error mapper

**Files:**
- Create: `backend/service/federated_proxy.go`
- Modify: `backend/service/group_calls_federated.go` (join/read/key flows + delete 2 wrapper mappers), `calls_federated.go` if it shares the request boilerplate (check; only unify what is identical)
- Test: existing federated tests must pass unchanged + one unit test for the mapper matrix

- [ ] **Step 1: recon.** Read `group_calls_federated.go:150-520`: extract the repeated request boilerplate (membership check → sign → POST → StatusError → map → cache replica) in join, read, key-put, key-get, event paths. Count `mapFederatedGroupCallError{,For}` definitions + call sites.
- [ ] **Step 2: failing test** for the mapper matrix: table of owner codes (`group-call-full`, `group-call-ended`, `busy-caller`, `not-participant`, `chat-not-found`, `group-call-key-not-found/stale`, uncoded 404 + keyOperation true/false, non-StatusError passthrough) → single `mapFederatedGroupCallError(err, keyOperation bool)`.
- [ ] **Step 3: run red** → FAIL.
- [ ] **Step 4: implement.** New `doSignedFederated(ctx, domain, method, path string, body any) (body []byte, status int, err error)` in `federated_proxy.go` covering the identical boilerplate ONLY (do not force-fit differing flows — leave bespoke parts at call sites). Delete wrapper mappers, keep ONE `mapFederatedGroupCallError(err, keyOperation bool)`, update call sites. Error codes and messages unchanged (transport contract frozen).
- [ ] **Step 5: green.** Full `./service/` + `./transport/` suites. `go vet`.
- [ ] **Step 6: commit** (AGENTS.md note).

### Task Gates (Phase 2)
- [ ] `make lint` (backend/frontend/sdk; python needs uvx — environment-limited, pre-existing)
- [ ] `make test` (full)
- [ ] `make frontend:e2e` (15/15)
- [ ] Report: deviations, T6-fallback re-confirmation (no auto-rejoin — unchanged by Phase 2), commit hygiene (explicit file list, never `git add -A` — node_modules symlink)

---

## Self-review
1. **Spec coverage:** approved Phase-2 spec items — chi (dropped w/ evidence ✔), goose (gated ✔), CallBusyPolicy (P2.3 ✔), federation/proxy (P2.4 ✔). Gates ✔.
2. **No placeholders:** exact file paths, signatures, commands, expected outputs; recon steps name precise line windows; goose API uncertainty isolated to a spike step with BLOCKED-escape (v3.30.2 API checked via `go doc` after get).
3. **Type consistency:** `mediaBusy(ctx, userID, exceptChatID string) bool`; `doSignedFederated` returns raw body+status (mapper stays separate, as today).
