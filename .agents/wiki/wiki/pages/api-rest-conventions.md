---
title: REST API conventions
category: APIs
summary: Конвенции /api/* — форма ошибки {"error"}, схемы безопасности, пагинация limit/before, лимиты тела и рейтов, правила SSE и fallback на infra-mux.
tags: [api, rest, huma, errors, pagination, auth]
sources: [raw/backend-transport-errors-2026-11-30.go, raw/backend-transport-transport-2026-11-30.go, raw/backend-transport-messages-2026-11-30.go, raw/backend-transport-users-2026-12-02.go, backend/config/config.go, backend/transport/files.go, backend/server/run.go, backend/server/middleware.go]
created: 2026-11-30
updated: 2026-12-16
---

# REST API conventions

## Description

Весь `/api/*` обслуживает Huma v2 поверх chi; на отдельном infra-mux остались
только health-пробы и `/.well-known/fast-chat`, до которых запрос доходит через
fallback-хендлер.[^1] Конвенции ниже — то, на что опираются все домены, и они
держатся не на дисциплине, а на middleware и общем типе ошибки.

## Error envelope

Ошибки отдаются в форме `{"error": "<текст>"}` (иногда добавляется `code`).
Собственный `statusError` реализует `huma.StatusError`, а в `init()` подменяется
`huma.NewError`, поэтому Huma сериализует ошибки в старом формате, а не в
RFC 9457.[^2]

Сервисные sentinel-ошибки переводятся в статусы таблицей `sentinelErrors`;
нераспознанная ошибка логируется и отдаётся как 500 «internal error», а не как
что-то «похожее».[^3] Ещё одна деталь ради совместимости: у Huma отключён
`$schema`-трансформер, из-за чего JSON-ответы байт-в-байт совпадают с прежним
транспортом; OpenAPI при этом публикуется открыто, потому что сервер и так open
source, а UI документации отдаётся из вендоренных ассетов, а не с CDN.[^4]

## Authentication schemes

Схем в OpenAPI две: `bearer` для пользователя и `federationSignature` для
сервер-серверных запросов.[^5] Middleware проверяет токен только у операций,
которые объявили bearer, — остальные проходят насквозь.[^6]

Токен обязан быть именно `Bearer …`: голое значение или другая схема не
аутентифицируют, даже если строка совпала с сессией.[^7] Ошибка хранилища
отдаётся как 500, а не 401, чтобы клиент не выбросил ещё валидные креденшелы; на
забаненного пользователя отвечает 403, даже если его сессия ещё жива.[^8]

Федеративная схема проверяется отдельным middleware: заголовки, допуск по
времени ±300 секунд, версия протокола и подпись; тело до проверки подписи
ограничено 1 МиБ, потому что читается до того, как отправитель доказал право
на запрос.[^9]

## Own profile

`GET /api/users/me` отдаёт профиль вызывающего и его `isAdmin`, `PATCH` меняет
только display name, но возвращает тот же конверт с ролью. Обе операции требуют
bearer и берут id из контекста аутентификации, а не из запроса; GET помечен
`Cache-Control: no-store`, потому что роль в закэшированном ответе могла бы
устареть.[^21]

## Pagination

Списки сообщений и тредов используют `?limit=&before=` и возвращают
`nextCursor`.[^10] Некорректный или слишком большой `limit` не ошибка: он
зажимается к `DefaultMessagesLimit`/`MaxMessagesLimit` сервиса.[^11] Для
выборочной догрузки есть отдельный POST-запрос с `missingIDs`, тоже
ограниченный `MaxMessagesLimit`.[^12]

## Body and rate limits

Тело по умолчанию ограничено встроенным лимитом Huma (1 МиБ); загрузка файла
переопределяет его на `uploads.max_file_bytes` (YAML/env, default 2 ГиБ, cap
1 TiB) плюс multipart-заголовки и overhead FCFILE01 для шифрованных файлов.[^13]
Превышение даёт 413 — это задокументированное отличие от прежних 400.[^14]
Загрузка идёт через `MultipartReader` и сразу в staging под uploads dir, без
`os.TempDir`-спула.[^13] Таймауты чтения, записи и федеративного прокси
вычисляются из лимита загрузки (`config.TransferTimeout`: минимум 30 минут,
floor 1 МиБ/с), чтобы большие файлы не обрывались фиксированными дедлайнами.[^22]
Рейт-лимиты ставятся до Huma на конкретные маршруты: `send-code`,
`verify-code`, `complete-registration`, `sse-auth` — по IP, `/api/bot-api/*` —
по хешу токена бота.[^15]

## SSE conventions

SSE — отдельный режим поверх того же роутера. `connectionId` обязан быть 1–128
символов из `[A-Za-z0-9._-]`; неавторизованный поток закрывается через 30
секунд; общее число потоков ограничено 1024 на процесс.[^16] Переиспользовать
`connectionId` уже авторизованного соединения нельзя — иначе любой мог бы
закрыть чужой поток, — такой запрос получает 409.[^17] На каждом heartbeat
сессия перепроверяется по хранилищу: logout или отзыв устройства закрывают поток
событием `token_expired`, а не ждут истечения срока.[^18]

## Routing and fallback

Chi-роутер помечает «настоящий промах» заголовком `X-Huma-Route-Miss`, и только
по нему fallback-хендлер решает отдать запрос infra-mux: статус 404/405 для
этого не годится, потому что мигрированная операция может легально отвечать
404/405.[^19] Буферизуется только тело промаха; как только ответ начался,
запись уходит в реальный writer напрямую — иначе сломались бы SSE и скачивание
файлов.[^20]

## Appearances in Sources

- `raw/backend-transport-errors-2026-11-30.go` L25-150 — форма ошибки и маппинг.
- `raw/backend-transport-transport-2026-11-30.go` L57-178 — сборка роутера, схемы, рейт-лимиты.
- `raw/backend-transport-messages-2026-11-30.go` L461-468 — нормализация `limit`.

## Related Concepts

- [[mod-sse-hub](pages/mod-sse-hub.md)] — реестр потоков и капы, которые видны в этих правилах.
- [[flow-request-auth](pages/flow-request-auth.md)] — что происходит с запросом до и после middleware.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — контракт, который проверяет федеративная схема.
- [[mod-backend](pages/mod-backend.md)] — место транспорта среди слоёв.
- [[api-bot-api](pages/api-bot-api.md)] — контракт Bot API поверх этих конвенций.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — keyset-пагинация дельты, устроенная по тем же правилам.

[^1]: raw/backend-transport-transport-2026-11-30.go §Package L1-3 — "Package transport provides the Huma v2 HTTP API serving every /api/*" ... "via the fallback handler."
[^2]: raw/backend-transport-errors-2026-11-30.go §statusError L25-33 — "implements huma.StatusError" и "ErrorCode"
[^3]: raw/backend-transport-errors-2026-11-30.go §mapServerError L142-150 — "if se := MapError(err); se != nil {" ... "return &statusError{ErrorMessage: msgInternalError, code: http.StatusInternalServerError}"
[^4]: raw/backend-transport-errors-2026-11-30.go §newHumaConfig L52-75 — "link transformer is disabled" и "cfg.DocsPath"
[^5]: raw/backend-transport-transport-2026-11-30.go §New L75-87 — "bearer" и "X-Federation-Signature"
[^6]: raw/backend-transport-auth-2026-11-30.go §AuthMiddleware L458-471 — "Only protect operations that declare bearer security." ... "if !needsAuth {"
[^7]: raw/backend-transport-auth-2026-11-30.go §AuthMiddleware L473-477 — "The scheme is part of the credential" и "Bearer"
[^8]: raw/backend-transport-auth-2026-11-30.go §AuthMiddleware L500-505 — "A storage failure must not be answered as an invalid token:" ... "ctx.SetStatus(http.StatusUnauthorized)"
[^9]: raw/backend-transport-transport-2026-11-30.go §verifyFederatedRequest L737-798 — "checks federation headers, timestamp tolerance, and" ... "r.Body = http.MaxBytesReader(w, r.Body, maxFederatedBody)"
[^10]: raw/backend-transport-messages-2026-11-30.go §listMessagesInput L678-694 — "before" и "nextCursor"
[^11]: raw/backend-transport-messages-2026-11-30.go §messageLimit L461-468 — "messageLimit normalizes a page-size query parameter to the service bounds." ... "return service.DefaultMessagesLimit"
[^12]: raw/backend-transport-messages-2026-11-30.go §query-messages L108-119 — "if limit <= 0 || limit > service.MaxMessagesLimit {" ... "if len(input.Body.MissingIDs) > service.MaxMessagesLimit {"
[^13]: backend/transport/files.go §maxStoredFileBytes, §maxUploadBodyBytes, §parseUploadMultipart; backend/config/config.go §DefaultMaxFileBytes, §DefaultMaxUnattachedFileBytes, §MaxUploadLimitBytes, §TransferTimeout — лимит загрузки из конфига, multipart/FCFILE01 overhead и потоковый парсинг без временных файлов в os.TempDir.
[^14]: raw/backend-transport-transport-2026-11-30.go §rateLimitMiddleware L135-137 — "Request body size is capped by Huma's built-in MaxBodyBytes (1MB, matching" ... "oversized bodies yield 413 instead of the"
[^15]: raw/backend-transport-transport-2026-11-30.go §rateLimitMiddleware L143-165 — "bot-api" и "sse-auth"
[^16]: raw/backend-transport-transport-2026-11-30.go §SSE limits L357-366 — "sseAuthDeadline bounds how long an unauthenticated SSE stream may stay" ... "const maxSSEConnections = 1024"
[^17]: raw/backend-transport-transport-2026-11-30.go §runSSE L451-460 — "connection id in use"
[^18]: raw/backend-transport-transport-2026-11-30.go §checkSSEHeartbeat L596-618 — "The session is the source of truth: logout and per-device" ... "conn.Authorized = false"
[^19]: raw/backend-transport-transport-2026-11-30.go §FallbackHandler L198-209 — "FallbackHandler serves unmatched requests through the next handler" ... "No Huma route matched — discard the buffered miss response and"
[^20]: raw/backend-transport-transport-2026-11-30.go §fallbackBuffer L221-231 — "The body is NOT buffered: as soon as the response" ... "streaming response."
[^21]: raw/backend-transport-users-2026-12-02.go §registerUserProfile L39-107 — "Get the caller's profile" … "pub.IsAdmin = auth.User.IsAdmin" … `Cache-Control: no-store`.

[^22]: backend/config/config.go §TransferTimeout; backend/server/run.go §newHTTPServer (ReadTimeout, writeDeadlineMiddleware); backend/transport/files.go §openFederatedFile, §writeFederatedFile — дедлайн чтения/записи и федеративного прокси масштабируется от uploads.max_file_bytes (минимум 30 минут, floor 1 МиБ/с).
