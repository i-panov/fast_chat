# Phase 3B (Frontend mechanical splits) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split frontend god-files by domain with zero importer churn: new domain modules + the original file becomes a barrel re-export. No behavior change.

**Architecture:** Move code verbatim into new modules in the same directory; original file keeps `export *` / named re-exports so all 29 api.ts + 34 keys.ts importers compile untouched. ChatPage: extract co-located components into `components/chat/` + state into `hooks/useChatPageState.ts`; route imports unchanged. Reviews are COMBINED spec+quality per task (moves only: verify hunks identical, nothing extra/lost).

**Tech Stack:** React 19 + TypeScript + Vitest + biome/eslint. No new deps. `npx tsc --noEmit` must stay clean (pre-existing `../sdk/typescript` libsodium error is out of scope — verify it is the ONLY error if any).

**Hard rules for every task:**
- Move code VERBATIM (cut/paste exact blocks). No logic renames/edits.
- Barrel: original file re-exports everything with identical names (`export * from` where no collisions; else explicit named re-exports). Verify: `grep -c "^import.*from ['\"].*api['\"]" ` count unchanged AND `npx tsc --noEmit` clean AND full vitest file green.
- Circular-import guard: after split run `npx tsc` + the module's test files; if a cycle appears (new module imports barrel or vice versa), fix direction immediately (leaf modules must not import the barrel).
- After each task: `npx biome check` + `npx eslint` on touched files, affected vitest files green.
- Self-check: multiset of non-empty lines before/after coincides (minus barrel lines); every moved symbol defined exactly once (`grep -rn "^export.*Name"`).

---

### Task 3B.1: e2ee/keys.ts (1998) → domain modules + barrel

**Recon first (read, no changes):** list all exports with line numbers (`grep -n "^export\|^function "`). Check what ALREADY lives in sibling files `localLock.ts`, `localLockChannel.ts`, `localLockSettings.ts`, `passkeyLock.ts` (do they duplicate keys.ts content or hold the real implementation?). Proposed split (adjust after recon, fix in report):
- `e2ee/keyLocks.ts` — WebLocks + fallback lock + named/key/account locks + lockEpoch + accountScope (~lines 300-466).
- `e2ee/identity.ts` — identity keypairs + identity chain/history + recipient pins + identityTrust-adjacent helpers that live here (getIdentityKeyPair, ensureIdentityKeys, getIdentityHistory/Chain, getRecipientDeviceKeys…).
- `e2ee/keyRotation.ts` — rotateEncryptionKey/rotateSigningKey + new-key confirmation + identity replacement + recovery-needed + discardRecoveryAndGenerate + createNewKey.
- `e2ee/keyBackup.ts` — server backup: getServerBackupState, uploadKeyBackup, restoreServerBackupData, verifyBackupPassword, restoreKeyPairFromBackup, clearServerKeyBackup, hasServerKeyBackup, assertLocalKeyMatchesServer, reportStaleEnvelopeVersion.
- `e2ee/localLock.ts` (or existing files) — PIN/passkey/master-key state ONLY if not already split; if `passkeyLock.ts`/`localLock*.ts` already own it, keys.ts must only re-export, not duplicate — verify, do not create parallel implementations.
- `e2ee/keys.ts` becomes barrel: re-exports preserving every existing export name (verify with `git diff HEAD --stat` + a symbol-exports snapshot test if cheap: `import * as K` count check — optional, tsc + 34 importers compiling is the real guard).
- [ ] Move verbatim, `tsc --noEmit` clean, `biome`+`eslint` clean, full `e2ee/*.test.ts` green (`npx vitest run src/e2ee/`).

### Task 3B.2: api.ts (934) → api/ modules + barrel

**Recon first:** group the ~60 exported functions by domain from the export list (auth: sendCode/verifyCode/completeRegistration/refreshToken/sessions…; profile/blocks; chats; messages/threads/reactions/pins/typing; files; calls + groupCalls + ice; admin*; push/subscribe/vapid; sync/getSync; config). Check api.test.ts + apiAuthRetry/apiSessions tests to see which surface they cover (do NOT touch tests).
Proposed: `api/client.ts` (request, ApiError, constants, endpoint strings), `api/auth.ts`, `api/chats.ts`, `api/messages.ts` (+threads/reactions/pins/typing if message-adjacent — else separate `api/threads.ts` if >150 lines), `api/files.ts`, `api/calls.ts` (direct+group+ice), `api/admin.ts`, `api/misc.ts` (config/sync/push/profile/blocks — split further only if >300 lines). `api.ts` → barrel re-exports.
- [ ] Move verbatim, `tsc` clean, `biome`+`eslint` clean, `npx vitest run src/api*.test.ts src/api*.test.tsx` green (all api test files).

### Task 3B.3: ChatPage.tsx (1352) → components + useChatPageState

**Recon first:** map the file: top helpers (scrollTargetId/scrollTargetNonce/HeaderCallButton/groupCallInProgress/callAvailability/chatHeaderIdentity), components (ChatHeaderSlot ~220, ChatSidebar ~392, ChatInputBar ~443, PendingChatView ~482, ActiveChatView ~514), state clusters (pins/selection/bulk 514-660, search/scroll 862-870, delete/minimize/switch 871-880, navigation 993-1118 + effects 919-1140). Check route importers (`grep -rln "ChatPage"` — expect only routes + tests).
Extract (verbatim, no logic change): `components/chat/ChatHeaderSlot.tsx`, `ChatSidebar.tsx`, `ChatInputBar.tsx` (check existing InputBar.tsx — do NOT duplicate; if same, ChatPage's local one moves INTO it or stays; verify first), `PendingChatView.tsx`, `ActiveChatView.tsx`; state → `hooks/useChatPageState.ts` (pins+selection+bulk, search+scroll, delete/minimize/switch-call, navigation callbacks). ChatPage.tsx keeps composition + route wiring. Component props interfaces move WITH the component.
- [ ] Move verbatim, `tsc` clean, `biome`+`eslint` clean, `npx vitest run src/pages/ChatPage.test.tsx` green (889 lines of tests must pass unchanged).

### Gates (Phase 3B)
- [ ] `npx tsc --noEmit` clean (only pre-existing sdk libsodium error allowed — verify it is the sole one)
- [ ] `npx biome check` + `npx eslint .` clean (only the 41 documented warnings)
- [ ] Full `npx vitest run` green (145 files)
- [ ] Barrel integrity: `grep -rl "from ['\"].*e2ee/keys['\"]" src | wc -l` == 34 and api importers == 29 (no importer file modified: `git diff --name-only | grep -v -E 'e2ee/|api|ChatPage|useChatPageState|components/chat/Chat'` must show nothing)
- [ ] Report: file map before/after with wc; confirm no logic diffs (spot-check 3 moved units per task)
