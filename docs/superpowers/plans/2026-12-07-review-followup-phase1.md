# Phase 1 (Bugs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the Phase-1 bug batch from the review (B1, B4–B10, fail-closed CORS/TURN, fileKeys invariant, B2 doc) with a failing test first for every fix.

**Architecture:** Minimal, behavior-preserving fixes in place; no refactors, no API/SSE/E2EE format changes. Each task ends green on the affected package; the whole phase ends with `make lint`, `make test`, `make frontend:e2e`.

**Tech Stack:** Go 1.26 (chi, Huma, GORM, SQLite), React 19 + TypeScript + Vitest, existing repo harnesses.

---

## File structure

| File | Responsibility in this phase |
|---|---|
| `backend/main.go` | B1: `closeAll` closes all 11 limiters (reflection loop); B9-test: `contentSecurityPolicyForSources` pins LiveKit origin |
| `backend/main_test.go` | B1 test (double close, all fields); B9 test (CSP contains LiveKit origin, invalid source dropped) |
| `backend/service/calls.go` | B4: `forwardEndedToRemote` via durable `queueFederation`, remove sync `Request` + unused timeout const |
| `backend/service/calls_federated_test.go` | B4 test: ended report enqueued, not sent inline (reuse file's existing fake) |
| `backend/service/files.go` | B5: quota re-check inside `fileMu`; new `CreateUploadedFile` service method holding the lock across quota-check + record insert |
| `backend/service/files_test.go` | B5 test: parallel uploads over quota → exactly one wins |
| `backend/transport/files.go` | B5: route new-record insert through `CreateUploadedFile`; keep early `EnsureUploadQuota` as fast-path |
| `backend/config/config.go` | Fail-closed: `CORS *` + static TURN rejected when `public_domain` is set (new sentinel errors, `ErrUnsafeDebugEmail` precedent) |
| `backend/config/config_test.go` | Fail-closed tests (table-driven, mirror existing cases) |
| `backend/store/codes.go` | B2: comment — in-memory by design, restart invalidates pending codes |
| `frontend/src/calls/callManager.ts` | B6: generation guard in `flushOutgoingCandidates`; B7: switchCamera rollback on stale generation |
| `frontend/src/calls/callManager.test.ts` | B6 test (hangup mid-flush sends nothing), B7 test (stale switch restores old track, `cameraOn` truthful) |
| `frontend/src/hooks/useGroupCall.ts` | B8: ended-branch resets `callRef`/`pendingKeyRef`/`joiningCallIdRef` + `setCall(null)`; rejoin with backoff guarded by `joinGenerationRef` (default), delete flag only as fallback |
| `frontend/src/hooks/useGroupCall.test.ts` | B8 tests: ended cleanup ignores later `group_call_updated`; rejoin respects generation |
| `frontend/src/hooks/useMessages.ts` | B10: chunked `Promise.all` decrypt (chunks of 20) with `alive` checks; signature join stays |
| `frontend/src/hooks/useMessages.test.ts` | B10 test: 2k-message history decrypts and renders (existing harness) |
| `frontend/src/calls/groupCallSession.ts` | B9: `errorCode` maps `SecurityError`/CSP DOMException → `"csp"` |
| `frontend/src/calls/groupCallSession.test.ts` | B9 test for the new mapping |
| `frontend/src/locales/en.json`, `ru.json` | B9: `call.error.csp` keys after `call.error.livekitDown` |
| `frontend/src/e2ee/chat-encrypt.test.ts` (or `crypto` test) | fileKeys invariant test: serialized outgoing message carries no key bytes outside ciphertext |
| `docs/wiki/wiki/pages/flow-request-auth.md` | B2: one line — email codes do not survive restart, resend is the path |

---

### Task 1: B1 — closeAll closes every limiter

**Files:**
- Modify: `backend/main.go` (`closeAll`)
- Test: `backend/main_test.go`

- [ ] **Step 1: Write the failing test.** Append to `backend/main_test.go`:

```go
func TestCloseAllClosesEveryLimiter(t *testing.T) {
    l := newLimiters(testConfigForLimiters(t))
    l.closeAll()
    // Idempotent: shutdown paths must not panic on double close.
    l.closeAll()
}
```

Use the same minimal `config.Config` construction the existing limiter tests use (open the rate-limit setup in `main_test.go` / `main.go:newLimiters` and copy the fields). If no helper exists, build `&config.Config{}` and set only the `RateLimits` fields `newLimiters` reads.
Expected before fix: passes (the bug is silent) — so additionally add the regression guard below; the test documents the contract.

- [ ] **Step 2: Replace `closeAll` with a reflection loop so the next added limiter cannot be forgotten:**

```go
func (l *limiters) closeAll() {
    if l == nil {
        return
    }
    v := reflect.ValueOf(l).Elem()
    for i := 0; i < v.NumField(); i++ {
        if rl, ok := v.Field(i).Interface().(*ratelimit.RateLimiter); ok && rl != nil {
            rl.Close()
        }
    }
}
```

Add `"reflect"` to the imports of `backend/main.go`. Delete the hand-written slice.

- [ ] **Step 3: Run the tests.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 . -run 'TestCloseAll|TestShutdown' -v`
Expected: PASS.

- [ ] **Step 4: Commit.**

```bash
git add backend/main.go backend/main_test.go
git commit -m "fix: close every rate limiter on shutdown"
```

Note: commit only with the user's explicit command per AGENTS.md; prepare the change, ask, then commit.

### Task 2: B4 — ended report via durable outbox

**Files:**
- Modify: `backend/service/calls.go` (`forwardEndedToRemote`)
- Test: `backend/service/calls_federated_test.go`

- [ ] **Step 1: Locate the existing fake.** Open `backend/service/calls_federated_test.go`, find the fake implementing `federationEnqueuer` (the `Post`/`Patch`/`Delete` capture fake), note its type name and how assertions read captured ops.

- [ ] **Step 2: Write the failing test** in the same file, reusing that fake:

```go
func TestForwardEndedToRemoteEnqueuesDurably(t *testing.T) {
    // Arrange: service with fake federationEnqueuer, a call with one remote party.
    // Act: end the call.
    // Assert: fake.Post received path "/api/federated/calls/<id>/ended"
    // with body {"reason": <reason>} for the remote domain — and no inline
    // HTTP request was attempted (fake RoundTripper would fail the test).
}
```

Mirror the arrange/act of the nearest existing `forwardEndedToRemote` or end-call test in that file.

- [ ] **Step 3: Run test to verify it fails.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 ./service/ -run TestForwardEndedToRemoteEnqueuesDurably -v`
Expected: FAIL (no Post captured / inline request attempted).

- [ ] **Step 4: Replace the body of `forwardEndedToRemote`.** Keep the `seen`/domain loop, replace the sync `Request` with:

```go
s.queueFederation(ctx, remote, http.MethodPost, "/api/federated/calls/"+call.ID+"/ended", body)
```

`forwardEndedToRemote` currently takes no ctx — take it from the caller (`EndCall` path) or use `context.Background()` with a comment, matching how `postEphemeralGroupCallEvent` detaches with `context.WithoutCancel`. Prefer threading the caller ctx. Delete `federationCallReportTimeout` if nothing else references it (compiler verifies); fix imports.

- [ ] **Step 5: Run package tests.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 ./service/ -v 2>&1 | tail -n 5`
Expected: all PASS.

- [ ] **Step 6: Commit** (same AGENTS.md note as Task 1).

### Task 3: B5 — quota checked under fileMu

**Files:**
- Modify: `backend/service/files.go` (quota re-check + new `CreateUploadedFile`), `backend/transport/files.go` (route insert through it)
- Test: `backend/service/files_test.go`

- [ ] **Step 1: Write the failing test** in `backend/service/files_test.go`, reusing the file's service/store harness:

```go
func TestParallelUploadsRespectQuota(t *testing.T) {
    // Arrange: user with maxUnattachedFileBytes nearly exhausted; two
    // distinct uploads each fitting alone but exceeding together.
    // Act: run both uploads concurrently (t.Parallel-style goroutines + WaitGroup).
    // Assert: exactly one succeeds, the other gets ErrUploadQuotaExceeded.
}
```

- [ ] **Step 2: Run test to verify it fails.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 ./service/ -run TestParallelUploadsRespectQuota -v`
Expected: FAIL (both succeed).

- [ ] **Step 3: Implement.** In `backend/service/files.go`:
  1. Add `CreateUploadedFile(ctx, params) (model.File, error)` that takes `s.fileMu`, re-checks `UnattachedFileBytes` + size against `maxUnattachedFileBytes` inside the lock, then calls `s.store.SaveFileEncrypted` and returns `ErrUploadQuotaExceeded` on overflow.
  2. In `DedupFileByHash`, on the miss path (after the two lookups, still under `s.fileMu`), re-check quota the same way before returning `Deduped=false`.
  3. In `backend/transport/files.go`, replace the direct `st.SaveFileEncrypted` call (line ~470) with `svc.CreateUploadedFile`. Keep the early `EnsureUploadQuota` call as a cheap fast-path (it runs before staging bytes).

- [ ] **Step 4: Run package + transport tests.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 ./service/ ./transport/ 2>&1 | tail -n 5`
Expected: all PASS.

- [ ] **Step 5: Commit** (AGENTS.md note).

### Task 4: B6 — generation guard in flushOutgoingCandidates

**Files:**
- Modify: `frontend/src/calls/callManager.ts`
- Test: `frontend/src/calls/callManager.test.ts` (harness: `fakeApi`, `FakePeerConnection`, `stubMedia`, `incoming` from `./callTestUtils.ts`)

- [ ] **Step 1: Write the failing test:**

```ts
it("does not send queued candidates after hangup", async () => {
  const api = fakeApi();
  const manager = createCallManager(api);
  const started = manager.start("chat-1");
  manager.hangup("hangup");
  await started;
  expect(api.sendCallIce).not.toHaveBeenCalled();
});
```

Adjust to the real `start`/`hangup` signatures in `callManager.ts` (same as the existing "creates an offer" test at the top of the file). The point: candidates queued before the answer must not be sent once the generation changed.

- [ ] **Step 2: Run test to verify it fails.**

Run: `cd frontend && npx vitest run src/calls/callManager.test.ts`
Expected: FAIL on the new test.

- [ ] **Step 3: Implement.** In `flushOutgoingCandidates`, capture the generation first and bail per candidate:

```ts
async function flushOutgoingCandidates(ctx: CallContext, api: CallApi) {
  if (ctx.callId === undefined) return;
  const generation = ctx.generation;
  const callId = ctx.callId;
  const queued = ctx.outgoingCandidates;
  ctx.outgoingCandidates = [];
  for (const candidate of queued) {
    if (ctx.generation !== generation) return;
    try {
      await api.sendCallIce(api.token, callId, candidate);
    } catch {
      // The connection has other candidates.
    }
  }
}
```

Verify `ctx.generation` exists on `CallContext` (the `start` catch-path already compares `ctx.generation !== generation`).

- [ ] **Step 4: Run test to verify it passes.**

Run: `cd frontend && npx vitest run src/calls/callManager.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit** (AGENTS.md note).

### Task 5: B7 — switchCamera rollback on stale generation

**Files:**
- Modify: `frontend/src/calls/callManager.ts` (`switchCamera` region ~700–745)
- Test: `frontend/src/calls/callManager.test.ts`

- [ ] **Step 1: Write the failing test** (reuse `stubMedia` + fake peer harness; force `stillActive()` false after `replaceTrack` — e.g. hangup mid-switch, mirroring how existing camera tests simulate):

```ts
it("restores the old track when the switch goes stale", async () => {
  // Arrange: active call with camera on; begin switchCamera; end generation mid-flight.
  // Assert: sender.track is the original track (not a stopped one) and cameraOn matches reality.
});
```

- [ ] **Step 2: Run test to verify it fails.**

Run: `cd frontend && npx vitest run src/calls/callManager.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Capture the current track before replacing, roll back on the stale branch:

```ts
const sender = ctx.peer?.getSenders().find((c) => c.track?.kind === "video");
const oldTrack = sender?.track ?? null;
if (sender !== undefined) {
  try {
    await sender.replaceTrack(newTrack);
  } catch (error) {
    newTrack.stop();
    throw error;
  }
  if (!stillActive()) {
    try {
      await sender.replaceTrack(oldTrack);
    } catch {
      // Best-effort: the peer is gone anyway.
    }
    newTrack.stop();
    ctx.cameraOn = oldTrack !== null && oldTrack.enabled;
    notify();
    return;
  }
}
```

Keep the happy path untouched.

- [ ] **Step 4: Run test to verify it passes.**

Run: `cd frontend && npx vitest run src/calls/callManager.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit** (AGENTS.md note).

### Task 6: B8 — group-call ended cleanup + rejoin backoff

**Files:**
- Modify: `frontend/src/hooks/useGroupCall.ts`
- Test: `frontend/src/hooks/useGroupCall.test.ts`

- [ ] **Step 1: Write the failing tests:**

```ts
it("ignores group_call_updated after the call ended", async () => {
  // Arrange: joined call; drive manager phase to "disconnected" (non-duplicate).
  // Act: emit group_call_updated for the same call id.
  // Assert: banner state stays ended; no resubscribe/join attempted.
});
```

- [ ] **Step 2: Run tests to verify they fail.**

Run: `cd frontend && npx vitest run src/hooks/useGroupCall.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement cleanup.** In the `attachManager.onChange` ended branch (next to the `DUPLICATE_IDENTITY` branch that already does `setCall(null)`), reset the same refs `leave()` clears: `callRef.current = null`, `pendingKeyRef.current = null`, `joiningCallIdRef.current = null`, then `setCall(null)` + `setPhase("ended")`. Then implement rejoin (default): on transient `disconnected`, schedule rejoin with exponential backoff guarded by `joinGenerationRef` (bump on every explicit `leave`/new `join`; stale attempts abort). Cap attempts (e.g. 5) then settle to `"ended"`. Deleting `rejoinScheduledRef` without replacement is the approved fallback only.

- [ ] **Step 4: Run tests to verify they pass.**

Run: `cd frontend && npx vitest run src/hooks/useGroupCall.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit** (AGENTS.md note).

### Task 7: B9 — CSP pin test + call.error.csp

**Files:**
- Modify: `backend/main.go` (no prod change expected — verify wiring), `backend/main_test.go`, `frontend/src/calls/groupCallSession.ts`, `frontend/src/calls/groupCallSession.test.ts`, `frontend/src/locales/en.json`, `frontend/src/locales/ru.json`

- [ ] **Step 1: Backend — write the failing test** in `backend/main_test.go` next to the existing CSP assertions (~line 270):

```go
func TestCSPIncludesLiveKitSources(t *testing.T) {
    csp := contentSecurityPolicyForSources("https://livekit.example", "wss://livekit.example")
    for _, want := range []string{"https://livekit.example", "wss://livekit.example", "worker-src 'self' blob:"} {
        if !strings.Contains(csp, want) {
            t.Errorf("CSP = %q, want %q", csp, want)
        }
    }
    if got := contentSecurityPolicyForSources("not an origin"); strings.Contains(got, "not an origin") {
        t.Errorf("invalid source must be dropped, got %q", got)
    }
}
```

`contentSecurityPolicyForSources` and `validConnectSource` are pure functions (`main.go:135–162`); no server harness needed.

- [ ] **Step 2: Run backend test.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 . -run TestCSPIncludesLiveKitSources -v`
Expected: PASS (wiring already exists) — the test pins it. If it fails, fix the wiring, do not weaken the test.

- [ ] **Step 3: Frontend — write the failing test** in `frontend/src/calls/groupCallSession.test.ts`:

```ts
it("maps CSP SecurityError to csp", () => {
  const err = new DOMException("Blocked by Content Security Policy", "SecurityError");
  expect(errorCode(err)).toBe("csp");
});
```

- [ ] **Step 4: Run to verify it fails.**

Run: `cd frontend && npx vitest run src/calls/groupCallSession.test.ts`
Expected: FAIL.

- [ ] **Step 5: Implement.** In `errorCode` (`groupCallSession.ts:14–36`), before the final `return "failed"`:

```ts
if (error instanceof DOMException && error.name === "SecurityError") return "csp";
if (error instanceof Error && /content security policy/i.test(error.message)) return "csp";
```

Add locale keys after `call.error.livekitDown`:
- en: `"call.error.csp": "The call server is blocked by the browser security policy"`
- ru: `"call.error.csp": "Сервер звонков заблокирован политикой безопасности браузера"`

Verify the banner renders `call.error.${errorCode(...)}` (the existing `livekitDown` path proves the plumbing).

- [ ] **Step 6: Run frontend tests + tsc.**

Run: `cd frontend && npx vitest run src/calls/groupCallSession.test.ts && npx tsc --noEmit`
Expected: PASS, no type errors.

- [ ] **Step 7: Commit** (AGENTS.md note).

### Task 8: B10 — chunked decrypt in useMessages

**Files:**
- Modify: `frontend/src/hooks/useMessages.ts`
- Test: `frontend/src/hooks/useMessages.test.ts`

- [ ] **Step 1: Write the failing test** (mirror the file's existing harness; seed ~200 messages via the same fake store the file already uses):

```ts
it("decrypts a large history without stalling", async () => {
  // Arrange: 200 stored encrypted messages.
  // Act: render with the hook, advance timers/flush promises.
  // Assert: all visible decrypted; no unhandled rejection on unmount mid-decrypt.
});
```

Keep the signature-join logic untouched — the fix parallelizes decrypt, not the signature.

- [ ] **Step 2: Run to verify baseline** (passes slowly or flakes — note the time).

Run: `cd frontend && npx vitest run src/hooks/useMessages.test.ts`
Expected: PASS but slow / serial.

- [ ] **Step 3: Implement chunked parallel decrypt.** Replace the serial `for (const sm of stored ?? [])` loop body (~line 145) with chunked `Promise.all`:

```ts
const CHUNK = 20;
const items = stored ?? [];
for (let i = 0; i < items.length && alive; i += CHUNK) {
  const chunk = await Promise.all(
    items.slice(i, i + CHUNK).map(async (sm) => {
      if (sm.status === "deleted") return null;
      if (chatId !== null && sm.chatId !== chatId) return null;
      const cacheKey = `${sm.id}:${sm._updatedAt}:${sm.status}`;
      const cached = decryptCacheRef.current.get(cacheKey);
      if (cached !== undefined && !cached.undecryptable) return cached;
      const decrypted = userId !== undefined ? await decryptMessage(sm, userId, key) : sm;
      const client = toClientMessage({ ...sm, ...decrypted });
      decryptCacheRef.current.set(cacheKey, client);
      return client;
    }),
  );
  for (const m of chunk) if (m !== null) out.push(m);
}
```

Preserve the stale-revision eviction block per message (move it into the map callback or run a serial pass after — keep exact existing semantics, only the `await decryptMessage` runs concurrently). `alive` is checked per chunk; unmount mid-decrypt still aborts via the existing guard.

- [ ] **Step 4: Run tests.**

Run: `cd frontend && npx vitest run src/hooks/useMessages.test.ts`
Expected: PASS, faster.

- [ ] **Step 5: Commit** (AGENTS.md note).

### Task 9: Fail-closed CORS wildcard + static TURN

**Files:**
- Modify: `backend/config/config.go` (validate), new sentinel errors
- Test: `backend/config/config_test.go`

- [ ] **Step 1: Locate field names.** Open `backend/config/config.go` around the `Validate` function (~line 642) and the CORS struct (`FASTCHAT_CORS_ORIGIN` handling ~line 495) plus the TURN section (~line 509). Note the exact field paths for: public domain, CORS origin, TURN static credentials vs secret.

- [ ] **Step 2: Write the failing tests** in `backend/config/config_test.go`, mirroring the existing `ErrUnsafeDebugEmail` table case:

```go
// public_domain set + cors.origin == "*"  → ErrUnsafeCorsWildcard
// public_domain set + static TURN credential without secret → ErrStaticTurnWithPublicDomain
// same configs WITHOUT public_domain → no error (dev/loopback stays working)
```

- [ ] **Step 3: Run to verify they fail.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 ./config/ -run 'TestUnsafe|TestValidate' -v`
Expected: FAIL (no error returned).

- [ ] **Step 4: Implement** in `Validate`, following the `ErrUnsafeDebugEmail` precedent:

```go
var (
    ErrUnsafeCorsWildcard = errors.New("cors.origin must not be \"*\" when public_domain is set")
    ErrStaticTurnWithPublicDomain = errors.New("static TURN credentials require no public_domain or a TURN REST secret")
)
```

Wire the checks, update `docs/DEPLOY.ru.md` + prod example comments if they promise wildcard/static behavior.

- [ ] **Step 5: Run config tests.**

Run: `cd backend && TZ=America/New_York go test -race -count=1 ./config/ 2>&1 | tail -n 3`
Expected: all PASS.

- [ ] **Step 6: Commit** (AGENTS.md note).

### Task 10: fileKeys invariant test

**Files:**
- Test: `frontend/src/e2ee/chat-encrypt.test.ts` (create if the encrypt round-trip lives in `e2ee.test.ts` instead — check both, put the test next to the existing seal test)

- [ ] **Step 1: Write the failing test:**

```ts
it("never exposes file keys outside the ciphertext", async () => {
  // Arrange: message with fileKeys via the existing seal helper.
  // Act: serialize the outgoing payload exactly as sent (JSON.stringify of the wire object).
  // Assert: no base64/hex encoding of any file key appears in the plaintext JSON
  // outside the ciphertext field.
});
```

Reuse the file's existing key-generation + seal helpers; compare against `crypto.ts:218-220` (`fileKeys?: Record<string, FileKey>`).

- [ ] **Step 2: Run to verify.**

Run: `cd frontend && npx vitest run src/e2ee/chat-encrypt.test.ts`
Expected: PASS (invariant believed to hold — the test pins it). If it FAILS, stop: escalate to the user, do not "fix" by weakening the test — that would be a High-severity finding (M2 → key leak to server-visible storage).

- [ ] **Step 3: Commit** (AGENTS.md note).

### Task 11: B2 — document the accepted tradeoff

**Files:**
- Modify: `backend/store/codes.go`, `docs/wiki/wiki/pages/flow-request-auth.md`

- [ ] **Step 1: Add the comment** above `type CodeStore` (`codes.go:32`):

```go
// CodeStore is intentionally in-memory: verification codes and setup tokens
// are short-lived, and resending a code is the supported recovery path.
// A restart invalidates pending codes by design; persist them only if a
// second instance behind a load balancer ever appears.
```

- [ ] **Step 2: Append one line** to the code-sending section of `flow-request-auth.md`:

```md
Email codes are in-memory by design and do not survive restart — resend is the recovery path.
```

- [ ] **Step 3: Run the wiki hook check** (pre-commit gates live in `docs/wiki/bin/hooks`; at minimum ensure no `contradiction-check: failed` frontmatter is introduced — this edit adds none).

- [ ] **Step 4: Commit** (AGENTS.md note).

### Task 12: Phase gates

- [ ] **Step 1: `make lint`** — zero errors (the ~40 documented `react-hooks/set-state-in-effect` warnings stay).
- [ ] **Step 2: `make test`** — backend `go test -race` (all packages) + frontend vitest green.
- [ ] **Step 3: `make frontend:e2e`** — 15/15 green.
- [ ] **Step 4: Report** — list what was fixed vs deferred; remaining frontend minor items (toast ids, filmstrip order, snooze reset, preloadStaleTime, cover/contain, keepMounted, EndedCallNotice chatId, MessageList setState, ChatPage search) go into the Phase 3 plan as a small-UI-fixes batch.

---

## Self-review

1. **Spec coverage:** B1→T1, B4→T2, B5→T3, B6→T4, B7→T5, B8→T6, B9→T7, B10→T8, fail-closed→T9, fileKeys→T10, B2→T11, gates→T12. All Phase-1 spec items have a task. ✔
2. **Placeholder scan:** no TBD/TODO; every code step shows concrete code with verified symbol names (`queueFederation`, `contentSecurityPolicyForSources`, `errorCode`, `flushOutgoingCandidates`, `DedupFileByHash`, `SaveFileEncrypted`, `ErrUnsafeDebugEmail` precedent). Where exact test-harness names were not re-verified (T2 fake, T9 field paths, T10 file placement), the task's first step is an explicit locate-and-note step, not a guess. ✔
3. **Type consistency:** `errorCode(...)` returns suffix strings (`"full"`, `"livekitDown"`…) — `"csp"` follows the same contract; locale keys follow `call.error.*`. `queueFederation(ctx, remoteServer, method, path, body)` signature copied from `bots.go:376`. ✔
