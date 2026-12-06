# Развёртывание Fast Chat на домашнем сервере

Инструкция для Docker-деплоя на одном хосте (Raspberry Pi, мини-ПК, домашний
сервер). Получается такой набор:

- **Fast Chat** — Go-бинарник и фронтенд в контейнере, SQLite в `./data`;
- **Caddy** — TLS и reverse proxy на 443;
- **coturn** — TURN для 1-1 WebRTC-звонков;
- **LiveKit** — SFU для групповых E2EE-звонков.

1-1 звонки идут напрямую, когда это возможно: сервер участвует только в
сигналинге. Если прямой путь невозможен, включается coturn и медиа релеится
через сервер. Групповые звонки всегда идут через LiveKit. Федеративные 1-1
работают. Федеративный групповой звонок хостит сервер-владелец чата: ему нужен
включённый LiveKit с публичным WSS-адресом и открытыми WebRTC-портами
(`7881/TCP`, `7882-7885/UDP`). Серверам участников LiveKit не обязателен, но
обе стороны должны говорить federation protocol v3.

## 1. Что нужно

- Linux-хост с Docker 24+ и Docker Compose v2.
- Публичный IPv4 **или** проброс портов на роутере. Если провайдер держит
  сервер за CGNAT, входящие соединения невозможны: нужен публичный IP или VPS.
- Домен и DNS-записи:
  - `chat.example.com` — веб-интерфейс и API;
  - `livekit.example.com` — сигналинг LiveKit (нужен только серверу,
    который владеет федеративными группами; участник может обойтись без него);
  - `turn.example.com` — TURN (можно использовать тот же IP, отдельное имя
    удобнее для диагностики).
- Открытые порты — см. таблицу ниже. Один диапазон на роутере, не 10 000 правил.
- 2 ГБ RAM (1 ГБ хватит для теста) и стабильный upload. Для 16 участников с
  видео upload важнее CPU.

Если домены идут через Cloudflare, для `livekit` и `turn` выключите оранжевое
проксирование: WebRTC и UDP через него не пройдут. Для `chat` проксирование
допустимо, но проще начать с DNS-only.

## 2. Порты

| Порт | Протокол | Наружу | Зачем |
|---|---|---|---|
| 443 | TCP | да | Caddy: сайт, API, SSE, `wss://livekit...` |
| 80 | TCP | опционально | ACME/редирект Caddy |
| 22 | TCP | опционально | SSH; лучше ключи, fail2ban или VPN |
| 7881 | TCP | да | LiveKit ICE/TCP fallback |
| 7882–7885 | UDP | да | LiveKit media (UDP mux) |
| 3480 | UDP + TCP | да | coturn STUN/TURN |
| 49300–49340 | UDP | да | coturn relay |
| 5350 | TCP | только с сертификатом | coturn TURN/TLS (`turns:`) |
| 7880 | TCP | **нет** | LiveKit signaling, только loopback за Caddy |
| 8080 | TCP | **нет** | Fast Chat backend, только loopback за Caddy |

`7882–7885` — это `rtc.udp_port` из `deploy/livekit/config.yaml`: все комнаты
мультиплексируются в несколько UDP-сокетов (в конфиге четыре, ориентир — число
ядер). Диапазон
`50000–60000` больше не нужен, и Docker не поднимает 10 000 `docker-proxy`.
Если хочешь минимум — оставь один `7882`, но тогда поменяй и конфиг, и
`docker-compose.yml`, и правило на роутере.

Правила на роутере:

- пробрасывай **те же номера** портов, что в конфигах;
- `49300–49340/UDP`, `7882–7885/UDP` и `3480` можно оформить одним правилом
  диапазона на каждый диапазон;
- не открывай `7880` и `8080` наружу;
- если роутер не умеет диапазоны, сузь `min-port`/`max-port` в
  `deploy/coturn/turnserver.conf` и перечисли порты вручную.

Смена опубликованного порта в `docker-compose.override.yml` через
`ports: !override` требует Docker Compose **2.24.4+**. В остальном достаточно
Compose v2.

Docker публикует порты через свой NAT и обходит `ufw`. Если используешь ufw,
разрешай published-порты через `DOCKER-USER` или `ufw-docker`; у coturn
`network_mode: host`, поэтому его порты подчиняются обычному firewall хоста.

## 3. Подготовка репозитория

```sh
git clone https://github.com/i-panov/fast_chat.git
cd fast_chat

cp docker-compose.override.example.yml docker-compose.override.yml
cp config/docker.prod.yaml.example config/docker.prod.yaml
chmod 600 docker-compose.override.yml config/docker.prod.yaml
# Контейнер работает под UID 1000 и должен читать смонтированный конфиг.
sudo chown 1000:1000 config/docker.prod.yaml
mkdir -p data
sudo chown 1000:1000 data
```

Сгенерируй секреты:

```sh
openssl rand -hex 32   # LIVEKIT_API_SECRET
openssl rand -hex 32   # TURN_SECRET
```

Заполни `config/docker.prod.yaml`:

- `email.smtp.password` — пароль SMTP;
- `ice.turn[].secret` — TURN-секрет;
- `livekit.url`, `livekit.api_key` — публичный URL и имя ключа.

Заполни `docker-compose.override.yml`:

- `FASTCHAT_LIVEKIT_API_SECRET` и `LIVEKIT_KEYS` — один и тот же секрет;
- порт публикации, память и `TZ`, если отличаются от дефолтов.

`livekit.url` и имя ключа живут в `config/docker.prod.yaml`; override задаёт
только секрет. Так у URL и ключа один источник истины и нет противоречия
между YAML и env.

`LIVEKIT_API_SECRET` не должен содержать пробелы, `#` и `: ` — LiveKit парсит
`LIVEKIT_KEYS` как YAML. `TURN_SECRET` должен быть только из букв и цифр.

Локальные `docker-compose.override.yml` и `config/docker.prod.yaml` уже с
правами `600`; в git они не попадают.

## 4. Конфиг Fast Chat

В `config/docker.prod.yaml` замени:

```yaml
server:
    public_domain: chat.example.com
    trusted_proxies:
        - "172.16.0.0/12"   # Docker bridge; сузь под свою сеть

cors:
    origin: https://chat.example.com

ice:
    stun:
        - "stun:stun.l.google.com:19302"
    turn:
        - urls:
              - "turn:turn.example.com:3480?transport=udp"
              - "turn:turn.example.com:3480?transport=tcp"
          secret: ""       # заполни тем же секретом, что TURN_SECRET в override

livekit:
    enabled: true
    url: "wss://livekit.example.com"
    api_key: ""            # FASTCHAT_LIVEKIT_API_KEY из override
    api_secret: ""         # FASTCHAT_LIVEKIT_API_SECRET из override
    max_participants: 16

email:
    allowed_emails:
        - "admin@example.com"
    smtp:
        host: smtp.example.com
        port: 587
        username: <SMTP_USERNAME>
        from: "Fast Chat <noreply@example.com>"
```

`server.public_domain` входит в идентификатор каждого пользователя
(`nick:domain`) и в федеративную идентичность. Менять его позже — миграция.

`trusted_proxies` должен покрывать адрес, с которого Caddy подключается к
контейнеру. Для Caddy на хосте и стандартного bridge это `172.16.0.0/12`. Если
Caddy в отдельной Docker-сети, укажи её подсеть.

`ice.turn` можно не заполнять, если TURN не нужен, но тогда 1-1 звонки будут
ломаться за симметричным NAT/CGNAT.

## 5. coturn

```sh
cd deploy/coturn
cp docker-compose.override.example.yml docker-compose.override.yml
chmod 600 docker-compose.override.yml
```

Заполни `docker-compose.override.yml`:

```yaml
services:
  coturn:
    environment:
      TURN_SECRET: "<тот же hex-секрет, что ice.turn[].secret>"
      TURN_EXTERNAL_IP: "<публичный IPv4>"
      TURN_RELAY_IP: "<LAN-адрес хоста>"
      # TURN_LISTEN_IP: "<адрес; по умолчанию TURN_RELAY_IP>"
      # TURN_USER_QUOTA: "8"
      # TURN_TOTAL_QUOTA: "40"
      # TURN_MAX_BPS: "1000000"
      # TURN_STALE_NONCE: "600"
```

- `TURN_EXTERNAL_IP` — только публичный адрес, без `/private`.
- `TURN_RELAY_IP` — адрес интерфейса хоста; за NAT это LAN-адрес. Нужен
  статический адрес или DHCP reservation.
- `TURN_LISTEN_IP` нужен, если у хоста несколько интерфейсов.

Квоты (`user-quota=8`, `total-quota=40`, `max-bps=1000000`, `stale-nonce=600`)
заданы в `entrypoint.sh` как дефолты. Переопределяй их в override-файле, не
редактируя общий `turnserver.conf`.

Запуск:

```sh
mkdir -p certs
docker compose up -d
docker compose ps
docker compose logs -f
```

`turnserver.conf` уже задаёт `3480`, relay `49300–49340` и `denied-peer-ip` для
приватных сетей. TLS на `5350` включается только после монтирования
сертификата в `certs/` и раскомментирования `cert`/`pkey`; до этого порт можно
не открывать.

## 6. LiveKit

Конфиг уже готов: `deploy/livekit/config.yaml` задаёт `7881/TCP`,
`7882–7885/UDP`, таймауты и `max_participants: 16`. Проверь только
`rtc.use_external_ip`:

- `true` — хост за NAT, LiveKit должен узнать публичный адрес через STUN;
- `false` — у хоста прямой публичный адрес, либо LAN-only.

Запуск:

```sh
cd ../..
docker compose --profile livekit up -d
docker compose ps
docker compose logs -f livekit
```

Если сервер участника федеративной группы не имеет своего LiveKit, добавь в
`livekit` его конфига `connect_src` с WSS-адресом SFU владельца:
`connect_src: ["wss://livekit.owner.example.com"]`. Без этого CSP браузера
заблокирует подключение к чужому SFU.

Без `LIVEKIT_KEYS` в `docker-compose.override.yml` контейнер упадёт с
`ErrKeysNotSet` — это ожидаемо. Имя ключа в `LIVEKIT_KEYS` должно совпадать с
`webhook.api_key` в `deploy/livekit/config.yaml` (по умолчанию `fastchat`).

## 7. Caddy

Caddy ставится на хост и слушает 443. Пример `/etc/caddy/Caddyfile`:

```caddyfile
chat.example.com {
	encode zstd gzip
	header {
		Permissions-Policy "camera=(self), microphone=(self), geolocation=(self)"
	}
	reverse_proxy 127.0.0.1:8080 {
		flush_interval -1
	}
}

livekit.example.com {
	header {
		Strict-Transport-Security "max-age=15552000"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
		Permissions-Policy "camera=(self), microphone=(self), geolocation=(self)"
	}
	reverse_proxy 127.0.0.1:7880
}
```

`flush_interval -1` помогает SSE (`/api/events`) не буферизоваться. Caddy сам
проксирует WebSocket для LiveKit; отдельный `Upgrade` прописывать не нужно.
`7880` и `8080` остаются на loopback.

Если Caddy в контейнере, он должен ходить на host-порты `8080`/`7880`; проще
держать Caddy на хосте или в `network_mode: host`.

## 8. Запуск

```sh
docker compose up -d --build
docker compose --profile livekit up -d
(cd deploy/coturn && docker compose up -d)
```

Порядок не критичен: backend переживёт недоступный LiveKit, а группа просто не
создастся, пока SFU не поднялся.

## 9. Проверка

```sh
docker compose ps
curl -fsS https://chat.example.com/healthz
curl -fsS https://chat.example.com/readyz
curl -fsS https://chat.example.com/api/config
curl -s -o /dev/null -w '%{http_code}\n' https://livekit.example.com
```

Ожидаемо: `200` от health/ready, `200` от LiveKit. Если LiveKit отвечает
`406`, проверь TLS/прокси и что контейнер действительно поднялся.

Порты на хосте:

```sh
ss -lntu | grep -E ':(3480|49300|7881|7882|7883|7884|7885)\b'
```

LiveKit на старте предупреждает, если UDP-буферы малы. Для домашнего сервера
это не критично, но под нагрузкой лучше поднять лимиты:

```sh
sudo tee /etc/sysctl.d/99-fastchat.conf >/dev/null <<'EOF'
net.core.rmem_max = 5000000
net.core.wmem_max = 5000000
EOF
sudo sysctl --system
```

Дальше — руками:

1. Зарегистрируй два аккаунта из `allowed_emails`.
2. 1-1 звонок между двумя разными сетями (например, Wi-Fi и мобильный
   интернет). В `chrome://webrtc-internals` посмотри selected candidate pair:
   `relay` значит, что трафик идёт через coturn; `host`/`srflx` — напрямую.
3. Групповой звонок на 2–3 аккаунта: видео, звук, badge `E2EE`, выход и
   повторный вход, завершение карточки.
4. Проверь, что `7880` и `8080` не отвечают снаружи.
5. Проверь федерацию: второй сервер, 1-1 звонок между пользователями разных
   серверов.

## 10. Обновление и бэкап

```sh
git pull
docker compose pull
docker compose up -d
docker compose --profile livekit up -d
(cd deploy/coturn && docker compose up -d)
```

Перед обновлением:

```sh
sqlite3 data/fastchat.db ".backup 'data/fastchat-backup.db'"
tar czf fastchat-backup.tgz \
    data config/docker.prod.yaml \
    docker-compose.override.yml \
    deploy/coturn/docker-compose.override.yml deploy/coturn/certs \
    deploy/livekit/config.yaml
```

Не копируй живой SQLite-файл с WAL: используй `.backup` или останови контейнер.
Секреты и `data/` в git не добавляй.

### Если прежний деплой использовал `.env`

Compose больше не читает секреты из `.env`; после `git pull` старые значения
не попадут в контейнеры. Перенеси их один раз:

1. Создай override-файлы по примерам:
   ```sh
   cp docker-compose.override.example.yml docker-compose.override.yml
   cp deploy/coturn/docker-compose.override.example.yml \
      deploy/coturn/docker-compose.override.yml
   chmod 600 docker-compose.override.yml deploy/coturn/docker-compose.override.yml
   ```
2. Перенеси `FASTCHAT_SMTP_PASSWORD` в `email.smtp.password` и
   `FASTCHAT_TURN_SECRET` в `ice.turn[].secret` в `config/docker.prod.yaml`.
3. Перенеси `LIVEKIT_URL` и `LIVEKIT_API_KEY` в `livekit.url`/`livekit.api_key`,
   а `LIVEKIT_API_SECRET` — в `FASTCHAT_LIVEKIT_API_SECRET` и `LIVEKIT_KEYS`.
   Если `TZ` отличался от `Europe/Moscow`, задай его в `environment` override.
4. Перенеси `TURN_SECRET`, `TURN_EXTERNAL_IP`, `TURN_RELAY_IP` и
   `TURN_LISTEN_IP` из `deploy/coturn/.env` в coturn override.
5. Пересоздай стеки:
   ```sh
   docker compose up -d --force-recreate fastchat
   docker compose --profile livekit up -d --force-recreate
   (cd deploy/coturn && docker compose up -d --force-recreate)
   ```
6. Убедись, что SMTP-код приходит, `/api/ice` выдаёт TURN-credentials, а
   групповой звонок подключается; после этого старый `.env` можно удалить.

coturn без `TURN_SECRET` падает сразу с понятной ошибкой, а SMTP/TURN без
миграции ломаются тихо — поэтому шаг 2 нельзя пропускать.

## 11. Если что-то не работает

**Caddy отдаёт 502.**
Проверь `docker compose ps` и `docker compose logs fastchat`. Backend слушает
`127.0.0.1:8080`; Caddy должен ходить туда же.

**Групповой звонок не подключается.**
Проверь `LIVEKIT_URL` (обязательно `wss://`), сертификат `livekit.example.com`
и проксирование WebSocket на `127.0.0.1:7880`. В логах LiveKit не должно быть
`ErrKeysNotSet`.

**Групповой звонок подключается, но нет видео/звука.**
Не проброшены `7882–7885/UDP`, неверный `use_external_ip`, hairpin NAT или
фаервол. Проверь `ss -lunp` и логи LiveKit. Клиенты в той же LAN могут не
ходить на публичный IP через NAT — используй split-DNS на внутренний адрес.

**1-1 звонок не соединяется.**
Сначала проверь coturn: секрет в `deploy/coturn/docker-compose.override.yml`
должен совпадать с `ice.turn[].secret`; открыты `3480/UDP`, `3480/TCP` и
`49300–49340/UDP`;
`TURN_EXTERNAL_IP` — публичный, `TURN_RELAY_IP` — адрес хоста. Посмотри
`docker compose logs coturn` и ответ `/api/ice`.

**1-1 соединяется, но звук в одну сторону.**
Обычно это relay/NAT: проверь, что relay-диапазон проброшен на тот же хост и
что провайдер не режет UDP. Для сетей «только 443» нужен `turns:` на 5350 или
LiveKit TURN на 443 — это отдельное включение.

**Docker на Pi тормозит и ест память.**
Проверь, что в `docker-compose.yml` нет старого `50000-60000`, а в
`deploy/livekit/config.yaml` — `udp_port: 7882-7885`. Старый диапазон создаёт
тысячи `docker-proxy`.

**Клиенты видят неправильный IP/rate limit.**
Поправь `server.trusted_proxies` под сеть Caddy.

**Сервер за CGNAT.**
Проброс портов не поможет: нужен публичный IPv4 или VPS с туннелем. Это
ограничение провайдера, а не приложения.

## 12. Чек-лист

- [ ] `chat`, `livekit`, `turn` указывают на публичный IP.
- [ ] `443/TCP`, `7881/TCP`, `7882–7885/UDP`, `3480/UDP+TCP`,
      `49300–49340/UDP` проброшены.
- [ ] `7880` и `8080` не доступны снаружи.
- [ ] `docker-compose.override.yml` и
      `deploy/coturn/docker-compose.override.yml` с правами `600`.
- [ ] `data/` принадлежит UID 1000.
- [ ] `livekit.enabled: true`, `FASTCHAT_LIVEKIT_URL=wss://...`.
- [ ] `ice.turn` указывает на `turn.example.com:3480`, секрет совпадает.
- [ ] Caddy выдал сертификаты, SSE и WebSocket работают.
- [ ] 1-1 звонок проверен в двух разных сетях.
- [ ] Групповой звонок проверен на 2–3 аккаунтах, badge `E2EE` виден.
- [ ] Бэкап `data/`, `config/docker.prod.yaml` и override-файлов снят.
