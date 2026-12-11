# Bare-metal deployment

Fast Chat as a single Go binary, a systemd unit and Caddy as the TLS reverse
proxy. Docker is an alternative, not a requirement; both paths use the same
binary and configuration semantics.

## Build

Requirements: **Go 1.26+** and **Node.js 24+** on the build host.

```bash
git clone https://github.com/i-panov/fast_chat.git
cd fast_chat
make build
```

The build produces `backend/bin/fastchat` (static, `CGO_ENABLED=0`) and
`frontend/dist`.

## Install

```bash
sudo useradd --system --home /opt/fastchat --shell /usr/sbin/nologin fastchat

sudo install -d -o root -g root -m 0755 \
  /opt/fastchat /opt/fastchat/bin /opt/fastchat/frontend /opt/fastchat/frontend/dist \
  /etc/fastchat
sudo install -d -o fastchat -g fastchat -m 0700 \
  /var/lib/fastchat /var/lib/fastchat/uploads \
  /var/lib/fastchat/federation /var/lib/fastchat/push

sudo install -m 0755 backend/bin/fastchat /opt/fastchat/bin/fastchat
sudo cp -a frontend/dist/. /opt/fastchat/frontend/dist/

sudo install -m 0640 -o root -g fastchat config/prod.yaml.example /etc/fastchat/prod.yaml
sudo install -m 0600 -o root -g root /dev/null /etc/fastchat/fastchat.env
```

Edit `/etc/fastchat/prod.yaml`:

```yaml
server:
    host: 127.0.0.1
    port: 8085
    public_domain: chat.example.com
    static_dir: /opt/fastchat/frontend/dist
    trusted_proxies:
        - "127.0.0.1"

database:
    path: /var/lib/fastchat/fastchat.db

uploads:
    dir: /var/lib/fastchat/uploads

cors:
    origin: https://chat.example.com

# email.smtp.*: host, port, username, from; the password comes from the env file
federation:
    scheme: https
    key_path: /var/lib/fastchat/federation

push:
    key_path: /var/lib/fastchat/push
    vapid_subject: "mailto:admin@example.com"
```

`server.public_domain` is part of every user ID (`nick:domain`) and of the
federation identity; changing it later requires a migration.

Put secrets in `/etc/fastchat/fastchat.env` (loaded by systemd):

```bash
sudo tee /etc/fastchat/fastchat.env >/dev/null <<'EOF'
FASTCHAT_SMTP_PASSWORD=replace-me
# Optional, when TURN is configured in ice.turn:
# FASTCHAT_TURN_SECRET=replace-me
EOF
```

## systemd

```bash
sudo install -m 0644 deploy/baremetal/fastchat.service /etc/systemd/system/fastchat.service
sudo systemctl daemon-reload
sudo systemctl enable --now fastchat
sudo systemctl status fastchat
```

Logs go to the journal:

```bash
journalctl -u fastchat -f
```

## Caddy

Merge the block from `deploy/baremetal/Caddyfile` into your Caddyfile (or use
it as the whole file on a dedicated host):

```caddyfile
chat.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:8085
}
```

```bash
sudo systemctl reload caddy
```

Caddy obtains TLS certificates automatically. Keep the upstream port in sync
with `server.port`; `server.trusted_proxies` must contain the proxy address so
rate limits see real client IPs.

## Health check

```bash
curl -fsS http://127.0.0.1:8085/healthz
curl -fsS http://127.0.0.1:8085/readyz
curl -fsS https://chat.example.com/api/config
```

## Calls and TURN

Calls work without TURN only when the peers can connect directly. Behind a
symmetric NAT, run coturn and configure `ice.turn` with the same shared secret
as `FASTCHAT_TURN_SECRET`:

- Docker coturn: [`deploy/coturn`](../coturn/README.md)
- Native coturn: use the same `turnserver.conf` settings, `use-auth-secret`
  and `static-auth-secret`.

Do not put the TURN secret into `/api/config`; Fast Chat issues short-lived
credentials through `/api/ice`.

## Backups

State is everything under `/var/lib/fastchat`:

- `fastchat.db` — SQLite (WAL);
- `uploads/` — attachments;
- `federation/` — server signing keys;
- `push/` — VAPID keys.

Back up the database with the SQLite backup API, not with `cp` on a live WAL
file:

```bash
sudo install -d -o fastchat -g fastchat /var/lib/fastchat/backups
sudo -u fastchat sqlite3 /var/lib/fastchat/fastchat.db \
  ".backup '/var/lib/fastchat/backups/fastchat-$(date +%F_%H%M%S).db'"
```

Include `/var/lib/fastchat` in restic (or your backup tool). The federation and
VAPID keys must be preserved: a restored database without them cannot verify
peers or deliver pushes.

## Upgrade

```bash
git pull
make build

sudo -u fastchat sqlite3 /var/lib/fastchat/fastchat.db \
  ".backup '/var/lib/fastchat/backups/pre-upgrade-$(date +%F_%H%M%S).db'"

sudo systemctl stop fastchat
sudo install -m 0755 backend/bin/fastchat /opt/fastchat/bin/fastchat
sudo cp -a frontend/dist/. /opt/fastchat/frontend/dist/
sudo systemctl start fastchat
journalctl -u fastchat -n 50 --no-pager
```

Migrations run at startup. If the new version fails, restore the previous
binary and the pre-upgrade database backup.

## Switching to Docker

The data layout is the same, only the paths change:

1. Stop `fastchat.service`.
2. Copy `/var/lib/fastchat/fastchat.db` to `./data/fastchat.db`; copy
   `uploads/`, `federation/` and `push/` into `./data` as well.
3. `chown -R 1000:1000 data`.
4. Follow the Docker section in the main [README](../../README.md).
5. Keep the free service and the old data for a rollback window.

Do not run the systemd unit and the container against different copies of the
database and expect them to stay in sync; pick one writer at a time.
