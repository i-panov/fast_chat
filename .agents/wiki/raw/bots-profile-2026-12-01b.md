# Bots and profile: review fixes (2026-12-01b)

Source: `backend/service/{messages,bots,users,bot_father}.go`,
`backend/store/{bots,admin}.go`, `backend/transport/transport.go`,
`frontend/src/components/chat/bubble/MessageAuthor.tsx`,
`frontend/src/components/chat/ProfileModal.tsx` (state after the independent
review).

## Soft-deleted bot

- Its chat keeps the history but is read-only: `SendMessageWithResult` answers
  `ErrBotNotActive` (403), and `CreateBotCallback` refuses presses on the old
  keyboard for non-root bots. An admin-disabled bot is different: its row still
  exists, so sending and callbacks keep working.
- `CountBotsByOwner` counts soft-deleted rows too, so deleting a bot does not
  free a slot: the 20-bot quota is a lifetime budget and a deleted username is
  never reused.
- `SoftDeleteBot` writes a `bot.deleted` audit entry in the same transaction.
  `AdminListBots` hides deleted rows; moderation relies on the audit trail.

## Display name

- It is display-only: `MessageAuthor` renders it without `@`, so a member who
  names themselves `alice` is not shown as `@alice`.
- `normalizeDisplayName` rejects control characters (U+0000–U+001F, U+007F) and
  bidi overrides (U+202A–U+202E, U+2066–U+2069); the limit is 1..64 runes on the
  server and 64 code points on the client (`[...value].length`).
- A rename to the stored value is a no-op: no database write and no
  `user_updated` event. `PATCH /api/users/me` is limited to 10 requests per
  minute per IP.
- `user_updated` carries the live presence (`IsOnline`), not the stored
  `online:false`; a client that receives its own id also updates the stored
  account.

## One-time token

The placeholder says "The token was removed from this message for privacy" —
the row is overwritten, but SQLite free pages and backups are not claimed to be
scrubbed.
