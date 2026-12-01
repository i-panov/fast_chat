# Bots and profile: contracts after the 2026-12-01 rework

Source: `backend/model/types.go`, `backend/store/{bots,users,admin}.go`,
`backend/service/{bots,bot_father,bot_father_commands,users}.go`,
`backend/transport/{bots,users,transport}.go`, `frontend/src/hooks/useSseEvents.ts`,
`frontend/src/components/chat/{MessageList,ProfileModal}.tsx` (state on 2026-12-01).

## Bot profile and display name

- `Bot` keeps `DeletedAt *time.Time` (soft delete). Lookups go through
  `aliveBots` (`deleted_at IS NULL`), so a deleted bot is invisible to `GetBot`,
  `GetBotByTokenHash`, `ListBotsByOwner`, `CountBotsByOwner`, `AdminListBots`
  and `SearchUsers`.
- `POST /api/bot-api/setDisplayName` `{name}` → `{"ok": true}`. Bot token auth,
  1..64 runes. The bot names itself on connect; the username is never changed.
- `PATCH /api/users/me` `{displayName}` → `{"user": PublicUser}`. Same limit;
  username and id are immutable.
- Both paths publish the SSE event `user_updated` with the public profile to the
  account itself and to every member of its chats.

## One-time token

`rootReplySecret` sends the token and, after `oneTimeTokenTTL` (one minute),
replaces the message text with `rootTokenExpiredText` via `EditBotMessage`
(event `message_updated`). The message is no longer deleted; the token is erased
and the chat keeps a visible notice.

## Root bot menu

`/mybots` (and the "My bots" button) renders one inline button per bot
(`bot:<username>`). The card for one bot offers `New token`
(`token_ask:<name>` → `token_confirm:<name>`) and `Delete bot`
(`delete_ask:<name>` → `delete_confirm:<name>`), plus Back. Cards are edited in
place through `EditBotMessage`. Owner-facing enable/disable was removed.

## Frontend

- The account menu no longer has a "Bots" section; management happens in the
  root-bot chat only.
- Group author labels use `authorNames` built from chat members
  (`displayName ?? nick`), with `msg.fromNick` as the fallback; 1-1 chats show
  no author.
- `chatsRepo.updateMemberProfile` applies `user_updated` to every chat in one
  transaction and one `notify()`.
