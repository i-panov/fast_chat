# Fast Chat

**Self-hosted, end-to-end encrypted messenger with federation, bots, PWA, Android app and WebRTC calls.**
Go + React + SQLite.

[![CI](https://github.com/i-panov/fast_chat/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/i-panov/fast_chat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Docker](https://github.com/i-panov/fast_chat/actions/workflows/docker.yml/badge.svg?branch=master)](https://github.com/i-panov/fast_chat/actions/workflows/docker.yml)
[![CodeQL](https://github.com/i-panov/fast_chat/actions/workflows/codeql.yml/badge.svg?branch=master)](https://github.com/i-panov/fast_chat/actions/workflows/codeql.yml)

**English** · [Русский](README.ru.md)

![Fast Chat desktop chat](docs/assets/screenshots/desktop/01-chat.png)

## Why Fast Chat?

- **Your server, your data.** A single Go binary with SQLite. No external database, no message queue, no SaaS in the middle.
- **End-to-end encryption by default.** Messages and attachments are encrypted in the browser; the server stores ciphertext and cannot read them.
- **Federated like email.** Users are `nick:domain`. Your server talks to other servers through signed requests, so people on different instances can chat without an account on yours.
- **Bots are first-class.** A long-polling Bot API, TypeScript and Python SDKs, and ready-made Hermes/DSH plugins.
- **Works offline.** A PWA with IndexedDB and outbox, a native Android app with an offline-first SQLite store, background sync and Web Push/Unified Push.
- **Calls included.** 1-1 WebRTC and E2EE group calls on a self-hosted LiveKit SFU, with configurable STUN/TURN, federated 1-1 signalling and federated owner-hosted group calls.
- **Familiar where it matters.** Slack-style threads («Обсуждения»), GFM Markdown with copyable code blocks, forwarding, reactions and read receipts.

## Features

- **E2EE v3** — one account master key (X25519 + Ed25519), encrypted messages and files, multi-device key distribution, encrypted backup v4 with password + WebAuthn PRF, and a local lock.
- **Federation** — RSA-SHA256 signed server-to-server requests with nonce/timestamp, a durable outbox, catch-up sync, federated groups, federated bot chats and streamed federated files. Protocol v2 is published at `/.well-known/fast-chat`.
- **Messaging** — private and group chats, threads, reactions, read statuses, pins, edits, deletions, message search, attachments (photos, video, audio, voice, documents), location sharing, blocks.
- **Bots** — root bot with menus, 1-1 bot chats, inline keyboards, callback answers, files and locations; server-mode bots (plaintext) and E2EE bots.
- **Clients** — React 19 + Mantine PWA (TanStack Router, Tailwind, English/Russian UI, dark theme, responsive layout) and a native Android React Native app (`mobile/`) with SQLite offline-first storage, Unified Push/ntfy, local lock/backup and E2EE group calls.
- **Operations** — health/readiness probes, structured logs, rate limits, SSRF guards, admin panel with audit log, bans that revoke sessions, push subscriptions and device keys.
- **Quality gates** — `go test -race`, shared/frontend/mobile Vitest suites, Playwright e2e (including two real browsers in calls and a federated stand), CI across three time zones.

## How it compares

Fast Chat is not a drop-in replacement for Telegram or Slack. It trades their
native-app ecosystems and managed scale for self-hosting, E2EE by default and
federation. The short version:

| | Fast Chat | Telegram | Slack | Matrix/Element | Discord |
| --- | --- | --- | --- | --- | --- |
| Hosting | Self-hosted; one Go binary + SQLite | Cloud | SaaS | Self-hosted homeserver or matrix.org | SaaS |
| E2EE | Default for messages and files | Secret Chats only | No | Per-room; client-dependent | No for text |
| Federation | Native | No | Slack Connect (cross-org, not open) | Native | No |
| Bots | Bot API + TypeScript/Python SDKs | Large bot platform | Apps and marketplace | Appservices and widgets | Large bot platform |
| Calls | 1-1 WebRTC + E2EE group calls (LiveKit); screen sharing planned | 1-1 + group video chats | Huddles + screen sharing | 1-1/group via Element Call | Voice channels + screen sharing |
| Native apps | PWA + Android (React Native); iOS planned | All major platforms | All major platforms | Element on all major platforms | All major platforms |
| Channels | E2EE channels, including federated `@handle@domain` | Channels | Channels | Rooms and spaces | Servers and channels |
| Scale model | Federation across instances; SQLite per instance | Central cloud | SaaS | Federation of homeservers | Central cloud |

**Planned, not shipped:** screen sharing/recording, native iOS/desktop apps,
@mentions, personal contact names, inline keyboards/locations in federated bot
chats and the SQLite/store refactor.
The [full comparison](docs/COMPARISON.md) covers the details, the honest gaps and
the storage/scaling caveats (SQLite single writer, load-test results tracked in `docs/LOADTEST.md`).

## Who it is for

- **Personal use.** A private server for family and friends: no phone number,
  email allowlist, E2EE by default and a PWA that works on any device.
- **Small teams and communities.** Groups, threads («Обсуждения»), pins,
  reactions, files, calls and bots cover everyday collaboration without a SaaS
  account.
- **Corporate self-hosted deployments.** Your data stays on your infrastructure;
  the admin panel, audit log, bans and allowlist cover day-to-day operations. For
  SSO/SCIM, retention/eDiscovery and formal compliance certifications, see the
  gaps in the comparison.

| Desktop | Mobile |
| --- | --- |
| ![Group chat](docs/assets/screenshots/desktop/02-group.png) | ![Mobile chat](docs/assets/screenshots/mobile/01-chat.png) |

## Quick start

Requirements: **Go 1.26+** and **Node.js 24+**.

```bash
git clone https://github.com/i-panov/fast_chat.git
cd fast_chat

# Terminal 1: backend on :8080
make backend:run

# Terminal 2: frontend on :5173
make frontend:run
```

Open <http://localhost:5173>, enter an email and sign in. The development config has email debug mode enabled, so the verification code is shown in the UI instead of being sent.

## Deployment

Both paths run the same binary and the same configuration model. Pick one.
The end-to-end home-server walkthrough (Docker, Caddy, coturn, LiveKit, ports
and verification) is in [`docs/DEPLOY.ru.md`](docs/DEPLOY.ru.md) (Russian).

| | Docker | Bare metal |
| --- | --- | --- |
| Runtime | container image + Compose | Go binary + systemd |
| Config | `config/docker.prod.yaml` | `config/prod.yaml` |
| State | `/data` volume | `/var/lib/fastchat` |
| Host toolchain | Docker only | Go + Node for `make build` |
| Upgrade | `docker compose pull` | rebuild the binary |
| TLS | Caddy on the host (or a container) | Caddy on the host |
| TURN (optional) | `deploy/coturn` | `deploy/coturn` or native coturn |
| Group calls (optional) | `deploy/livekit` profile | external LiveKit + `livekit` config |

### Docker

```bash
cp config/docker.prod.yaml.example config/docker.prod.yaml  # set server.public_domain, SMTP and allowed_emails
cp docker-compose.override.example.yml docker-compose.override.yml
chmod 600 docker-compose.override.yml config/docker.prod.yaml
mkdir -p data
sudo chown 1000:1000 config/docker.prod.yaml data
docker compose up -d --build
```

The container listens on `127.0.0.1:8080`, keeps state in `./data`, and reads the configuration from `./config/docker.prod.yaml`; the Docker example already points the database, uploads and keys at `/data`. It runs as UID 1000, so `./data` must be writable and `./config/docker.prod.yaml` readable by that user (`chown 1000:1000 config/docker.prod.yaml data` if needed). Put a TLS reverse proxy in front of it; the image's default config is `config/docker.yaml`, which is only a starting point. If you mount an existing `prod.yaml`, update `server.trusted_proxies` for the Docker network; the bundled `config/docker.yaml` trusts the default bridge (`172.16.0.0/12`). Back up `./data` with `sqlite3 .backup` (or stop the container) instead of copying a live WAL database. Published multi-arch images live at `ghcr.io/i-panov/fast_chat`.

For calls behind a symmetric NAT, start the optional coturn from [`deploy/coturn`](deploy/coturn/README.md) and put the same secret into `ice.turn[].secret`.

Group calls need the optional LiveKit SFU. The compose service sits behind the
`livekit` profile, so the default stack does not start it:

```bash
# docker-compose.override.yml: FASTCHAT_LIVEKIT_URL, FASTCHAT_LIVEKIT_API_KEY,
# FASTCHAT_LIVEKIT_API_SECRET and LIVEKIT_KEYS (32+ random hex chars).
docker compose --profile livekit up -d
```

`deploy/livekit/config.yaml` is mounted read-only and is the source of truth for
the room cap/timeouts and the webhook; it must be reachable at
`LIVEKIT_URL` over TLS in production. Set `FASTCHAT_LIVEKIT_ENABLED=true` (or
`livekit.enabled: true` in the config) and keep `livekit.enabled: false` until
the SFU and its certificate work. See [`deploy/livekit/README.md`](deploy/livekit/README.md)
for ports, firewall/NAT and the manual checklist.

### Bare metal

Full install guide: [`deploy/baremetal/README.md`](deploy/baremetal/README.md).

```bash
make build
cp config/prod.yaml.example config/prod.yaml
# edit server.public_domain, SMTP and other settings
./backend/bin/fastchat --config=config/prod.yaml
```

`server.public_domain` is part of every user ID (`nick:domain`) and of the federation identity: changing it later requires a migration. Put the binary behind a TLS reverse proxy; `deploy/baremetal/Caddyfile` and `deploy/baremetal/fastchat.service` are working examples. The frontend is served by the binary from `frontend/dist`.

Both deployment paths are supported; Docker images are built by CI and published to `ghcr.io/i-panov/fast_chat` on every master push and tag.

## Architecture

The backend is one Go process with strict layers:

| Package | Responsibility |
| --- | --- |
| `transport` | Huma v2 HTTP API, auth and federation middleware |
| `service` | Business logic: auth, chats, messages, files, bots, federation, sync, calls |
| `store` | GORM + SQLite, presence counters, durable federation outbox |
| `federation` | RSA signatures, peer discovery, retries and catch-up |
| `sse` | Real-time hub with heartbeats and authorized connections |
| `push` | Web Push (RFC 8030) with VAPID, plus Unified Push/ntfy for Android |
| `email`, `config`, `model` | SMTP delivery, YAML/env configuration, data models |

The web frontend is a React PWA backed by the platform-neutral `@fastchat/shared` core (`packages/shared`, npm workspaces); the native Android client lives in `mobile/` and reuses the same shared core. The E2EE protocol and key lifecycle live in `packages/shared/src/e2ee` (web adapters and re-exports in `frontend/src/e2ee`), the browser database/outbox adapters in `frontend/src/db` and `frontend/src/platform`, the mobile adapters in `mobile/src/platform`, and calls in `frontend/src/calls` and `mobile/src/calls`. Real-time updates arrive over SSE; WebRTC/LiveKit handle media.

Deeper architecture, federation and operations notes: [ARCHITECTURE.ru.md](ARCHITECTURE.ru.md) (in Russian; an English translation is planned).

## Security

- E2EE messages and attachments are encrypted in the client. The server keeps envelopes, public keys and an encrypted backup; it cannot decrypt message contents.
- Federation requests are signed with the server key and rejected on replay (timestamp + nonce). Private-address federation targets are blocked unless explicitly enabled for local development.
- Server-mode bots are plaintext by design: files and locations sent by such bots are visible to the server.
- To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## Bots and SDKs

The Bot API is a small long-polling HTTP API: `getMe`, `getUpdates`, `sendMessage`, `sendFile`, `uploadFile`, locations, inline keyboards and E2EE bots.

- TypeScript SDK: [`sdk/typescript`](sdk/typescript/README.md)
- Python SDK: [`sdk/python`](sdk/python/README.md)
- Hermes Agent plugin: [`integrations/hermes-fastchat`](integrations/hermes-fastchat/README.md)
- DSH plugin: [`integrations/dsh-fastchat`](integrations/dsh-fastchat/README.md)

Create a bot in the app: open `@root_bot` and send `/newbot`, or use **Account → Bots**. The token is shown once.

## Federation

Federation is the reason the identity includes a domain. A client always talks to its own server; servers exchange signed HTTP requests for chat creation, messages, edits, deletions, groups, bots, files and call signalling.

- Users: `alice:chat.example.com`
- Discovery: `/.well-known/fast-chat` (server domain + protocol versions)
- Transport: signed `POST/GET/DELETE /api/federated/*`
- Delivery: durable outbox with retries and ordered per-peer operations
- Recovery: catch-up sync closes gaps after downtime

Two servers can serve one conversation without either client trusting the other server.

Federated group calls are hosted by the server that owns the chat. That server needs LiveKit enabled with a public WSS URL; member servers do not need their own LiveKit, but both sides must speak federation protocol v3.

## Status and roadmap

Fast Chat is **pre-1.0**. The core is in production on a self-hosted instance, but APIs, storage details and the federation protocol may still change.

Next: public English documentation, release packaging, stable federation compatibility policy and a long soak / separate-host load-test pass. Longer term: screen sharing/recording, native iOS/desktop apps, @mentions, personal contact names and the SQLite/store refactor.

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
make lint          # Go + frontend + TypeScript SDK + Python (ruff, mypy)
make test          # Go + Vitest + both SDKs
make frontend:e2e  # Playwright: calls in two real browsers
```

Good first issues are labelled `good first issue`. For larger changes, open an issue first so the design can be discussed.

## License

MIT — see [LICENSE](LICENSE).

Copyright (c) 2026 Панов Илья (i-panov).

---

Fast Chat is a self-hosted messenger. It is **not affiliated with LMSYS FastChat**, an LLM serving project.
