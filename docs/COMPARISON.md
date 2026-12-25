# How Fast Chat compares

> **Last checked:** 2026-12-25.
>
> This is a positioning table, not a benchmark. It compares public,
> user-visible capabilities from the vendors' own documentation and from this
> repository. It does not compare performance, security audits, compliance
> certifications or price. Features change; corrections are welcome.

**Legend:** ✅ available · ⚠️ partial or materially different · 🚧 planned, not
shipped · ❌ not available · — not applicable.

Fast Chat is a self-hosted, end-to-end encrypted messenger built around a single
Go binary and SQLite. It is not a drop-in replacement for Telegram, Slack,
Matrix or Discord. The point of the comparison is to make the trade-offs
explicit: what is already at parity, where Fast Chat deliberately differs, and
what is still missing.

Two details are worth calling out up front because they affect daily use:

- **Threads / «Обсуждения»** — Slack-style side conversations are already in the
  UI (Russian: «Обсуждение», English: `Reply` / `Create thread`).
- **GFM Markdown** — messages render with `react-markdown` + `remark-gfm`;
  fenced code blocks have a copy button and horizontal scrolling, which makes
  forwarding code snippets practical.

## Who it is for

- **Personal use.** A private server for family and friends: email allowlist
  instead of a phone number, E2EE by default, a PWA that works on any device, a
  native Android client and no vendor account in the middle.
- **Small teams and communities.** Groups, threads («Обсуждения»), pins,
  reactions, read receipts, files, 1-1 and E2EE group calls, channels and bots
  cover everyday collaboration. The bot API and SDKs make small automations
  practical.
- **Corporate self-hosted deployments.** The data stays on your infrastructure;
  the admin panel, audit log, bans and allowlist cover day-to-day operations.
  This is a good fit for a team that wants its own messenger without a SaaS
  dependency.

The corporate fit has a clear boundary: Fast Chat does not try to be an
enterprise collaboration suite. SSO/SCIM, retention/eDiscovery, formal
compliance certifications and a marketplace are listed as gaps below. If those
are hard requirements, Slack Enterprise Grid or Matrix with an identity
provider is the more honest choice.

## At a glance

| | Fast Chat | Telegram | Slack | Matrix/Element | Discord |
| --- | --- | --- | --- | --- | --- |
| Hosting | Self-hosted; one Go binary + SQLite | Cloud | SaaS | Self-hosted homeserver or matrix.org | SaaS |
| E2EE | Default for messages and files | Secret Chats only | No | Per-room; client-dependent | No for text |
| Federation | Native | No | Slack Connect (cross-org, not open) | Native | No |
| Bots | Bot API + TypeScript/Python SDKs | Large bot platform | Apps, workflows, marketplace | Appservices, widgets, bots | Large bot platform |
| Calls | 1-1 WebRTC + E2EE group calls (LiveKit); screen sharing planned | 1-1 + group video chats | Huddles + screen sharing | 1-1/group via Element Call | Voice channels + screen sharing |
| Native apps | PWA + Android (React Native); iOS planned | All major platforms | All major platforms | Element on all major platforms | All major platforms |
| Channels | ✅ E2EE channels, including federated `@handle@domain` | Channels | Channels | Rooms and spaces | Servers and channels |
| Scale model | Federation across instances; SQLite per instance | Central cloud | SaaS | Federation of homeservers | Central cloud |

## Hosting and trust

| Capability | Fast Chat | Telegram | Slack | Matrix/Element | Discord |
| --- | --- | --- | --- | --- | --- |
| Self-hosting | ✅ Single binary, Docker or systemd | ❌ | ❌ | ✅ Homeserver | ❌ |
| Open source | ✅ MIT | ⚠️ Clients open; server proprietary | ❌ | ✅ Spec and multiple implementations | ❌ |
| Identity | `nick:domain` | Phone number | Email + workspace | `@user:server` | Username/email |
| Registration | ✅ Email allowlist | Phone number | Workspace invite | Homeserver policy | Invite |
| E2EE | ✅ Default for messages and files; server-mode bots are plaintext by design | ⚠️ Secret Chats only; cloud chats are not E2EE | ❌ EKM is server-side encryption, not E2EE | ⚠️ Per-room; Element enables it for private rooms | ⚠️ No for text; voice/video E2EE is separate |
| Federation | ✅ Native server-to-server | ❌ | ⚠️ Slack Connect connects workspaces, not open federation | ✅ Native | ❌ |
| Data ownership | ✅ Your server and your database | ⚠️ Vendor cloud | ⚠️ Vendor SaaS | ✅ Your homeserver | ⚠️ Vendor SaaS |

## Messaging and collaboration

| Capability | Fast Chat | Telegram | Slack | Matrix/Element | Discord |
| --- | --- | --- | --- | --- | --- |
| 1-1 chats | ✅ | ✅ | ✅ | ✅ | ✅ |
| Group chats | ✅ | ✅ | ✅ | ✅ | ✅ |
| Channels / communities | ✅ E2EE channels (public/private, federated) | ✅ Channels | ✅ Channels | ✅ Rooms and spaces | ✅ Servers and channels |
| Threads / discussions | ✅ Slack-style «Обсуждения» | ⚠️ Replies and forum topics, not Slack-style threads | ✅ Threads | ✅ Element threads; client-dependent | ✅ Threads |
| Reactions | ✅ | ✅ | ✅ | ✅ | ✅ |
| Read status | ✅ Per-message receipts | ⚠️ 1-1 only; not a full group receipt | ⚠️ Limited/varies | ✅ Read receipts | ❌ No per-message receipts |
| Typing / presence | ✅ | ✅ | ✅ | ✅ | ✅ |
| @mentions | ❌ Not implemented | ✅ | ✅ | ✅ | ✅ |
| Pins | ✅ | ✅ | ✅ | ✅ | ✅ |
| Edit / delete | ✅ | ✅ | ✅ | ✅ | ✅ |
| Forwarding | ✅ Messages and attachments | ✅ | ✅ | ✅ | ✅ |
| Files and voice messages | ✅ Photos, video, audio, voice, documents | ✅ | ✅ | ✅ | ✅ |
| Search | ✅ | ✅ | ✅ History depends on plan | ⚠️ Client/server-dependent | ✅ |
| Calls | ✅ 1-1 WebRTC + E2EE group calls (LiveKit) | ✅ 1-1 + group video chats | ✅ Huddles with audio/video/screen sharing | ✅ 1-1 and group via Element Call | ✅ Voice channels, group video, screen sharing |
| Group calls / screen sharing | ⚠️ Group calls ✅; screen sharing and recording planned | ✅ | ✅ | ✅ | ✅ |
| Markdown / GFM | ✅ GFM tables, lists, links, code fences | ⚠️ Formatting; Bot API MarkdownV2/HTML, not GFM | ⚠️ `mrkdwn` subset, not GFM | ⚠️ Client-dependent; Element supports Markdown-ish input | ⚠️ Markdown subset, no tables |
| Code blocks with copy | ✅ Copy button and horizontal scroll | ✅ Code formatting | ✅ Code blocks | ⚠️ Client-dependent | ✅ Code blocks |

## Client and ecosystem

| Capability | Fast Chat | Telegram | Slack | Matrix/Element | Discord |
| --- | --- | --- | --- | --- | --- |
| Native apps | ⚠️ PWA + Android (React Native); iOS planned | ✅ All major platforms | ✅ All major platforms | ✅ Element on all major platforms | ✅ All major platforms |
| Offline use | ✅ PWA + IndexedDB, Android offline-first (SQLite + outbox) | ⚠️ Native cache/queue; behavior varies | ⚠️ Limited | ⚠️ Client-dependent | ⚠️ Limited |
| Push notifications | ⚠️ Web Push + Unified Push/ntfy on Android; no iOS APNs yet | ✅ Native push | ✅ Native push | ⚠️ Client-dependent (UnifiedPush/APNs) | ✅ Native push |
| Bots | ✅ Bot API + TypeScript/Python SDKs | ✅ Large Bot API and mini apps | ✅ Apps, workflows, marketplace | ✅ Appservices, widgets, bots | ✅ Large bot platform |
| Integrations / marketplace | ❌ Bots and SDKs only | ⚠️ Bots and mini apps | ✅ Marketplace | ⚠️ Bridges and widgets | ✅ Apps |
| Admin / moderation | ✅ Admin panel, audit log, bans, allowlist | ⚠️ Group admin and bots; no self-hosted server admin | ✅ Workspace and enterprise admin | ⚠️ Homeserver admin and room moderation; tooling varies | ✅ Server roles and moderation |
| SSO / SCIM / compliance | ❌ | ❌ | ✅ Enterprise Grid | ⚠️ Via IdP; homeserver-dependent | ❌ |

## Scale and storage

It is tempting to describe Fast Chat as a small self-hosted messenger, but that
label is too simple. The architecture does not forbid a powerful server: Go
handles concurrency well and the workload is mostly I/O-bound. A full local
run on 2026-12-25 (~57 min, 150 users / 17 chats / 8000 messages, backend and
generator on the same 16 vCPU / 14 GiB host): `read` at 100 VU — 1193 req/s
(p95 `list_messages` 52 ms), plateauing at 1191 req/s at 150 VU with p95
110 ms; `write` at 75 VU — 1168 req/s (p95 `send_message` 58 ms); `mixed` at
50 VU for 20 min — 328 req/s (p95 `send_message` 815 ms); a further 20-min
soak at 50 VU — 275 req/s (p95 1055 ms); SSE with 1024 subscribers and 2
senders — p99 delivery 21.5 ms, 3.23M events, resync 0; no network errors or
OOM, DB grew to 369 MiB and WAL to 146 MiB. This is a single-instance baseline
without federation, calls, HTTPS or push delivery; details are in
`docs/LOADTEST.md`.

What scales today:

- **Vertical:** a single instance can use more CPU and RAM. The Go runtime and
  SQLite are a reasonable fit for a self-hosted instance with a modest number of
  active users.
- **Across instances:** federation lets different users and groups live on
  different servers. That is horizontal scaling at the level of the network, not
  a way to add stateless replicas behind one domain.
- **Not one hot group:** a federated group is created on its owner server and
  replicated to the participants. The owner remains the write path, so
  federation does not shard a single very active group across servers.

The known bottleneck is SQLite. The store uses GORM with the pure-Go SQLite
driver, WAL, `synchronous(NORMAL)`, a four-connection pool and
`_txlock=immediate`; the driver applies a 5-second busy timeout. That is a
deliberate fit for small self-hosted instances, but SQLite has a single writer.
Write-heavy workloads with many concurrent users will hit lock contention
before the Go HTTP layer does. The code already chunks large `IN` lists below
SQLite's 32,766-variable limit, which is another sign that the current storage
layer is SQLite-shaped rather than database-agnostic.

A PostgreSQL backend is technically plausible because GORM provides a driver
seam, but it is **not a drop-in change**. The SQLite-specific DSN pragmas,
migrations and variable-limit chunking would need porting, and the service
layer would need a real dialect and migration test matrix. It is a possible
future path if a deployment outgrows SQLite, not a scheduled feature and not a
promise.

The fair summary is: Fast Chat can grow by moving to a bigger server and by
running more federated instances; it cannot yet claim the managed, distributed
scale of Telegram, Slack or Discord, and it should not do so without load tests.

## UI details worth calling out

These are small compared with federation, but they are the things users notice
when they switch from Slack or Telegram.

- **Threads / «Обсуждения».** A message can start a side conversation without
  polluting the main chat. The Russian UI calls it «Обсуждение», the English UI
  uses `Reply` / `Create thread`. This is the Slack-style model, not a Telegram
  reply chain.
- **Markdown and code.** GFM tables, lists, links and fenced code blocks are
  rendered in the message body. Code blocks have a copy button and horizontal
  scrolling; the scroll hint makes long lines discoverable on mobile.
- **Forwarding.** Messages can be forwarded to another chat, and attachments are
  downloaded and re-uploaded (decrypted and re-encrypted when needed) rather
  than merely referenced.
- **Reactions, pins and read receipts.** The everyday Slack/Telegram vocabulary
  is present, including per-message read status.
- **Bot keyboards.** The root bot and inline keyboards make bot interactions
  possible without a separate app.
- **Favorites.** «Избранное» is the equivalent of Telegram's Saved Messages for
  notes and links to yourself.

## Design references: Telegram and Slack

Fast Chat's interaction model was informed by Telegram and Slack. This is a
design reference, not code reuse, endorsement or affiliation.

From **Telegram**:

- the shape of the Bot API (`getMe`, `getUpdates`, `sendMessage`), long polling,
  inline keyboards and callback answers;
- the root-bot pattern for managing bots from inside the messenger;
- message lifecycle actions such as edit, delete, pin and forward;
- «Избранное» as a personal Saved Messages equivalent.

From **Slack**:

- threads / «Обсуждения» as a first-class side conversation;
- reactions, pins and read status as everyday collaboration primitives;
- an operator-facing admin panel with an audit log;
- the idea that a group should feel like a workspace, without pretending to be a
  full Slack workspace with channels, apps and enterprise controls.

## Where Fast Chat deliberately differs

- **E2EE by default.** Messages and attachments are encrypted in the client. The
  server stores ciphertext and cannot read message contents. Server-mode bots
  are the deliberate exception and are plaintext by design.
- **Federation instead of a central cloud.** Users are `nick:domain`; servers
  exchange signed requests. You can talk to people on another instance without
  an account on yours.
- **One binary and SQLite.** No external database, message queue or SaaS in the
  middle. The trade-off is a smaller operational surface and a known storage
  ceiling.
- **Self-hosted identity.** Email allowlist instead of a phone number, no
  vendor account and no central directory.
- **A small bot API instead of an app platform.** Bots are first-class, but the
  API is intentionally smaller than Telegram's or Slack's ecosystems.
- **PWA + Android.** One web codebase serves desktop and mobile browsers; a
  native React Native Android app also exists, while iOS and desktop apps remain
  planned.

## Where it is not there yet

Current gaps, stated plainly:

- screen sharing and call recording;
- native iOS and desktop apps (the PWA and an Android client exist);
- @mention notifications and highlighting;
- personal contact display names (a per-user address book);
- inline keyboards and locations in federated bot chats;
- SSO, SCIM, retention, eDiscovery and formal compliance certifications;
- an app marketplace or a bridge ecosystem (Matrix is the better choice if you
  need bridges);
- large public discovery and moderation at Telegram/Slack/Discord scale;
- a full long soak and a capacity envelope measured on a separate generator host
  (first local measurements are in `docs/LOADTEST.md`).

## Planned, not shipped

These are on the roadmap but have no dates and are not commitments:

- screen sharing; call recording is a separate decision;
- native iOS and desktop apps;
- @mentions and notifications;
- personal contact display names;
- inline keyboards/locations in federated bot chats;
- SQLite/store architectural refactoring without PostgreSQL;
- a PostgreSQL backend only if a real deployment needs it.

## Why not just Telegram, Slack, Matrix or Discord?

**Telegram** is excellent at reach, native apps, channels and its bot ecosystem.
But cloud chats are not end-to-end encrypted, the server is proprietary and
there is no self-hosting or open federation. Fast Chat is for people who want
their own server and E2EE by default and are willing to accept a smaller
ecosystem.

**Slack** is a mature team SaaS with channels, huddles, an app marketplace and
enterprise controls. It has no E2EE and is not self-hosted or federated. Fast
Chat covers the messaging core and adds self-hosting and E2EE, but it does not
try to reproduce Slack's workspace, marketplace or compliance stack.

**Matrix/Element** is the closest self-hosted, federated and encrypted
alternative, with a much larger ecosystem, bridges and native apps. Fast Chat is
smaller and simpler: one binary, SQLite, a small bot API and a familiar UI. If
you need bridges, broad client choice or a mature federation ecosystem, use
Matrix.

**Discord** is built for communities, voice channels and screen sharing, with a
huge bot platform. It is a central service with no self-hosting and no E2EE for
text. Fast Chat is a self-hosted, E2EE messenger for smaller groups; it is not a
Discord community server replacement.

## Sources

Official product pages, accessed 2026-12-02:

- Telegram: <https://telegram.org/faq>, <https://core.telegram.org/bots>,
  <https://telegram.org/tour/channels>
- Slack: <https://slack.com/features>, <https://slack.com/features/huddles>,
  <https://slack.com/enterprise-key-management>
- Matrix: <https://matrix.org/>, <https://element.io/features>
- Discord: <https://discord.com/features>
- Fast Chat: [README](../README.md), [ARCHITECTURE.ru.md](../ARCHITECTURE.ru.md)

If a cell is wrong or has gone stale, open an issue with the source. The table
is intentionally conservative: when a feature varies by client, plan or
deployment, it is marked partial rather than claimed as a clean yes.
