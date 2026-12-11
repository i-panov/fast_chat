# LiveKit for group calls

LiveKit is the SFU that carries group-call media. The Fast Chat backend stays
the source of truth for membership, permissions and the call card; it issues a
short-lived JWT and the browser connects to LiveKit directly.

One node only. No Redis, no multi-node routing in v1.

## Version

The image tag is pinned in `docker-compose.yml`; override the `image:` line in
`docker-compose.override.yml` when bumping it:

```yaml
services:
  livekit:
    image: livekit/livekit-server:v1.13.11
```

`v1.13.11` is the release Gate 0 (the E2EE key-rotation spike) ran against.
Bump it deliberately and re-run the opt-in group-call suite:
`docker compose -f frontend/e2e/group-calls.compose.yml up -d` then
`cd frontend && npx playwright test --config=playwright.groupcalls.config.ts`.
`latest` is not used.

## Starting

The SFU is behind the `livekit` compose profile, so a plain
`docker compose up` does not start it (missing `LIVEKIT_KEYS` would fail
anyway). Start it explicitly:

```sh
docker compose --profile livekit up -d
```

## Ports and firewall

| Port | Exposure | Purpose |
|---|---|---|
| 7880/tcp | loopback only | HTTP/WebSocket signalling, behind the TLS proxy |
| 7881/tcp | public | WebRTC over TCP fallback |
| 7882-7885/udp | public | WebRTC media, UDP mux |

Open `7881/tcp` and `7882-7885/udp` in the host firewall and in the router or
cloud security group. Do not expose `7880` directly: clients must reach it
through TLS as `wss://livekit.<domain>`.

`rtc.udp_port` multiplexes every room over a small fixed set of UDP sockets
(one per vCPU in the shipped config, `7882-7885`). A single `7882` also works;
keep the value in sync with the `docker-compose.yml` port mapping and the
firewall. Do not combine it with `port_range_start`/`port_range_end`: LiveKit
ignores the range when `udp_port` is set. This replaces the old
`50000-60000` range, which made Docker start one `docker-proxy` process per
port — ten thousand of them on a Raspberry Pi.

`docker-compose.yml` binds `7880` to `127.0.0.1` and publishes the media ports
directly. If you prefer host networking, remove the `ports` block and let
LiveKit bind the same ports on the host; keep the firewall rules identical.

## Configuration and keys

`config.yaml` is mounted read-only into the container and is the source of
truth for the SFU: ports, room timeouts, the participant cap and the webhook.
It contains no secrets. The key pair is injected as `LIVEKIT_KEYS` from the
local `docker-compose.override.yml`:

```yaml
services:
  livekit:
    environment:
      LIVEKIT_KEYS: "fastchat: <long-random-secret>"
```

The part before the colon in `LIVEKIT_KEYS` is the public key *name*, not the
secret. It must match `webhook.api_key` in `config.yaml` and `livekit.api_key`
in the Fast Chat config ("fastchat" by default), because that is the key name
LiveKit uses to sign webhook requests. Renaming it means updating all three
places. The secret itself never lands in a committed file. Generate it with
`openssl rand -hex 32`: LiveKit parses `LIVEKIT_KEYS` as YAML, so the value must
not contain spaces, `#` or `: `.

Both room timeouts are integers, in seconds: a value like `60s` fails to parse.
`room.empty_timeout` covers the case where nobody ever joins; the post-leave
grace the call lifecycle relies on is `room.departure_timeout`, also 60 s.
`room.max_participants: 16` caps the room at the SFU as well as in the backend.
`webhook.urls` points at the Fast Chat webhook
(`http://fastchat:8080/api/livekit/webhook`); change it if the backend is not
reachable under that name on the compose network. The webhook endpoint arrives
with the webhook task (Task 7); until then LiveKit receives a 404 for each
delivery and retries it, which is expected. `rtc.use_external_ip: true` makes a
cloud host behind NAT advertise its mapped public address; it needs outbound
access to a STUN server. On a LAN-only host that is not behind NAT set
`rtc.use_external_ip: false` and, if the detected interface is not the one
clients should reach, pin `rtc.node_ip` to the advertised LAN address.

Enable the backend section in `config/prod.yaml` or `config/docker.prod.yaml`.
The environment is the primary source for the key pair, so the YAML file only
needs the switch, the URL and the cap:

```yaml
livekit:
    enabled: true
    url: "wss://livekit.<domain>"
    max_participants: 16
    api_key: ""      # set by FASTCHAT_LIVEKIT_API_KEY
    api_secret: ""   # set by FASTCHAT_LIVEKIT_API_SECRET or _FILE
```

In Docker, `docker-compose.override.yml` sets `FASTCHAT_LIVEKIT_*` for the
backend and `LIVEKIT_KEYS` for the SFU; those override the YAML fields. On bare metal the same variables can come from the systemd
environment file. `FASTCHAT_LIVEKIT_API_SECRET_FILE` reads the secret from a
file instead of the plain variable and wins when both are set. The same rule
applies to `FASTCHAT_SMTP_PASSWORD_FILE` and `FASTCHAT_TURN_SECRET_FILE`.

The secret file must be mode `0600` (no access for group or other) and owned by
the account the backend runs as — UID 1000 in the container. The loader opens
the file and rejects group/other permissions and an empty file at startup; a
configured `_FILE` is authoritative and never falls back to the plain variable
or the YAML value. Docker and Compose secrets are usually mounted `0444`, so do
not point `_FILE` at `/run/secrets/...` directly: copy the value into a `0600`
file owned by UID 1000 first, or `chmod` the mounted file. Writing the secret
into YAML is only a bare-metal fallback when no environment file is used.

The API secret is never exposed by the public `/api/config`.

## TLS reverse proxy

Terminate TLS for `livekit.<domain>` and proxy to `127.0.0.1:7880`. The proxy
must support WebSocket upgrade and long-lived connections. With Caddy:

```caddyfile
livekit.<domain> {
    reverse_proxy 127.0.0.1:7880
}
```

With nginx, set `proxy_http_version 1.1`, `Upgrade`/`Connection` headers and a
`proxy_read_timeout` well above the room lifetime. Production must advertise
`wss://livekit.<domain>`. The backend also accepts `ws://` for local
development, but rejects `http://`/`https://` URLs when the `livekit` section
is enabled.

## TURN baseline

v1 does **not** enable LiveKit's embedded TURN by default. Group calls use the
UDP mux ports (`7882-7885`) and the TCP fallback on `7881`, which covers normal
networks, including CGNAT: the client only needs outbound UDP to the SFU.

For networks that block UDP entirely, enable the embedded TURN in the LiveKit
config on a dedicated TURN domain. Its ports must not collide with coturn,
which keeps `3480/5350` and its relay range for 1-1 calls. The exact layout
(TURN domain, UDP/TLS ports, relay range) is documented per host; do not reuse
coturn's ports for LiveKit. coturn stays in place for 1-1 calls either way.

## Development

For a local single node and the E2EE spike, use `docker-compose.dev.yml` from
`deploy/livekit`:

```sh
cd deploy/livekit
LIVEKIT_VERSION=v1.13.11 docker compose -f docker-compose.dev.yml up -d
```

It runs `--dev`: no TLS and the placeholder `devkey`/`secret` pair, which must
never be used outside a developer machine.

## Manual checklist before rollout

The automated suite cannot cover real devices, real NAT or a real mobile
browser. Before enabling the profile for users:

- [ ] Desktop Chrome/Edge: two accounts in different browsers connect to the
      same group call and see the `E2EE` badge; camera and microphone work.
- [ ] Safari on macOS 15.4+ and iOS Safari: the same call connects with
      encoded transforms (Linux WPE is not a substitute).
- [ ] A phone on mobile data joins through the public `wss://` URL; verify the
      TCP fallback and, for a symmetric NAT, the TURN baseline below.
- [ ] 16 participants: the 17th gets `group-call-full`; the CPU stays usable
      with nine video tiles and audio-only avatars.
- [ ] Reload during a call: the card and chat badge survive, the participant
      rejoins with the same identity, and the old connection disappears.
- [ ] Network drop/reconnect: the room reconnects without disabling E2EE; a
      forced rekey shows at most a short freeze.
- [ ] Remove a member from the group during a call: the member leaves the SFU
      and the next key version no longer contains their envelope.
- [ ] Last participant leaves: the call ends after the 60 s grace and the card
      shows the final duration.
