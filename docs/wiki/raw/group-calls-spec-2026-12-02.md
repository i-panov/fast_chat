# Group calls over LiveKit

Status: approved for implementation planning. Scope: first version, one
server, fully local groups. Federation is designed for later, not implemented
here.

## 1. Context

Today a call is strictly 1-1 and peer-to-peer:

- `StartCall` rejects anything except a private chat with two members;
- signaling (offer, answer, ICE) travels over SSE and an in-memory registry;
- media goes directly between browsers, so DTLS-SRTP is end-to-end between the
  two peers;
- TURN is optional and only helps with NAT;
- there is an incoming ringtone for a 1-1 call, but no ringback for the caller.

A group call cannot reuse that path: every participant would need a peer
connection to every other participant, and the E2EE message model has no room
or media layer. This design adds a self-hosted LiveKit SFU for group calls and
keeps the existing 1-1 calls untouched.

## 2. Goals and non-goals

### Goals

- Group audio/video calls in fully local groups, up to 16 participants.
- Mandatory end-to-end encryption of media; no silent plaintext fallback.
- One active call per group; one device per user in that call.
- A call card in the chat history, an active-call banner and a chat-list badge.
- Push and in-app notification on start, without a ringtone.
- Full-screen call UI on desktop and mobile, minimizable to a compact bar.
- A backend/deployment shape that can later grow a federation story.

### Non-goals for v1

- Screen sharing, recording, transcription, noise suppression, virtual
  backgrounds, hand raise, reactions.
- Calls in groups that contain remote members; those groups show a disabled
  call action with an explanation.
- Calls with bots.
- Multiple devices of one user in the same call.
- Federation of group media between servers.
- Moderation actions (kick, mute others, end for everyone).

## 3. Decisions

| Area | Decision |
|---|---|
| SFU | Self-hosted LiveKit, one node, no Redis |
| Scope | Only groups whose members are all local |
| Capacity | 16 participants per call |
| Media | Audio + video; screen share later |
| Encryption | LiveKit E2EE with a per-call random key; mandatory |
| Key lifetime | In memory only; distributed as opaque envelopes |
| Entry | Room + card + join button; no ringing |
| Notification | Push + in-app + chat-list badge; no unread increment; no ringtone |
| Lifecycle | Any local member starts/joins; ends when empty after a 60 s grace |
| End for all | No dedicated action; everyone leaves individually |
| Card | A system message in the timeline, backed by a call record |
| Devices | One per user; a new connection replaces the previous one |
| Ringtone | Only incoming 1-1 keeps its ringtone |
| Federation | Disabled for groups with remote members; designed later |

## 4. Architecture

```
Browser A ── WSS ──> LiveKit SFU <── WSS ── Browser B
    │                    │
    │                    └── webhooks ──> Fast Chat backend
    │                                         │
    └──────── HTTPS/SSE ──────────────────────┘
              token, call card, key envelopes
```

- Fast Chat remains the source of truth for chat membership, permissions and
  the call card.
- LiveKit is the source of truth for who is currently connected to the room.
- The client connects to LiveKit directly with a short-lived JWT. The Fast Chat
  backend never proxies media.
- The Fast Chat backend never receives the E2EE key: it stores and forwards
  only opaque envelopes addressed to participant devices.

## 5. LiveKit deployment

A new `livekit` service is added to the root `docker-compose.yml` (and a
development compose file for local testing).

Required exposure:

| Port | Purpose |
|---|---|
| 7880 | HTTP/WebSocket API, behind a TLS reverse proxy (`wss://livekit.<domain>`) |
| 7881 | WebRTC over TCP fallback |
| 50000–60000/UDP | WebRTC media (or 7882/UDP mux instead of the range) |

Deployment details:

- A config file lives in `deploy/livekit/`; API key/secret come from `.env` and
  are passed through the container, never to the browser.
- `rtc.use_external_ip: true` for a cloud host behind NAT.
- One node only. No Redis and no multi-node routing in v1.
- The reverse proxy must support WebSocket upgrade and long-lived connections.
- TURN baseline: v1 does **not** enable LiveKit's embedded TURN by default;
  group calls use the UDP range and TCP 7881. This covers normal networks.
  For restrictive networks, the deployment guide enables LiveKit's embedded
  TURN on a dedicated TURN domain; its ports must not collide with coturn,
  which keeps 3478/5349 and its relay range for 1-1. The chosen layout is
  documented per host.
- Firewall and NAT requirements are part of the deployment guide, not hidden
  in code.

## 6. Backend

### 6.1 Configuration

A new `livekit` section in the Fast Chat config:

```yaml
livekit:
  enabled: true
  url: "wss://livekit.example.com"
  api_key: "..."
  api_secret: "..."
  max_participants: 16
```

Secrets are read from the environment in the Docker setup, like the TURN
secret. The public `/api/config` never exposes the API secret. A `_FILE`
variant is authoritative: an empty file fails startup and never falls back to
the plain variable or YAML. When `server.public_domain` is set the URL must be
`wss://`; `<...>` placeholder credentials are rejected when the section is
enabled.

Dependency note: `livekit/protocol@v1.55.0` pulls in
`github.com/golang-jwt/jwt/v5` and MVS selects v5.3.1. The existing web-push
tests stay green on that version; the `tools` build tag keeps the dependency
pinned for `go mod tidy`, and CI builds `-tags tools ./...`.

### 6.2 Data model

`group_calls`:

| Column | Meaning |
|---|---|
| `id` | call id, also the room suffix |
| `chat_id` | group chat |
| `room` | LiveKit room name (`chat:<chatId>`) |
| `started_by` | user id of the starter |
| `started_at` | start instant |
| `ended_at` | nullable end instant |
| `status` | `active`, `ended` |
| `peak_participants` | highest simultaneous participant count |
| `end_reason` | `empty`, `livekit_error`, `chat_deleted` |

Constraints:

- at most one `active` row per `chat_id` (partial unique index in SQLite via a
  `WHERE status = 'active'` index, or a transaction-enforced check);
- a call is considered ended only by a webhook or the reconcile job, never by a
  client request alone.

`group_call_keys`:

| Column | Meaning |
|---|---|
| `call_id` | the call |
| `version` | monotonically increasing key version |
| `envelopes` | JSON array of opaque per-device envelopes |
| `created_by` | user id of the device that published the key |
| `created_at` | publication instant |

The server validates that `version` is newer than the stored one, but cannot
inspect the key or the envelopes beyond their shape and size.

The call card is a `messages` row with `kind = "group_call"` and `call_id` set:

- `from_id` is the starter, `from_nick` is resolved like any author;
- `text` and `encrypted_payload` are empty, `encrypted` is false;
- the card is excluded from unread counts, search and last-message previews;
- edits, replies, reactions, forwarding and deletion are rejected for this
  kind;
- the transport embeds the current `GroupCallView` when it serializes a card,
  so the timeline does not need a second query per card.

The migration adds `kind` with default `text` and a nullable `call_id`; existing
rows become text messages. This keeps pagination, sync and the local timeline
unchanged: the card is an ordinary row in the message stream, rendered
differently and treated as system metadata, not as user content. Call state
changes broadcast `group_call_updated`, and the client patches the card with
the new call view.

### 6.3 API

All endpoints require the normal bearer token and membership in the chat.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/chats/{chatId}/group-call/join` | start or join the active call; returns the call view and a LiveKit JWT |
| GET | `/api/chats/{chatId}/group-call` | current active call, if any |
| GET | `/api/group-calls/{callId}` | call view for a card |
| PUT | `/api/group-calls/{callId}/key` | publish a new key version and envelopes |
| GET | `/api/group-calls/{callId}/key` | latest key version and envelopes |

`join` behavior:

1. Verify the chat exists, is a group, the caller is a member, and every member
   is local (the domain equals this server's domain and `IsBot` is false).
2. If an active call exists, reuse it; otherwise create the call row and the
   card message in one transaction.
3. Enforce the 16-participant cap from the current LiveKit room count and the
   stored peak/active participants.
4. Issue a LiveKit JWT:
   - `identity = userID` (one device per user);
   - `room = chat:<chatId>`;
   - `roomJoin`, `canPublish`, `canSubscribe` granted;
   - short TTL, default 2 hours, refreshed by calling `join` again;
   - display name and avatar metadata included for the UI.
5. Return `{ call, token, livekitUrl }`.

The call view includes the current participant count, the peak count and
`rekeyBy`. `rekeyBy` is computed from the live LiveKit participants and is not
stored in the database.

Joining with the same identity from a second device replaces the first LiveKit
connection; the UI of the first device shows a short “call moved to another
device” notice and leaves the call screen.

`key` publication is allowed for a chat member while the call is active; a
LiveKit connection is not required yet, because the first version must be
published before anyone connects. The server stores the highest version; a
lower version is rejected with `409`. The envelopes are validated for shape and
bounded size only.

### 6.4 SSE events

New events:

- `group_call_started` — call view plus the card message id;
- `group_call_updated` — participant count/peak changed;
- `group_call_ended` — end time, reason and final duration;
- `group_call_key` — new key version and envelopes.

The active call view is also included in `ChatView` so a page load does not
depend on an event that was missed while offline. The call card itself arrives
through the normal message sync/stream.

### 6.5 Webhooks and reconcile

LiveKit webhooks:

- `participant_joined` / `participant_left` — update current count and peak,
  broadcast `group_call_updated`;
- `room_finished` — mark the call ended, set `ended_at`/`end_reason`, broadcast
  `group_call_ended`.

All webhook handlers:

- verify the LiveKit signature;
- are idempotent by event id/room/participant;
- ignore events for unknown or already ended calls.

A reconcile job runs at startup and every minute:

- active calls whose room no longer exists in LiveKit are ended with
  `livekit_error`;
- calls older than the maximum call duration (4 hours, matching the 1-1 hard
  limit) are ended;
- calls whose chat was deleted are ended.

Without this job a lost webhook would leave a permanent “call in progress”.

### 6.6 Notifications

On `group_call_started`:

- send a push to every local member except the starter;
- the push text is localized and says who started the call and in which group;
- the push deep-links to the chat, not directly into the call;
- no custom ringtone and no “incoming call” screen;
- the OS may play its own notification sound;
- do not increment the unread counter;
- set a per-chat “call in progress” flag for the chat-list badge.

A call start does not mark the chat unread and does not bump it in the list
ordering beyond the card message timestamp.

## 7. E2EE

### 7.1 Threat model

Protected from: the Fast Chat server, its database, backups, LiveKit and the
LiveKit host. The SFU forwards encrypted frames and cannot decode them.

Not protected: call metadata (who called whom, who joined, timestamps,
duration, participant count, IP addresses visible to the SFU), the
participants' own devices, and the fact that a call happened.

### 7.2 Key model

- Every call gets a fresh random 32-byte key, versioned from 1.
- The key is sealed to the public keys of all devices of all current local
  members using the existing envelope primitives (`sealMessageKey`-style
  `crypto_box_easy` with the sender's private key).
- The server stores only the envelope array; it cannot open it.
- A device opens its own envelope, keeps the key in memory, and never writes it
  to IndexedDB or the server.
- New key versions are accepted only if the version is higher and the envelope
  opens with this device's key.

### 7.3 Distribution and rotation

Initial start:

1. The starter generates key version 1.
2. It fetches the device keys of all current local members through the normal
   key endpoint.
3. It seals the key to every device and publishes version 1 through
   `PUT /api/group-calls/{callId}/key`.
4. The server stores it and broadcasts `group_call_key` to the members.

Join from a device that has no envelope:

1. The joining device fetches the latest version; if no envelope for it is
   present, it generates the next version.
2. It seals the new key to every current device, publishes it, and connects with
   the new key.
3. Existing participants switch to the new version on `group_call_key`; frames
   encrypted with the previous version are kept briefly for in-flight media.

Leave:

1. A `participant_left` event marks the call change.
2. The server computes `rekeyBy` — the earliest currently connected participant
   by LiveKit `joinedAt`, or the starter if that data is unavailable — and
   includes it in the call view.
3. The client with that user id publishes the next version. If it disconnects
   before publishing, the next `group_call_updated` names another participant.
4. If the call became empty, no rekey happens: the room is ending.
5. A participant removed from the **chat** is removed from the LiveKit room by
   the backend and stops receiving envelopes; this is the security-critical
   case.

A voluntary leave from the call does not remove chat membership. That user can
still obtain later call keys as a group member and may rejoin; this is
intended. Revoking access requires removing the user from the chat, not just
leaving the call.

Group membership changes (member added/removed) also trigger a rekey by the
coordinator, so a removed member cannot decrypt later media and a new member
gets the current key.

### 7.4 LiveKit integration

- Browser: a custom `BaseKeyProvider` with versioned key slots plus the
  `livekit-client` E2EE worker. `ExternalE2EEKeyProvider` is enough for a
  single key, but replacing its slot loses in-flight frames during rotation.
- After `room.connect`, call `room.setE2EEEnabled(true)` before publishing any
  track; `localParticipant.isE2EEEnabled` is a getter.
- Rotation calls `onSetEncryptionKey(material, undefined, keyIndex)` with a
  monotonically increasing `keyIndex`. Previous keys stay in the provider ring,
  so a participant that has not switched yet can still decrypt in-flight
  frames.
- Spike result (Chromium): live rotation works with the versioned provider;
  the connection stays up (`connectionBreaks=0`); media resumes after about
  2–3.7 seconds, bounded by the next keyframe, not by signaling.
- v1 accepts that short freeze and rotates only on a real membership change.
  Forcing a keyframe/re-publishing the video track after a rekey is a follow-up
  optimisation, not a blocker.
- WebKit/Safari: the Linux WPE build in CI lacks encoded-transform support and
  could not certify the path. Real macOS Safari 15.4+ and iOS remain a manual
  test gate; the runtime feature check still blocks unsupported clients.
- If live rotation proves unreliable on a target browser, the fallback is to
  move the room to the next key by reconnecting participants to a new room
  with the same call card and a short “reconnecting” state. This fallback must
  be approved before it is used; it is not a silent downgrade.
- The client checks `isInsertableStreamSupported()` and/or
  `"transform" in RTCRtpSender.prototype`. Unsupported browsers see a blocking
  screen (“this browser cannot make E2EE group calls”); there is no plaintext
  fallback.
- E2EE is enabled before publishing any track and before connecting; all
  participants must enable it. A participant that fails to enable it is
  disconnected rather than allowed into the room.

Browser support is sufficient for v1 on current Chrome/Edge, Firefox 117+,
Safari 15.4+ and current mobile browsers. Old embedded webviews are covered by
the runtime check.

## 8. Frontend

### 8.1 Call card and banner

- The card is a system message in the timeline: “Алиса начала звонок”, a join
  button while active, participant avatars/count, and after the end “Звонок
  завершён · 12:34 · 5 участников”.
- While a call is active, a sticky banner above the composer shows the same
  join action and participant count, so the user does not have to scroll to the
  card.
- The chat-list row shows a phone icon and “Идёт звонок”; it does not increase
  the unread badge.
- The card is not selectable, replyable, forwardable, editable or searchable.

### 8.2 Full-screen call

- A full-screen overlay (desktop and mobile) with:
  - a responsive grid of participant tiles;
  - the active speaker highlighted;
  - a self-preview tile;
  - mute, camera on/off, leave, participant list;
  - a minimize action that collapses the call to the sticky bar.
- Video subscription is capped: at most 9 remote video tiles (the pinned tile
  plus the active speakers); other participants appear as audio/avatar tiles.
  This keeps 16 participants and E2EE within client CPU/bandwidth budgets.
- A quality ladder handles weak devices and poor networks without touching
  E2EE:
  1. reduce video tiles 9 → 4 → 1/pinned;
  2. drop to a lower simulcast layer and/or turn video off;
  3. switch to audio-only.
  The ladder is driven by LiveKit connection quality and local decode/CPU
  pressure, and the user can force “audio-only” from the call controls. E2EE
  stays on at every step.
- There is no plaintext opt-out in v1. A self-hosted instance policy may add a
  separate explicit plaintext mode later, but only with a persistent warning
  and server-side opt-in; it is not an automatic fallback.
- A participant with camera off or audio-only is shown by avatar and mute
  state.
- The call screen has a clear `E2EE` indicator; it never claims encryption when
  the room is not E2EE.
- No screen share controls in v1; the layout reserves space for them later.

### 8.3 Join and errors

- Join from the card/banner opens the full-screen call and requests
  microphone/camera permissions.
- Denied permissions allow joining audio-only or leaving; the UI explains what
  is missing.
- Errors are distinct: LiveKit unavailable, call full (16), call ended, group
  has remote members, browser lacks E2EE, key unavailable.
- If the key cannot be obtained, the client leaves the room and shows “could
  not establish a secure call”; it never publishes plaintext.

### 8.4 Multiple devices

`identity = userID`; a second device joining replaces the first LiveKit
connection. The first client receives the LiveKit disconnect event and shows
“call moved to another device”. There is no multi-device mixing in v1.

## 9. Lifecycle

```
idle ── start/join ──> active ── empty for 60 s ──> ended
                          │
                          └── chat deleted / LiveKit lost ──> ended
```

- Any local member may start or join. A second start joins the existing call.
- A call is active while at least one participant is connected, plus a 60 s
  empty-room grace so a reload or a short network drop does not end it.
- LiveKit's `departure_timeout` is the 60 s post-leave grace; `empty_timeout`
  covers a room that was created but never joined. Both are 60 s, and the
  backend also reconciles.
- When the room ends, the card gets `endedAt` and final duration; the active
  banner and chat-list badge disappear.
- No “end for everyone”; each participant leaves individually.
- The card stays in history forever (subject to normal message retention), and
  a new call after the end creates a new card and room.

## 10. Federation

v1 call actions are disabled for a group with any member whose domain differs
from the server domain. The UI explains that group calls are not available for
federated groups yet.

The v1 design keeps the following extension points:

- `callId` and `room` are explicit and not tied to the local server;
- keys are opaque envelopes, so a later federation layer can relay them to
  remote devices;
- the backend call record has no assumption that all participants connect to
  one SFU.

Federation is a separate design:

- choose between a shared SFU, a home-SFU-plus-bridge model, or a single host
  server for the room;
- define key-envelope relay and participant authorization between servers;
- define what happens when the owning server goes offline.

No federation code is part of this scope.

## 11. Failure handling

| Failure | Behavior |
|---|---|
| LiveKit is down | join fails with 503; no call card is created if the room cannot be created |
| Call is full | 409 with “call is full”; card stays active |
| Call already ended | card shows ended; join starts a new call |
| Webhook lost | reconcile ends the call; clients receive ended |
| Key envelope missing | client requests rekey; if still missing, leaves with a secure-call error |
| E2EE unsupported | blocking screen; no plaintext fallback |
| Participant removed from chat | backend removes them from the LiveKit room and stops sending envelopes |
| Page reload | user rejoins from the card; gets the current key version |
| Network drop | LiveKit reconnects; the 60 s empty grace covers the last participant |
| Duplicate webhooks | idempotent handlers ignore repeats |
| LiveKit room deleted manually | reconcile ends the call |

## 12. Security and privacy

- JWT grants are room-scoped and short-lived; no room-admin or list grants to
  clients.
- Webhook signatures are verified.
- The API validates chat membership on every call/key request.
- The 16-participant cap is enforced server-side and in the LiveKit room
  config.
- The E2EE key never reaches the server; logs must not contain envelopes,
  tokens or SDP.
- Call metadata is visible to the server by design and documented in the UI
  privacy text.
- Removing a member from the group terminates their LiveKit participation and
  prevents future envelopes.
- Rate-limit call start/join/key endpoints like other authenticated mutations.

## 13. Testing

### Unit

- local-only group guard, bot exclusion, 16 cap, one-active-call transaction;
- JWT grants and TTL;
- call card creation/update and unread/last-message exclusion;
- webhook idempotency and reconcile;
- key version monotonicity and envelope shape validation;
- key manager: initial key, join rekey, leave rekey, removed member, stale
  version, missing envelope;
- E2EE support guard.

### Integration

- token endpoint + real LiveKit test server: start, join, leave, room end;
- webhook updates the card and broadcasts SSE;
- key publication and fetch;
- push payload and chat-list flag;
- removed member cannot join and is disconnected.

### E2E

- three browser contexts in one local group: A starts, B and C join, all see
  each other, A leaves, card shows the reduced count, the last leaves and the
  card ends;
- a group with a remote member shows the disabled action;
- a browser without encoded transforms sees the blocking screen;
- a reloaded participant rejoins and gets the current key;
- a second device of the same user replaces the first.

Media assertions use fake devices. A manual test on real desktop + mobile is
required for NAT/TURN, camera/mic permissions and E2EE CPU.

## 14. Rollout

1. LiveKit deployment + config + a dev compose target.
2. Token endpoint and call record/card/webhooks behind `livekit.enabled`.
3. Card/banner/chat-list badge and SSE/push.
4. E2EE key manager and the rotation spike; block enablement until it passes.
5. Full-screen call UI and the 16-participant/video-subscription policy.
6. Enable for local-only groups; federated groups stay disabled.
7. Manual real-device pass and documentation.

Each stage keeps `livekit.enabled: false` in production until the E2EE path and
the manual test pass.

## 15. Acceptance criteria

- A local group of up to 16 can start, join and leave a call; the card, banner
  and chat-list badge reflect the state.
- Media is E2EE; the server and LiveKit cannot decode it; an unsupported
  browser cannot join. There is no plaintext fallback.
- Weak devices/poor networks degrade video tiles, simulcast layer or switch to
  audio-only; E2EE remains enabled at every step.
- A new participant can join at any time and gets the current key; leaving and
  group membership changes rotate the key.
- A removed group member cannot obtain new keys or stay in the room.
- The call ends after the last participant leaves and the 60 s grace, and the
  card shows the final duration.
- Reload, network drop, lost webhook and LiveKit restart have explicit,
  test-covered outcomes.
- Federated groups show a clear disabled state and never create a room.
- No ringtone is played for group calls; push/in-app notification is delivered
  without increasing unread.
- Desktop and mobile layouts, mute/camera/leave, participant list and the
  video-subscription cap work.
- All automated checks pass: backend race tests, frontend unit tests, e2e, lint.
