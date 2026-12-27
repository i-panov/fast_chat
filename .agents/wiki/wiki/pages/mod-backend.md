---
title: Backend (Go service)
category: Modules
summary: Монолитный Go-сервер fast_chat — слои transport/service/store, федерация, SSE-хаб, push, rate limit, отдача статики фронтенда.
tags: [module, backend, go, huma, sqlite, sse]
sources: [raw/readme-2026-11-30.md, backend/transport/files.go, backend/transport/bots_files.go, backend/internal/filestage/filestage.go, backend/config/config.go, backend/server/run.go, backend/server/middleware.go]
created: 2026-11-30
updated: 2026-12-27
---

# Backend (Go service)

## Description

Бэкенд fast_chat — один Go-процесс, который обслуживает REST API (`/api/*`),
SSE-поток и раздачу собранного фронтенда.[^1] Бизнес-логика сознательно отделена
от HTTP-фреймворка: обработчики вызывают `service`, а `service` не знает ни про
Huma, ни про chi.[^2]

Все домены `/api/*` описаны в Huma v2; на legacy stdlib mux остались только
health-пробы (`/healthz`, `/readyz`) и `/.well-known/fast-chat`, доступные через
fallback-хендлер.[^3] По отношению к другим серверам процесс выступает
федеративным узлом: подписывает исходящие запросы RSA-SHA256 и принимает
встречные через пакет `federation`.[^4]

Данные лежат в SQLite через GORM; отдельного кэша/брокера нет — очередь
исходящей федерации хранится в той же базе.[^5]

## Structure

| Пакет | Ответственность |
|---|---|
| `transport` | Huma v2 API: все `/api/*` маршруты, auth/federation middleware, fallback к legacy mux |
| `service` | Бизнес-логика (auth, чаты, сообщения, файлы, федерация, sync, push) — без HTTP |
| `store` | Доступ к данным (GORM + SQLite), presence-счётчики |
| `federation` | RSA-подписи, `Manager` (verify/well-known) и `Client` (исходящие запросы с ретраями и фоновой очередью) |
| `sse` | Hub SSE-соединений, heartbeat, авторизация подключений |
| `push` | Web Push (RFC 8030) с VAPID + Unified Push/ntfy для Android |
| `ratelimit` | In-memory rate limiter + извлечение клиентского IP |
| `internal/httputil` | Request ID, JSON-ответы |
| `internal/filestage` | Staging загрузок: MIME-сниффинг, хеширование, атомарный rename; потоковый multipart без `os.TempDir` |

Таблица пакетов и их ответственностей — единственное место в README, где границы
модулей описаны явно.[^6]

## Request path

- **HTTP → сервис.** Huma-обработчик валидирует запрос, вызывает `service`,
  возвращает JSON; Request ID пробрасывается в логи и в федеративные запросы для
  сквозной трассировки.[^7]
- **Реалтайм.** Клиент держит одно SSE-соединение со своим сервером; hub шлёт
  события (`new_message`, `chat_updated`, `typing`, …) с heartbeat каждые
  30 секунд.[^8]
- **Федерация.** Входящие запросы приходят на `/api/federated/*` только
  сервер-сервер, с подписью RSA-SHA256; тело ограничено 1 МиБ.[^9]
- **Push.** Офлайн-сессиям получателя уходит Web Push через их браузерный
  push-сервис; подписки под `push.ntfy_url` (Android Unified Push/ntfy)
  доставляются HTTP POST на topic-endpoint с `X-UnifiedPush: 1`.[^10]

## Files and transfer limits

- Размер одной загрузки, квота неприкреплённых файлов и общий лимит хранения
  аккаунта задаются `uploads.max_file_bytes` (default 2 GiB),
  `uploads.max_unattached_file_bytes` (default 4 GiB) и
  `uploads.max_user_storage_bytes` (default 8 GiB), cap 1 TiB; env
  `FASTCHAT_UPLOADS_MAX_FILE_BYTES` /
  `FASTCHAT_UPLOADS_MAX_UNATTACHED_FILE_BYTES` /
  `FASTCHAT_UPLOADS_MAX_USER_STORAGE_BYTES`. Для plaintext лимит применяется
  к телу файла, для encrypted — к ciphertext с overhead FCFILE01.[^14]
- `uploadFile` читает multipart через `MultipartReader` и сразу пишет в staging
  под uploads dir (без временных файлов в `os.TempDir`), поля `encrypted`/`hash`
  могут идти после `file`; при ошибке staged-файл удаляется.[^14]
- Bot download endpoint использует тот же `IsInsideUploads` + `os.Stat` guard до
  заголовков, что и `/api/files/{fileId}`; federated-прокси ограничен
  `maxStoredFileBytes`, а `config.TransferTimeout` масштабирует read/write/stream
  дедлайны от лимита загрузки.[^14]

## Deliberate constraints

- Федеративные группы поддерживаются по модели owner-hosted + replica: группа
  создаётся на сервере владельца и может включать пользователей других
  серверов; на пире хранится реплика, а владелец авторитативен для
  членства, переименований и удалений.[^11]
- Сервер не может прочитать содержимое сообщений: E2EE-payload v3 пересылается
  как opaque шифротекст.[^12]
- Статика по умолчанию берётся из `../frontend/dist` (`server.static_dir`), то
  есть один процесс отдаёт и API, и собранный SPA.[^13]

## Appearances in Sources

- `raw/readme-2026-11-30.md` §Структура бэкенда L24-41 — слои и таблица пакетов.
- `raw/readme-2026-11-30.md` §Реалтайм L129-133 — SSE-соединение и набор событий.
- `raw/readme-2026-11-30.md` §Конфигурация L463-480 — параметры, влияющие на запуск.

## Related Concepts

- [[mod-e2ee](pages/mod-e2ee.md)] — клиентское шифрование, из-за которого сервер видит только конверты.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — сервер-серверный контракт, который реализует пакет `federation`.
- [[api-rest-conventions](pages/api-rest-conventions.md)] — форма ошибок, схемы безопасности, пагинация и лимиты `transport`.
- [[flow-request-auth](pages/flow-request-auth.md)] — путь запроса через middleware до обработчика.
- [[mod-store](pages/mod-store.md)] — SQLite-слой: прагмы, миграции, индексы, presence.
- [[mod-build-deploy](pages/mod-build-deploy.md)] — как сервер собирается, тестируется и деплоится.
- [[flow-message-send](pages/flow-message-send.md)] — путь сообщения через сервисный слой.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — как дельта режется на страницы.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — реестр SSE-соединений и политика капов.
- [[mod-call-registry](pages/mod-call-registry.md)] — in-memory реестр звонков.
- [[flow-call-setup](pages/flow-call-setup.md)] — как сигналинг проходит через сервер.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — как сервер отдаёт дельту и tombstone'ы офлайн-клиенту.

[^1]: raw/readme-2026-11-30.md §Стек L16 — "**Бэкенд:** Go 1.26, Huma v2 (HTTP-фреймворк поверх chi-адаптера), GORM + SQLite, SSE для реалтайма."
[^2]: raw/readme-2026-11-30.md §Архитектура L26 — "Слои разделены: бизнес-логика не зависит от HTTP-фреймворка."
[^3]: raw/readme-2026-11-30.md §Структура бэкенда L41 — "Все `/api/*` домены обслуживает Huma; на legacy stdlib mux остались только health-пробы (`/healthz`, `/readyz`) и `/.well-known/fast-chat`"
[^4]: raw/readme-2026-11-30.md §Федерация L49 — "Сервер дублирует действия на удалённый сервер по HTTP (создание чата, отправка/редактирование/удаление сообщений)."
[^5]: raw/readme-2026-11-30.md §Федерация L69 — "Исходящие операции не теряются: они складываются в очередь в базе и отправляются воркером с повторами"
[^6]: raw/readme-2026-11-30.md §Структура бэкенда [synthesis] L28-39 — таблица «Пакет — Ответственность» задаёт границы модулей
[^7]: raw/readme-2026-11-30.md §Request ID L310-312 — "пробрасывает во все логи запроса;" и "передаёт в федеративные запросы для сквозной трассировки между серверами."
[^8]: raw/readme-2026-11-30.md §Реалтайм L131-133 — "Каждый клиент держит SSE-соединение со своим сервером." и "Heartbeat каждые 30 секунд."
[^9]: raw/readme-2026-11-30.md §Федерация L51 — "**Федеративные эндпоинты** (`/api/federated/*`) — только сервер-сервер, с подписью RSA-SHA256; тело ограничено 1 МиБ."
[^10]: raw/readme-2026-11-30.md §WebPush L393 — "Офлайн-сессиям отправляет push через их браузерный push-сервис"
[^11]: raw/readme-2026-11-30.md §Чаты L90 против §Федеративные группы L532-542 — "федеративные группы для MVP не поддерживаются" устарело относительно "Группа создаётся на сервере владельца и может включать пользователей других серверов." Актуальная семантика в коде: `backend/service/chat_members.go` (реплика обязана уведомлять владельца, только владелец выселяет), `backend/service/federation.go` (`CreateFederatedGroup` хранит owner-реплику, `RenameFederatedGroup`/`DeleteFederatedGroup` применяют решения владельца).
[^12]: raw/readme-2026-11-30.md §Федерация L71-73 — "E2EE-payload v3 пересылается как opaque шифротекст: сервер-получатель не расшифровывает его."
[^13]: raw/readme-2026-11-30.md §Конфигурация L470 — "| `server.static_dir` | `../frontend/dist` | Путь к собранному фронтенду |"

[^14]: backend/config/config.go §Uploads, §TransferTimeout; backend/transport/files.go §maxStoredFileBytes, §parseUploadMultipart, §uploadFile, §openFederatedFile, §registerServeFile; backend/transport/bots_files.go §registerBotsFiles; backend/internal/filestage/filestage.go §StageAndHashFileWithLimit; backend/server/run.go §newHTTPServer — файловые лимиты, потоковый staging, path guard и масштабируемые дедлайны.

[^15]: backend/server/middleware.go §readDeadlineMiddleware; backend/server/csp.go §securityHeadersMiddleware; backend/ratelimit/ratelimit.go §StableKey, §evictOldestBatch; backend/transport/transport.go §RateLimiters.SSEOpen, §fallbackBuffer.Unwrap; backend/store/messages.go §ExpireSecretMessages — ревью-фиксы 2026-12-26: двухминутный read-deadline для JSON и upload-бюджет для загрузок, `geolocation=(self)`, IPv6 /64-бакеты и batched eviction, per-IP лимит открытия SSE, durable-редактирование одноразовых токенов root-бота.
