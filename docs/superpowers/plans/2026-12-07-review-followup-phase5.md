# Phase 5 (Test gaps + audits) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the original review's remaining test gaps and run the deferred architectural audits, without destabilizing green code.

**Architecture:** 5A = additive tests + mechanical component splits only (no behavior change). 5B = audited refactors, each with a recon-first step that may downgrade scope to "documented decision" with evidence. Full two-stage review (spec + quality) for behavior-adjacent work; combined review for pure moves/additive tests.

**Tech Stack:** Go 1.26 + Vitest + Playwright (existing e2e harness: `frontend/e2e/*.e2e.ts`, `playwright.config.ts`). No new deps. Offline (GOPROXY=off).

---

### Task 5A.1: transport/sync_test.go (NEW)
**Recon:** `backend/transport/sync.go` = `syncPageLimit` + `RegisterSync`. Test the transport layer: default/limit capping, invalid cursor → 400 (not 500), auth required, response shape matches `syncPage` contract (cursor echo, `hasMore` semantics per `dec-sync-page-cursor`).
- [ ] Failing test first (table-driven, mirror existing transport test harness — find nearest `*_test.go` in transport/).
- [ ] Implement test only (no prod change unless a bug surfaces — then STOP, file as separate defect, do not fix inline).
- [ ] `go test -race ./transport/`, `go vet`, `golangci-lint` on file.

### Task 5A.2: crypto known-answer vectors (frontend)
**Recon:** `crypto.ts` / `file-crypto.ts` use libsodium (sealed boxes, file keys). Check existing `e2ee.test.ts` / `chat-encrypt.test.ts` coverage; add a vectors test file with FIXED keys/nonces/plaintexts asserting exact ciphertext bytes (libsodium deterministic given nonce+key — no randomness inside the test).
- [ ] Vectors test (seal/open round-trip + tamper bit-flip → reject).
- [ ] `vitest run` the crypto files green; no prod change.

### Task 5A.3: E2E admin panel
**Recon first:** playwright config, how existing e2e boots admin user (check `e2e/*.e2e.ts` auth helper + whether an admin seed exists; if the harness can't create admins, STOP and report BLOCKED with what's missing).
- [ ] E2E: admin bans user → banned login fails; admin promotes → admin page accessible; audit log row appears.
- [ ] `make frontend:e2e` file green in isolation; full suite green at gates.

### Task 5A.4: E2E backup-restore multi-device + rekey-409 regression
Two independent tests, one task:
- (a) Backup-restore: device A encrypts, backup exported; wipe storage; restore on device B (or same profile) → history readable. Reuse `backup-gate.ts` helper if suitable.
- (b) Rekey race: two concurrent `group_call_*` SSE/key updates → exactly one winner, loser does NOT `leave()` the room (service-level if e2e is flaky — decide by recon: prefer e2e, fall back to service test with justification).
- [ ] Both green in isolation; document any flake-mitigation (retries/waits, no bare sleeps).

### Task 5A.5: frontend monsters split (max 3 files, mechanical only)
Candidates (verify sizes first): `useMessageSender.ts` (674), `calls/callManager.ts` (892), `components/chat/MessageBubble.tsx` (707), `ChatList.tsx` (677), `useChatInteraction.ts` (628), `InputBar.tsx` (589), `e2ee/keyLocks.ts` (840), `sync/outbox.ts` (664), `hooks/useSseEvents.ts` (663).
**Rule:** split ONLY where a clean domain boundary exists (verified by grep: disjoint symbol clusters, no shared closures). Otherwise LEAVE and document why (one line per skipped file). Hard cap: 3 files. Barrel/re-export pattern as in 3B to keep importers untouched.
- [ ] Per chosen file: move verbatim, tsc + biome/eslint clean, related vitest green, importer diff empty.
- [ ] Skip-list with reasons for the rest.

### Task 5B.1: service/bots.go split (1068, 34 funcs)
Mirror 3A.4's transport/bots split: `bots_manage/messages/files/misc` (or by recon). Verbatim moves, same package. Full `./service/` green.

### Task 5B.2: config.go split (1128, mostly structs)
Split by domain: `config/{server,db,ice,livekit,email,federation,push,admin}.go` as recon dictates (types stay together with their validate funcs). Verbatim moves. Full `./config/` green (existing tests must pass unmodified).

### Task 5B.3: hermes adapter split (check size first)
If `integrations/hermes-fastchat/adapter.py` > 800 lines: split storage/dispatch/tools (Python, keep imports working, run `hermes:test`). Else document skip.

### Task 5B.4: SDK conformance
Recon `sdk/typescript/{src,test}` + `sdk/python/{fastchat_bot,tests}`: list both public API surfaces; where they provably match, add ONE conformance test asserting the shared method set (or a generated parity table committed as doc). If surfaces fundamentally differ (different transports), downgrade to documented gap matrix — do NOT force-fit.
- [ ] Deliverable is either a passing conformance test or a written gap matrix in `docs/`.

### Task 5B.5: decisions, not code (Mantine, workbox, presence, GORM, wiki)
Each gets a short ADR appended to the relevant wiki page or `docs/` (not code changes):
- Mantine 9 + React 19: audit (check peer deps, known issues) → decision: freeze/upgrade/migrate (recommendation with evidence).
- workbox 7 (maintenance mode): decision freeze + no-new-usage rule.
- `Store` presence counters → separate package? Only if recon shows clean boundary + tests exist; else decision + follow-up.
- GORM hot paths: measure (which queries are hot? EXPLAIN on message list/sync paths) → convert ONLY if a query is provably slow; otherwise documented "no action, here's the data".
- Wiki: fix stale mod-backend federated-groups note + regenerate index + run wiki lint if available.
- [ ] ADRs written; any code change from this task goes through the normal implement→review loop (none expected except possibly presence split).

### Gates (Phase 5)
- [ ] `make lint` (backend/frontend/sdk; python blocked on uvx — pre-existing env limitation, document)
- [ ] `make test` full
- [ ] `make frontend:e2e` 15/15
- [ ] Commit per sub-phase (5A, then 5B) after green gates; report lists done vs documented-deferred with evidence.
