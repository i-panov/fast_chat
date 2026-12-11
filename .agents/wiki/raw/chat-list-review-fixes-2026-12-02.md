# Chat list: review fixes (2026-12-02)

Source: `backend/store/{chats,messages,read_statuses,db,migrations}.go`,
`backend/service/{chat,messages,pins}.go`, `frontend/src/hooks/{useSseEvents,
useMessageReadStatuses,useMarkLoadedAsRead}.ts`, `frontend/src/db/chatsRepo.ts`
(state after the independent review).

## Read marker and unread

- `ReplaceChatMembers` sets `last_read_at` on every membership it inserts, so a
  member added by federation catch-up gets unread badges like any other.
- Mark-read advances the chat marker to the **newest read message timestamp**
  (`max(created_at)`), not to `now`; a request whose ids are all unknown or
  deleted does not move the marker at all.
- On the client, a successful read calls `chatsRepo.setUnread(chatId, 0)` and
  `scheduleSync()`. As a fallback for Virtuoso not emitting its first range,
  `useMarkLoadedAsRead` marks the loaded page read when a chat is opened.
- SSE `chat_created` / `chat_updated` / `chat_member_*` are merged through
  `chatsRepo.mergeServerChat`: the server view cannot zero `unreadCount` or drop
  `pinnedAt`, because both are per-user and absent from a broadcast.

## Pins

`PinChatLimited` performs the count-and-insert in one write transaction, so two
concurrent PUTs cannot exceed `MaxPinnedChats = 5`. Pinning a chat the user has
hidden is rejected; hiding a chat and dropping its pin happen in one
transaction. The root-bot rename migration rewrites `pinned_chats.user_id` (the
`chat_id` is a random chat id and is not rewritten).

## Preview payload

`LastMessagesByChats` selects only the columns the preview needs (no
`encrypted_payload`); the service truncates `text` to 120 runes and strips
control/bidi characters. The media kind uses a fixed priority
`photo > video > audio > file`, not the order of the file rows.

## Service API

`EnrichChat(ctx, chat)` is broadcast-only; `ChatViewFor(ctx, chat, viewerID)`
is the explicit per-user path, so no call site can accidentally serve another
user's unread count.
