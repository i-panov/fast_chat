# Fast Chat

**Self-hosted мессенджер с end-to-end шифрованием, федерацией, ботами, PWA, Android-приложением и WebRTC-звонками.**
Go + React + SQLite.

[![CI](https://github.com/i-panov/fast_chat/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/i-panov/fast_chat/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Docker](https://github.com/i-panov/fast_chat/actions/workflows/docker.yml/badge.svg?branch=master)](https://github.com/i-panov/fast_chat/actions/workflows/docker.yml)
[![CodeQL](https://github.com/i-panov/fast_chat/actions/workflows/codeql.yml/badge.svg?branch=master)](https://github.com/i-panov/fast_chat/actions/workflows/codeql.yml)

**Русский** · [English](README.md)

![Чат Fast Chat на десктопе](docs/assets/screenshots/desktop/01-chat.png)

## Почему Fast Chat?

- **Свой сервер, свои данные.** Один Go-бинарник и SQLite. Без внешней базы, очередей сообщений и SaaS посередине.
- **End-to-end шифрование по умолчанию.** Сообщения и вложения шифруются в браузере; сервер хранит шифротекст и не может их прочитать.
- **Федерация как email.** Пользователи — `nick:domain`. Ваш сервер общается с другими через подписанные запросы, поэтому люди с разных инстансов могут переписываться без аккаунта на вашем.
- **Боты — полноценные участники.** Bot API с long polling, SDK на TypeScript и Python, готовые плагины для Hermes и DSH.
- **Работает офлайн.** PWA с IndexedDB и outbox, нативное Android-приложение с offline-first SQLite-хранилищем, фоновой синхронизацией и Web Push/Unified Push.
- **Звонки в комплекте.** WebRTC аудио/видео и E2EE-групповые звонки на self-hosted LiveKit SFU с настраиваемыми STUN/TURN, федеративной сигнализацией и федеративными групповыми звонками.
- **Знакомый UI там, где это важно.** Обсуждения в стиле Slack, GFM Markdown с копированием код-блоков, пересылка, реакции и статусы прочтения.

## Возможности

- **E2EE v3** — один мастер-ключ аккаунта (X25519 + Ed25519), шифрование сообщений и файлов, раздача ключей на несколько устройств, зашифрованный бэкап v4 с паролем + WebAuthn PRF и локальная блокировка.
- **Федерация** — подписанные RSA-SHA256 запросы server-to-server с nonce/timestamp, durable outbox, догоняющая синхронизация, федеративные группы, федеративные бот-чаты и потоковая передача файлов. Протокол v2 публикуется в `/.well-known/fast-chat`.
- **Сообщения** — личные и групповые чаты, треды, реакции, статусы прочтения, закрепления, редактирование, удаление, поиск по сообщениям, вложения (фото, видео, аудио, голосовые, документы), геолокация, блокировки.
- **Боты** — root-бот с меню, бот-чаты 1-1, inline-клавиатуры, ответы на callback, файлы и геолокация; боты в server-режиме (plaintext) и E2EE-боты.
- **Клиенты** — React 19 + Mantine PWA (TanStack Router, Tailwind, русский/английский интерфейс, тёмная тема, адаптивная вёрстка) и нативное Android React Native-приложение (`mobile/`) с offline-first SQLite, Unified Push/ntfy, локальной блокировкой/бэкапом и E2EE-групповыми звонками.
- **Эксплуатация** — health/readiness-пробы, структурированные логи, rate limits, защита от SSRF, админка с audit log, баны с отзывом сессий, push-подписок и device keys.
- **Контроль качества** — `go test -race`, Vitest-наборы shared/frontend/mobile, Playwright e2e (включая два настоящих браузера в звонках и федеративный стенд), CI в трёх часовых поясах.

## Как это соотносится

Fast Chat — не drop-in замена Telegram или Slack. Он меняет их нативные
экосистемы и managed-масштаб на self-hosting, E2EE по умолчанию и федерацию.
Коротко:

| | Fast Chat | Telegram | Slack | Matrix/Element | Discord |
| --- | --- | --- | --- | --- | --- |
| Хостинг | Self-hosted; один Go-бинарник + SQLite | Облако | SaaS | Self-hosted homeserver или matrix.org | SaaS |
| E2EE | По умолчанию для сообщений и файлов | Только Secret Chats | Нет | По комнатам; зависит от клиента | Нет для текста |
| Федерация | Нативная | Нет | Slack Connect (между организациями, не открытая) | Нативная | Нет |
| Боты | Bot API + SDK на TypeScript/Python | Большая бот-платформа | Apps и marketplace | Appservices и widgets | Большая бот-платформа |
| Звонки | 1-1 WebRTC + E2EE-групповые (LiveKit); screen sharing в планах | 1-1 + групповые видеочаты | Huddles + screen sharing | 1-1/группы через Element Call | Голосовые каналы + screen sharing |
| Нативные приложения | PWA + Android (React Native); iOS в планах | Все основные платформы | Все основные платформы | Element на всех основных платформах | Все основные платформы |
| Каналы | E2EE-каналы, включая федеративные `@handle@domain` | Каналы | Каналы | Комнаты и spaces | Серверы и каналы |
| Модель масштабирования | Федерация инстансов; SQLite на инстанс | Центральное облако | SaaS | Федерация homeserver'ов | Центральное облако |

**В планах, но ещё не выпущено:** screen sharing/запись, нативные iOS/desktop-
приложения, @упоминания, личные отображаемые имена, inline-клавиатуры и
геолокация в федеративных бот-чатах, рефакторинг SQLite/store.
[Подробное сравнение](docs/COMPARISON.ru.md) — с деталями, честными пробелами и
оговорками про SQLite и масштабирование.

## Для кого

- **Личное использование.** Приватный сервер для семьи и друзей: без номера
  телефона, allowlist по email, E2EE по умолчанию и PWA, которая работает на
  любом устройстве.
- **Небольшие команды и сообщества.** Группы, обсуждения, закрепления, реакции,
  файлы, звонки и боты закрывают повседневную совместную работу без
  SaaS-аккаунта.
- **Корпоративные self-hosted инсталляции.** Данные остаются в вашей
  инфраструктуре; админка, audit log, баны и allowlist покрывают повседневную
  эксплуатацию. Для SSO/SCIM, retention/eDiscovery и формальных сертификатов —
  см. пробелы в сравнении.

| Десктоп | Мобильный |
| --- | --- |
| ![Групповой чат](docs/assets/screenshots/desktop/02-group.png) | ![Мобильный чат](docs/assets/screenshots/mobile/01-chat.png) |

## Быстрый старт

Требования: **Go 1.26+** и **Node.js 24+**.

```bash
git clone https://github.com/i-panov/fast_chat.git
cd fast_chat

# Терминал 1: бэкенд на :8080
make backend:run

# Терминал 2: фронтенд на :5173
make frontend:run
```

Откройте <http://localhost:5173>, введите email и войдите. В dev-конфиге включён debug-режим почты, поэтому код подтверждения показывается в интерфейсе, а не отправляется на почту.

## Развёртывание

Оба пути запускают один и тот же бинарник и используют одну модель конфигурации.
Пошаговая инструкция для домашнего сервера (Docker, Caddy, coturn, LiveKit,
порты и проверка) — [`docs/DEPLOY.ru.md`](docs/DEPLOY.ru.md).

| | Docker | Bare metal |
| --- | --- | --- |
| Runtime | образ + Compose | Go-бинарник + systemd |
| Конфиг | `config/docker.prod.yaml` | `config/prod.yaml` |
| Состояние | volume `/data` | `/var/lib/fastchat` |
| Инструменты на хосте | только Docker | Go + Node для `make build` |
| Обновление | `docker compose pull` | пересборка бинарника |
| TLS | Caddy на хосте (или в контейнере) | Caddy на хосте |
| TURN (опционально) | `deploy/coturn` | `deploy/coturn` или нативный coturn |

### Docker

```bash
cp config/docker.prod.yaml.example config/docker.prod.yaml  # server.public_domain, SMTP, allowed_emails
cp docker-compose.override.example.yml docker-compose.override.yml
chmod 600 docker-compose.override.yml config/docker.prod.yaml
mkdir -p data
sudo chown 1000:1000 config/docker.prod.yaml data
docker compose up -d --build
```

Контейнер слушает `127.0.0.1:8080`, хранит состояние в `./data` и читает конфиг из `./config/docker.prod.yaml`; Docker-пример уже указывает базу, uploads и ключи в `/data`. Он работает под UID 1000, поэтому `./data` должен быть доступен этому пользователю на запись, а `./config/docker.prod.yaml` — на чтение (`chown 1000:1000 config/docker.prod.yaml data` при необходимости). Перед ним нужен TLS-реверс-прокси; конфиг по умолчанию — `config/docker.yaml`, это только стартовая точка. Если переиспользуете существующий `prod.yaml`, обновите `server.trusted_proxies` под Docker-сеть; встроенный `config/docker.yaml` доверяет стандартному bridge (`172.16.0.0/12`). Бэкапьте `./data` через `sqlite3 .backup` (или останавливая контейнер), а не копированием живого WAL. Готовые multi-arch образы публикуются в `ghcr.io/i-panov/fast_chat`.

Для звонков за симметричным NAT поднимите опциональный coturn из [`deploy/coturn`](deploy/coturn/README.md) и положите тот же секрет в `ice.turn[].secret`.

### Bare metal

Полная инструкция (на английском): [`deploy/baremetal/README.md`](deploy/baremetal/README.md).

```bash
make build
cp config/prod.yaml.example config/prod.yaml
# отредактируйте server.public_domain, SMTP и остальные настройки
./backend/bin/fastchat --config=config/prod.yaml
```

`server.public_domain` входит в идентификатор каждого пользователя (`nick:domain`) и в федеративную идентичность: его смена позже требует миграции. Ставьте бинарник за TLS-реверс-прокси; `deploy/baremetal/Caddyfile` и `deploy/baremetal/fastchat.service` — рабочие примеры. Фронтенд раздаёт сам бинарник из `frontend/dist`.

Оба пути поддерживаются; Docker-образы собираются в CI и публикуются в `ghcr.io/i-panov/fast_chat` на каждый push в master и тег.

## Архитектура

Бэкенд — один Go-процесс со строгими слоями:

| Пакет | Ответственность |
| --- | --- |
| `transport` | Huma v2 HTTP API, auth- и federation-middleware |
| `service` | Бизнес-логика: auth, чаты, сообщения, файлы, боты, федерация, sync, звонки |
| `store` | GORM + SQLite, presence-счётчики, durable outbox федерации |
| `federation` | RSA-подписи, discovery пиров, ретраи и catch-up |
| `sse` | Real-time hub с heartbeat и авторизацией соединений |
| `push` | Web Push (RFC 8030) с VAPID + Unified Push/ntfy для Android |
| `email`, `config`, `model` | SMTP-доставка, YAML/env-конфигурация, модели данных |

Веб-фронтенд — React PWA, опирающаяся на платформенно-нейтральное ядро `@fastchat/shared` (`packages/shared`, npm workspaces); нативный Android-клиент живёт в `mobile/` и использует то же ядро. E2EE-протокол и жизненный цикл ключей лежат в `packages/shared/src/e2ee` (веб-адаптеры и реэкспорты — в `frontend/src/e2ee`), адаптеры браузерной базы/outbox — в `frontend/src/db` и `frontend/src/platform`, мобильные адаптеры — в `mobile/src/platform`, звонки — в `frontend/src/calls` и `mobile/src/calls`. Real-time идёт через SSE, медиа — через WebRTC/LiveKit.

Подробное описание архитектуры, федерации и эксплуатации: [ARCHITECTURE.ru.md](ARCHITECTURE.ru.md).

## Безопасность

- Сообщения и вложения E2EE шифруются в клиенте. Сервер хранит конверты, публичные ключи и зашифрованный бэкап; он не может расшифровать содержимое сообщений.
- Федеративные запросы подписаны ключом сервера и защищены от повторов (timestamp + nonce). Федеративные адреса из приватных сетей блокируются, если их не разрешить явно для локальной разработки.
- Боты в server-режиме по определению plaintext: файлы и геолокация, отправленные таким ботом, видны серверу.
- Как сообщить об уязвимости — в [SECURITY.md](SECURITY.md).

## Боты и SDK

Bot API — небольшой HTTP API с long polling: `getMe`, `getUpdates`, `sendMessage`, `sendFile`, `uploadFile`, геолокация, inline-клавиатуры и E2EE-боты.

- TypeScript SDK: [`sdk/typescript`](sdk/typescript/README.md)
- Python SDK: [`sdk/python`](sdk/python/README.md)
- Плагин Hermes Agent: [`integrations/hermes-fastchat`](integrations/hermes-fastchat/README.md)
- Плагин DSH: [`integrations/dsh-fastchat`](integrations/dsh-fastchat/README.md)

Создать бота можно в приложении: откройте `@root_bot` и отправьте `/newbot` или используйте **Account → Bots**. Токен показывается один раз.

## Федерация

Федерация — причина, по которой идентичность включает домен. Клиент всегда общается со своим сервером; серверы обмениваются подписанными HTTP-запросами для создания чатов, сообщений, редактирования, удаления, групп, ботов, файлов и сигнализации звонков.

- Пользователи: `alice:chat.example.com`
- Discovery: `/.well-known/fast-chat` (домен сервера + версии протокола)
- Транспорт: подписанные `POST/GET/DELETE /api/federated/*`
- Доставка: durable outbox с ретраями и упорядоченными операциями на пира
- Восстановление: catch-up sync закрывает пропуски после простоя

Два сервера могут обслуживать одну переписку, и ни один клиент не доверяет чужому серверу.

Федеративные групповые звонки хостит сервер-владелец чата. Ему нужен
включённый LiveKit с публичным WSS-адресом; серверам участников LiveKit не
обязателен, но обе стороны должны говорить federation protocol v3.

## Статус и планы

Fast Chat — **pre-1.0**. Ядро работает на self-hosted инстансе, но API, детали хранения и протокол федерации ещё могут меняться.

Дальше: публичная английская документация, релизная упаковка, стабильная политика совместимости федерации и длительный soak/прогон на отдельном хосте-генераторе. В более длинной перспективе: screen sharing/запись, нативные iOS/desktop-приложения, @упоминания, личные отображаемые имена и рефакторинг SQLite/store.

## Участие

Вклад приветствуется. Начните с [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
make lint          # Go + frontend + TypeScript SDK + Python (ruff, mypy)
make test          # Go-тесты + Vitest + оба SDK
make frontend:e2e  # Playwright: звонки в двух настоящих браузерах
```

Задачи для первого вклада помечены `good first issue`. Для крупных изменений сначала откройте issue, чтобы обсудить дизайн.

## Лицензия

MIT — см. [LICENSE](LICENSE).

Copyright (c) 2026 Панов Илья (i-panov).

---

Fast Chat — self-hosted мессенджер. Он **не связан с LMSYS FastChat** — проектом для обслуживания LLM.
