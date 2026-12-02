# new_message payload and live chat updates (2026-12-02)

Source: `backend/service/messages.go`, `backend/service/federation.go`,
`backend/service/bots.go`, `frontend/src/hooks/useSseEvents.ts` (state after the
critical live-update fix).

## The bug

`notifyMessageSent` wrapped the local event as `{ "message": msg }`, while the
client read the event data as the message itself. `messagesRepo.upsert` then
received an object without `id`/`chatId`; the IndexedDB `put` rejected on the
missing key path, and the async event chain swallowed the rejection. The open
chat stayed empty until a reload or a sync. Federation and bot paths already
sent a flat message, so they did not expose the mismatch.

## Contract

- `new_message` carries the message object directly, from every path: local
  delivery, federation and bots.
- `thread_message_new` still wraps the message together with `threadId`.
- The client accepts both `{ message }` and a flat message for
  `new_message`/`message_updated`, for rolling upgrades and older peers, and
  drops a payload without `id`/`chatId` with a warning instead of writing an
  invalid IndexedDB row.

## Coverage

- Frontend unit tests cover the wrapped and flat message event and a malformed
  payload.
- The backend test asserts the local `new_message` payload is the message.
- `multi-device.e2e.ts` opens a direct chat on one account, sends from the other
  through the API and requires the message to appear without a reload.
