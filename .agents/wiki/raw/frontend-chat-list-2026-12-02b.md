# Chat list: last message, unread and pin (2026-12-02b)

Source: `backend/model/types.go`, `backend/store/{chats,read_statuses}.go`,
`backend/service/{chat,sync,messages}.go`, `backend/transport/chats.go`,
`frontend/src/components/chat/ChatList.tsx`, `frontend/src/utils/chat.ts`
(state on 2026-12-02).

## Data

- `chat_members.last_read_at` (nullable) is set to `now` when a chat is created
  or a member is added, and advanced by `MarkMessagesRead` through
  `SetChatLastRead` (monotonic). `NULL` counts as "no unread".
- `ChatView`/`SyncChatDTO` carry:
  - `lastMessage` `{id, fromId, createdAt, encrypted, kind, text?}` — `text` is
    present only for plaintext; E2EE leaves it empty and the client resolves the
    decrypted text locally by id;
  - `unreadCount` — messages with `created_at > last_read_at` and
    `from_id != user`;
  - `pinnedAt` — the caller's own pin timestamp.
- Store reads are batched: `LastMessagesByChats` uses
  `ROW_NUMBER() OVER (PARTITION BY chat_id …)` and `UnreadCountsByChats` joins
  `chat_members`; no per-chat query.
- `pinned_chats` (`user_id`, `chat_id`, `pinned_at`) is per-user; the service
  enforces `MaxPinnedChats = 5`; `PUT/DELETE /api/chats/{id}/pin` toggle it.
- `GetUserChatsE` no longer forces `type='self'` first; ordering is client-side.

## Row

`ChatList` sorts pinned chats first (by `pinnedAt` desc), then everything by
`lastMessage.createdAt ?? createdAt` desc. A row shows:

- avatar 44 on phones (28 on desktop) with a green presence dot at its bottom
  right when the peer is online;
- title (16) and last-message preview (14): `You: …` for own messages,
  `Author: …` in groups, `Photo`/`Video`/`Audio`/`File`/`Location` for media,
  decrypted text for E2EE with `Encrypted message` as fallback;
- `formatChatTime`: today `HH:mm`, yesterday localized, last six days a short
  weekday, older `dd.MM` (with the year when it differs);
- unread badge (hidden at 0, capped at `99+`); the context menu toggles pin.
