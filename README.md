# Fast Chat

**Self-hosted, end-to-end encrypted messenger with federation, bots, PWA and WebRTC calls.**  
Go + React + SQLite.

[![CI](https://github.com/i-panov/fast_chat/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/i-panov/fast_chat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**English** · [Русский](README.ru.md)

![Fast Chat desktop chat](assets/screenshots/desktop/01-chat.png)

## Why Fast Chat?

- **Your server, your data.** A single Go binary with SQLite. No external database, no message queue, no SaaS in the middle.
- **End-to-end encryption by default.** Messages and attachments are encrypted in the browser; the server stores ciphertext and cannot read them.
- **Federated like email.** Users are `nick:domain`. Your server talks to other servers through signed requests, so people on different instances can chat without an account on yours.
- **Bots are first-class.** A long-polling Bot API, TypeScript and Python SDKs, and ready-made Hermes/DSH plugins.
- **Works offline.** A PWA with IndexedDB, an outbox, background sync and Web Push.
- **Calls included.** WebRTC audio/video with configurable STUN/TURN, including federated signalling.

## Features

- **E2EE v3** — one account master key (X25519 + Ed25519), encrypted messages and files, multi-device key distribution, encrypted backup v4 with password + WebAuthn PRF, and a local lock.
- **Federation** — RSA-SHA256 signed server-to-server requests with nonce/timestamp, a durable outbox, catch-up sync, federated groups, federated bot chats and streamed federated files. Protocol v2 is published at `/.well-known/fast-chat`.
- **Messaging** — private and group chats, threads, reactions, read statuses, pins, edits, deletions, message search, attachments (photos, video, audio, voice, documents), location sharing, blocks.
- **Bots** — root bot with menus, 1-1 bot chats, inline keyboards, callback answers, files and locations; server-mode bots (plaintext) and E2EE bots.
- **Client** — React 19 + Mantine, TanStack Router, Tailwind, English/Russian UI, dark theme, responsive mobile layout.
- **Operations** — health/readiness probes, structured logs, rate limits, SSRF guards, admin panel with audit log, bans that revoke sessions, push subscriptions and device keys.
- **Quality gates** — 622 Go tests, 986 frontend tests, 19 Playwright scenarios (including two real browsers in a call and a federated stand), CI across three time zones.

| Desktop | Mobile |
| --- | --- |
| ![Group chat](assets/screenshots/desktop/02-group.png) | ![Mobile chat](assets/screenshots/mobile/01-chat.png) |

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

### Production build

```bash
make build
cp config/prod.yaml.example config/prod.yaml
# edit server.public_domain, SMTP and other settings
./backend/bin/fastchat --config=config/prod.yaml
```

`server.public_domain` is part of every user ID (`nick:domain`) and of the federation identity: changing it later requires a migration. Put the binary behind a TLS reverse proxy; `config/Caddyfile` and `config/fastchat.service` are working examples. The frontend is served by the binary from `frontend/dist`.

Docker packaging is on the roadmap; today the deployment is the binary + systemd + Caddy.

## Architecture

The backend is one Go process with strict layers:

| Package | Responsibility |
| --- | --- |
| `transport` | Huma v2 HTTP API, auth and federation middleware |
| `service` | Business logic: auth, chats, messages, files, bots, federation, sync, calls |
| `store` | GORM + SQLite, presence counters, durable federation outbox |
| `federation` | RSA signatures, peer discovery, retries and catch-up |
| `sse` | Real-time hub with heartbeats and authorized connections |
| `push` | Web Push (RFC 8030) with VAPID |
| `email`, `config`, `model` | SMTP delivery, YAML/env configuration, data models |

The frontend is a React PWA. The E2EE layer lives in `frontend/src/e2ee`, the offline database and outbox in `frontend/src/db`, and calls in `frontend/src/calls`. Real-time updates arrive over SSE; WebRTC handles media.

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

## Status and roadmap

Fast Chat is **pre-1.0**. The core is in production on a self-hosted instance, but APIs, storage details and the federation protocol may still change.

Next: Docker images, public English documentation, release packaging, and a stable federation compatibility policy.

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
make lint          # golangci-lint + biome + eslint
make test          # Go tests + Vitest
make frontend:e2e  # Playwright: calls in two real browsers
```

Good first issues are labelled `good first issue`. For larger changes, open an issue first so the design can be discussed.

## License

MIT — see [LICENSE](LICENSE).

Copyright (c) 2026 Панов Илья (i-panov).

---

Fast Chat is a self-hosted messenger. It is **not affiliated with LMSYS FastChat**, an LLM serving project.
