# Phase 3A (Backend splits) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split backend god-files by subdomain with zero behavior change — pure code moves inside the same Go packages (compiler-verified, no import churn).

**Architecture:** New files live next to the old ones in the same package; no signature/logic/import changes; each task ends with `go build ./...` + affected package tests + `gofmt`/`go vet`. Reviews are COMBINED spec+quality per task (moves only — verify hunks identical, nothing extra, nothing lost).

**Tech Stack:** Go 1.26, GORM, chi/Huma. No new deps. Offline-safe (GOPROXY=off, GOCACHE=/tmp/gocache-review-phase1, /usr/local/go/bin/go).

**Hard rules for every task:**
- Move code VERBATIM (cut/paste exact blocks, keep comments, keep order within the moved group where possible).
- No renames of exported/unexported identifiers, no logic edits, no import additions except the ones the move itself requires (same package → almost none).
- If a function logically belongs to an EXISTING file (e.g. reactions helper → existing service/reactions.go, pins → store/pins.go), move it there instead of creating a new file — but note it in the report.
- After each move: `go build ./...`, affected package `go test -race -count=1`, `gofmt -l`, `go vet`.
- Check: `git diff --stat` shows only the expected files; `grep` for the moved symbol proves single home.

---

### Task 3A.1: service/chat.go (1276) → 4 files

**Recon first (read, no changes):** list all funcs with line ranges (`grep -n "^func "`). Group: core/chat view (loadChatListState, Chat, GetChats, GetChatsE), members (CreatePrivateChat, CreateGroupChat, AddChatMember, RemoveChatMember, ReplaceChatMembers?, replicateGroupMembership, remoteServerFromID?), views/enrich (EnrichChat*, ChatViewFor, maskBlockedPeerPresence, EnrichOwnMessage? — check home), presence/status (BroadcastUserStatus, last-seen helpers if in this file).
Target: `service/chat.go` (core+list), `service/chat_members.go`, `service/chat_views.go`, `service/chat_presence.go` (only if ≥2 presence funcs, else keep in core).
- [ ] Move blocks verbatim, build, `go test -race ./service/ -run 'TestChat|TestGroup|TestLastSeen|TestBlock'`, full `./service/` at the end.

### Task 3A.2: service/messages.go (1237) → 4 files

Recon funcs (seen: ValidateSendInput, EnrichOwnMessage, EnrichMessagesWithStatuses, GetMessages, GetThreadMessages, botChatEncryptionMode, SendMessage, SendMessageWithResult, linkMessageFiles, notifyMessageSent, EditMessage, BroadcastMessageUpdated, reactionRowsFor, DeleteMessage, MarkMessagesRead, CreateThread, GetThreads, ApplyFederatedThread, RelayThreadCreated, ensureFederatedThread).
Target: `messages.go` (send/edit/delete/notify), `message_threads.go` (all Thread* + federated thread), `message_read.go` (MarkMessagesRead + statuses; check if service has read-status home — if yes move there), `reactionRowsFor` → existing `service/reactions.go` (verify it exists and fits; else `message_reactions.go`).
- [ ] Move verbatim, build, full `./service/` -race.

### Task 3A.3: store/chats.go (1077) → 3-4 files

Recon funcs (seen: CreateChat, findPrivateChat, CreateGroupChat, EnsureSelfChat, Add/Remove/ReplaceChatMember, UpdateChatName/Avatar, GetChatsByIDs, GetChatsByAvatarFileID, DeleteChat, HideChatForUser, ClearChatDeletes*, DeleteChatAsAdmin, deleteChatTx, tombs writers, GetUserChats(E), GetChat, GetFederatedChatIDs, CreateRemoteChat, PinChat(Limited), IsChatHidden, UnpinChat, PinnedChats*, CountPinnedChats).
Target: `chats.go` (core CRUD + queries), `chat_members.go`, `chat_delete.go` (delete/hide/tombs/admin), pins funcs → existing `store/pins.go` (verify fit; else `chat_pins.go`).
- [ ] Move verbatim, build, full `./store/` -race.

### Task 3A.4: store/messages.go (960) + transport/bots.go (1004)

Recon both. store/messages.go → threads/reactions/read-status into EXISTING homes if present (store has threads.go? reactions.go? read_statuses.go — check; move there, else new `store/message_threads.go` etc.). transport/bots.go (22 ops seen: create/list/rotate/delete-bot, display-name, files×4, get-chat, chat-action, get-me, updates, send/edit/delete-message, encryption-key, device-keys, callbacks×2, open-chat) → `transport/bots_manage.go` (create/list/rotate/delete/display-name), `transport/bots_messages.go` (send/edit/delete/get-updates/chat-action/get-me), `transport/bots_files.go` (upload/send-file/location/download), `transport/bots_misc.go` (keys, callbacks, open-chat, poll). Route registrations move WITH their handlers (register funcs in transport.go reference them — keep names identical so transport.go compiles untouched).
- [ ] Move verbatim, build, `./store/` + `./transport/` -race. Verify `transport.go` diff is EMPTY.

### Task 3A.5: backend/main.go (1189) → internal/http/*, main < 200 lines

Move (verbatim, package `httpserver`? — check repo convention: `backend/internal/{httputil,ids,...}` exist; create `backend/internal/http/` — name clash with stdlib `net/http` is legal but confusing; use `backend/internal/server/`): `corsMiddleware`, `addVaryOrigin`, CSP builder+validators+liveKit sources, `securityHeadersMiddleware`, `requestIsHTTPS`, `rateLimitMiddleware`, `writeDeadlineMiddleware`, `requestLogMiddleware`+statusWriter, `newTransport`, `registerRoutes`, `newHTTPServer`, `prepareDatabaseDir`, `sweepUploadTempFiles`, `startWorkers`, `warnAboutICE`, `newLimiters`+`limiters`+`closeAll`, `shutdownDeps`, `runServer`, `serveUntilSignal`. `main()` stays (~40 lines: config load, store, service, transport wiring, server start).
Only main.go imports change (add internal/server import). Everything else untouched.
- [ ] Move verbatim, `go build ./...`, root package tests -race (`go test -race .`), `go vet`.

### Task 3A.6: backend test monsters → split (no test changes)

Files >800 lines (verify with wc first): service/group_calls_federated_test.go (2291), service/federation_catchup_test.go (1777), config/config_test.go (1675), store/store_test.go (1533), store/group_calls_test.go (1490), service/group_calls_test.go (1264), transport/domains_test.go (1166), transport/transport_test.go (1000). Split each by domain into `<name>_<sub>_test.go` in the SAME package (move whole Test funcs + their helpers; shared helpers stay in the original file or a `<name>_helpers_test.go`; no helper duplication). Goal: no test file >800 lines.
- [ ] Move verbatim, per-package -race suites green.

### Gates (Phase 3A)
- [ ] `cd backend && go build ./...`, `go vet ./...`, `golangci-lint run ./...` → 0 issues
- [ ] `TZ=America/New_York go test -race -count=1 ./...` (backend) green
- [ ] `deslop` check if available (allow-file untouched unless a dir demonstrably narrows — bonus only)
- [ ] Report: file map before/after (wc), confirmations (transport.go untouched, no signature changes via `git diff` review)
