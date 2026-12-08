# Phase 3C (Frontend behavior + UI) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove frontend behavior duplication (call controls, outbox, auth) and fix the 10 UI/UX minors from the review — with tests proving no behavior change.

**Architecture:** Unlike 3A/3B (pure moves), these tasks CHANGE code. Each task: (1) lock behavior with a failing-or-pinning test first, (2) minimal implementation, (3) full affected suites green. Reviews are FULL two-stage (spec reviewer + quality reviewer, as in Phases 1–2), not combined.

**Tech Stack:** React 19 + TypeScript + Vitest + Testing Library. No new deps.

**Hard rules:**
- Public behavior frozen: same toasts (minus spam), same layouts, same SSE/E2EE flows. Tests are the contract: existing suite must stay green without modification (if a test needs editing, the behavior change is out of scope — STOP and report).
- New/changed behavior only where the review explicitly prescribes it (toast dedup ids, filmstrip order, snooze reset, etc.).
- After each task: `tsc --noEmit`, `biome`+`eslint` on touched files, affected vitest files, then broader `src/calls` + `src/hooks` + `src/components` suites.

---

### Task 3C.1: shared call media controls

**Problem (review I1):** mute/camera/switch implemented 4× (`callManager`, `useCall`, `groupCallManager`, `useGroupCall`); `CallSurfaces` creates inline `() => void groupCall.setMicEnabled(...)` every render → useless re-renders of overlay/controls.
**Do:** new `calls/useCallMediaControls.ts` returning STABLE callbacks (`toggleMic`, `toggleCamera`, `switchCamera`, state snapshot) implemented once over a minimal transport interface that both `useCall` and `useGroupCall` satisfy (adapter each, no transport changes). `CallSurfaces` consumes stable callbacks via `useCallback`-free props (remove inline closures at CallSurfaces.tsx:208-222).
**Tests:** new `useCallMediaControls.test.ts`: referential stability across re-renders with unchanged state (renderHook + rerender, `expect(result.current.toggleMic).toBe(prev)`); behavior parity: mic/camera toggles reach the underlying manager (spy). Existing `useCall`/`useGroupCall`/`CallSurfaces` tests unchanged-green.
**Accept:** no inline closures in CallSurfaces media props; overlay doesn't re-render on unrelated SSE (assert via existing tests + new stability test).

### Task 3C.2: unified Outbox

**Problem (review arch DRY-5):** three queue layers (`sync/outboxProcessor.ts` 494 + `sync/backgroundOutbox.ts` 80 + `hooks/useMessageSender.ts` 715) with overlapping retry/cancel.
**Do (incremental, no big bang):** introduce `sync/outbox.ts` — ONE Outbox class with explicit policy (enqueue, retry with backoff honoring Retry-After, cancel, drop-terminally-rejected, persist-uploaded-file-ids). Migrate `useMessageSender` to it first (same hook API — callers untouched), then fold `backgroundOutbox` behavior in, keeping `outboxProcessor` as thin runner OR deleting it if fully subsumed (decide during recon; default: keep runner, move policy inside). Behavior identical: same retry timings (extract constants, don't retune), same persistence keys (no migration of stored outbox rows).
**Tests:** ALL existing outbox tests must pass unmodified (`outboxProcessor.test.ts`, `outboxProcessor-edit-delete.test.ts`, `backgroundOutbox.test.ts`, `useMessageSender` tests if any). Add: cancel-during-backoff test, Retry-After parse parity test (reuse existing vectors).
**Accept:** single policy implementation; `useMessageSender` API unchanged; no stored-row format change.

### Task 3C.3: useAuth split (665 → session/refresh)

**Do:** extract `hooks/auth/session.ts` (device/session/WebLocks/BroadcastChannel + `activeToken` if owned) and `hooks/auth/refresh.ts` (refresh logic, expiry warnings) — pure moves like 3A; `useAuth.tsx` keeps the hook API and re-exports. Check `utils/activeToken.ts` ownership first (move INTO auth/ only if exclusively used there).
**Tests:** existing `useAuth.test.tsx` + `useSessionRefresh.test.tsx` green unmodified.
**Accept:** useAuth.tsx < 300 lines; no importer changes (barrel not needed — same file names for consumers).

### Task 3C.4: UI batch (10 review minors, one task, small diffs)

Each item: pin current behavior with existing tests (all must stay green), then minimal fix:
1. **Toast ids (I2):** `notifications.show({id: "group-call-started"})` + `bot_callback_answer` dedup id; no behavior change except no stacking.
2. **Filmstrip order (I3):** sort by `preferredVideoIds` + `isSpeaking` before local-first (`CallStage.tsx:397-398`); keep stable order otherwise.
3. **Snooze reset (I4):** `useEffect(() => { if (incomingCallId === null) setSnoozedCallId(null); }, [incomingCallId])` in IncomingCallOverlay.
4. **Cover/contain (M1):** full-stage `fit="contain"` when participants > 2 on both platforms (PiP/filmstrip keep `cover`).
5. **keepMounted (M2):** NO code change — add honest tradeoff comment at `CallOverlay.tsx:94-112` (decoders stay alive on minimize; audio separate and correct). Docs-level fix.
6. **EndedCallNotice chatId (M5):** thread `chatId` from reconcile (`useCall.ts:95-109` already passes peerId/peerNick — add chatId the same way); `adopted` (no chatId) renders notice only in list/header, never in an arbitrary open chat.
7. **MessageList setState-in-render (M3):** rewrite `useFirstItemIndex` (MessageList.tsx:196-232) with ref computation or `key={chatId}` on Virtuoso — remove the manual 3-branch setState.
8. **ChatPage search (M4):** move legacy `?chatId=` normalization from render/`history.replaceState` into route `beforeLoad`/`validateSearch` (`routes/chat.tsx`); component reads only `useSearch`.
9. **Router preload (M6):** `defaultPreloadStaleTime: 30_000`.
10. **InlineKeyboard i18n (I2/M7):** map `err.message` → `t("error.send")` + `console.error` details; verify `call.*` parity untouched.
11. **CallPhase taxonomy (I6):** single `CallPhase` union + two mappers `toUiPhase`; UI compares only via `callUi.ts` (mechanical, compiler guides).
**Tests:** new/updated unit tests per item where behavior observable (toast id, filmstrip order, snooze reset, fit prop, notice placement, preload value, i18n mapping, phase mappers). Existing suites unchanged-green.
**Accept:** each item independently verifiable in diff; no item touches another's files except shared callUi.

### Gates (Phase 3C)
- [ ] `npx tsc --noEmit` clean
- [ ] `npx biome check` + `npx eslint .` (only documented warnings)
- [ ] Full `npx vitest run` green
- [ ] `make frontend:e2e` 15/15 (CallSurfaces/Outbox/ChatPage touched → e2e mandatory)
- [ ] Report: behavior deltas list (should equal the 10 prescribed items + 3 refactors, nothing else)
