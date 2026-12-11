# Chat header and last seen (2026-12-02)

Source: `frontend/src/components/chat/ChatHeader.tsx`,
`frontend/src/pages/ChatPage.tsx`, `frontend/src/utils/chat.ts`,
`frontend/src/db/chatsRepo.ts`, `frontend/src/hooks/useSseEvents.ts`,
`backend/service/{chat,sync}.go`, `backend/store/users.go` (state after the
header redesign).

## Header layout

- The title is the member's display name (`displayName` when it is non-empty,
  then the username, then `nick`, which is the member id for an unresolved
  federated user). Bots are no exception: a bot that never called
  `setDisplayName` keeps its username as the visible name.
- The username is not printed in the header. It lives in the identity popover
  together with the bot warning.
- A bot chat carries a compact `BOT` badge and an encryption mark: a closed
  lock for an E2EE bot, an open lock for a bot the server can read. The full
  sentence moved from the permanent subtitle into the popover.
- The second line is the status: `online` / a coarse last-seen bucket for a
  direct chat and `N members` for a group. A bot's second line carries the
  `BOT` badge and the lock. A typing user replaces the status: `typing…` in a
  direct chat, `Name is typing…` in a group. The last-seen label refreshes
  once a minute while it is shown.

## Last seen

- `MemberView.LastSeenAt` is filled for private chats only. The store takes the
  newest `sessions.last_seen_at` of the account: the same row that every
  authenticated request and the open SSE stream touch, so it survives a
  disconnect and is already persisted.
- Groups and self chats never carry the field; bots are skipped. A block nils
  `LastSeenAt` together with `Online`, including the periodic sync response.
- Both the chat view (`ChatViewFor` / `EnrichChatFromNicks`) and the sync delta
  (`buildChats`) fill the field, so an existing client receives it on the next
  sync instead of waiting for a chat rename.
- An offline `user_status_changed` event carries `lastSeenAt` to the recipients
  of a private chat only; a group-only recipient gets the transition without
  the instant, and a bot never carries it. An open header switches to
  "recently" without refetching the chat.
- The client renders coarse buckets only: recently, today, yesterday, a few
  days, a while ago. No exact clock time is shown.

## Display names elsewhere

`chatTitle()` now prefers the display name, so the chat list, the forward
dialog, the local search and the delete confirmation all show it. URLs keep
using the username (`privateChatRef`), so `/chat/<username>` links are
unchanged.
