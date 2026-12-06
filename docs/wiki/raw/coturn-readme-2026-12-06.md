# coturn in Docker

This compose is intentionally independent of the Matrix coturn. It uses
`3480/5350` so both can run on one host with host networking.

## Setup

1. Create the local override:

   ```sh
   cp docker-compose.override.example.yml docker-compose.override.yml
   chmod 600 docker-compose.override.yml
   ```

2. Fill in the `TURN_*` values there:

   - `TURN_SECRET` — shared TURN REST secret, also used by Fast Chat.
     Generate it with `openssl rand -hex 32` (alphanumeric only; the
     entrypoint rejects other characters).
   - `TURN_EXTERNAL_IP` — the public address clients see. Pass the public
     address **without** a `/<private>` suffix: coturn whitelists that
     private part, which would bypass `denied-peer-ip` for the relay host.
     coturn maps the public address to `TURN_RELAY_IP` automatically.
   - `TURN_RELAY_IP=<private>` — a host interface address; on a NAT host this
     is the private LAN address. Use a DHCP reservation or a static address:
     a changed lease silently breaks relay and the router forward. The values
     in `docker-compose.override.example.yml` are examples, not defaults.

   `TURN_LISTEN_IP` is optional and defaults to `TURN_RELAY_IP`. Set it to a
   comma-separated list to choose the listening addresses explicitly (for
   example to add a second LAN address). Loopback always stays enabled for
   local checks.

   Abuse limits are defaults in `entrypoint.sh`: `user-quota=8`,
   `total-quota=40`, `max-bps=1000000` bytes/s and `stale-nonce=600`. Override
   them in the same override file; zero means unlimited, an empty
   `TURN_STALE_NONCE` disables the nonce lifetime.

3. Start it:

   ```sh
   mkdir -p certs
   docker compose up -d
   docker compose ps
   ```

`entrypoint.sh` copies the shared `turnserver.conf` to a container-private
file, appends `TURN_SECRET` and the limits there, so the secret does not appear
in `ps` or `/proc/<pid>/cmdline` and the tracked config stays generic. It also listens only on loopback and the configured
address(es), and it strips the private part of `TURN_EXTERNAL_IP` so the
relay cannot reach the host's LAN despite `denied-peer-ip`. The healthcheck
probes STUN on `TURN_RELAY_IP`.

Restart after editing `turnserver.conf` or adding certificates — mounted
file content is not part of the container hash:

```sh
docker compose up -d --force-recreate
```

## Ports

Open in the firewall/NAT:

- `3480/tcp` and `3480/udp` — STUN/TURN;
- `49300-49340/udp` — relay range (one port per allocation). Shrink the
  range for small deployments, but keep `min-port`/`max-port` in sync;
- `5350/tcp` and `5350/udp` — TURN over TLS, only after mounting a
  certificate. The port is pinned in `turnserver.conf` so enabling TLS can
  never collide with Matrix on 5349.

The relay uses one UDP port per active allocation, so the range must be
reachable from the internet for calls between different networks.

## TLS (`turns:`)

1. Put a certificate for the TURN hostname into `certs/`; the container
   runs as `nobody:nogroup`, so the key must be readable by that user.
2. Uncomment `cert`/`pkey` in `turnserver.conf`.
3. Recreate the container and check that TLS listens on 5350 only:

   ```sh
   docker compose up -d --force-recreate
   ss -lntu | grep -E ':(3480|5350)\b'
   ```

Plain `turn:` on 3480 is enough for most NAT cases; `turns:` only helps in
networks that block UDP.

## Fast Chat

Configure the same secret and the public URLs:

```yaml
ice:
    stun:
        - "stun:fastchat-turn.example.com:3480"
    turn:
        - urls:
              - "turn:fastchat-turn.example.com:3480?transport=udp"
              - "turn:fastchat-turn.example.com:3480?transport=tcp"
          secret: "<same TURN_SECRET>"
```

`GET /api/ice` issues short-lived credentials; do not put the secret into the
public `/api/config`.
