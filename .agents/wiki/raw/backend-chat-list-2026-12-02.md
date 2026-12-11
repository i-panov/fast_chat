# Chat list data: last message, unread and pins (2026-12-02)

Source: `backend/store/{db,chats,read_statuses,messages}.go`,
`backend/service/{chat,sync,messages}.go`, `backend/transport/chats.go`
(state on 2026-12-02).

## Read marker

`chat_members.last_read_at` (nullable) is set to the creation instant when a
chat is created or a member is added. `MarkMessagesRead` advances it through
`SetChatLastRead` with a monotonic `max(current, at)` update. The one-time
migration `backfillChatLastReadAt` marks existing memberships as read, so the
new column neither hides future badges nor turns the whole archive unread.

## View fields

`ChatView` and `SyncChatDTO` carry:

- `lastMessage` `{id, fromId, createdAt, encrypted, kind, text?}`. `text` is
  filled only for plaintext; an E2EE last message leaves it empty and the client
  resolves the decrypted text from its local database by id. `kind` is
  `location`, or the first file kind (`photo|video|audio|file`), else `text`.
- `unreadCount`: messages with `created_at > last_read_at` and
  `from_id != user`. NULL `last_read_at` counts as zero.
- `pinnedAt`: the caller's own pin timestamp, omitted when not pinned.

The store reads are batched: `LastMessagesByChats` uses
`ROW_NUMBER() OVER (PARTITION BY chat_id ORDER BY created_at DESC, id DESC)`;
`UnreadCountsByChats` joins `chat_members` and counts per chat. No per-chat
query.

## Pins

`pinned_chats` (`user_id`, `chat_id`, `pinned_at`, primary key on the pair) is
per-user. `Service.PinChat` checks membership and enforces
`MaxPinnedChats = 5`; `UnpinChat` is idempotent. The transport exposes
`PUT /api/chats/{id}/pin` and `DELETE /api/chats/{id}/pin`, both returning
`{"status":"pinned"|"unpinned"}`. Pins are removed when the user deletes or
hides the chat.

`GetUserChatsE` no longer forces `type='self'` to the front: ordering moved to
the client (pinned first by `pinned_at` desc, then by the last message time).
