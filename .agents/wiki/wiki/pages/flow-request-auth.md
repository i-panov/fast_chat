---
title: Flow: request authentication
category: Flows
summary: Путь запроса от chi до обработчика — рейт-лимит, middleware сессии, контекст пользователя, маппинг ошибок; плюс особые ветки SSE, федерации и админки.
tags: [flow, auth, middleware, huma, sse]
sources: [raw/backend-transport-auth-2026-11-30.go, raw/backend-transport-transport-2026-11-30.go, raw/backend-transport-errors-2026-11-30.go]
created: 2026-11-30
updated: 2026-12-12
---

# Flow: request authentication

## 1. Роутер и ранние лимиты

Chi принимает запрос; первым делом срабатывает middleware рейт-лимитов, которая
смотрит путь и метод: `POST /api/auth/{send-code,verify-code,complete-registration,sse-auth}`
лимитируются по IP, `/api/bot-api/*` — по SHA-256 хешу токена бота. Не
подошедшие маршруты проходят дальше без изменений.[^1]

Email codes are in-memory by design and do not survive restart — resend is the recovery path.

## 2. Huma и порядок middleware

Дальше запрос попадает в Huma, где подключены три middleware: проверка
пользовательской сессии (`AuthMiddleware`), проверка федеративной подписи
(`FederatedAuthMiddleware`) и «стейш» сырых `*http.Request`/`http.ResponseWriter`
в контекст — он нужен multipart-загрузке и аудиту.[^2]

## 3. Проверка bearer-токена

Middleware включается только для операций, объявивших bearer в своей схеме
безопасности; остальные проходят насквозь.[^3] Порядок проверок:

1. заголовок обязан начинаться с `Bearer ` — иначе 401 (схема является частью
   креденшела);
2. пустой токен — 401;
3. поиск сессии по токену; отсутствие сессии — 401, ошибка хранилища — 500,
   чтобы клиент не выбросил валидные креды. Поиск — два индексированных
   запроса, а не один `OR`: текущий токен ищется по уникальному `token_hash`,
   ротированный — по `prev_token_hash` только внутри grace-окна. Один `OR` без
   второго индекса заставлял SQLite сканировать таблицу сессий: 4,5 мс на
   неизвестный токен против 0,08 мс сейчас;[^10]
4. забаненный пользователь — 403, даже если сессия ещё жива;
5. `TouchSession` (throttled) и запись `authUser{ID, Nick, SessionID, IsAdmin}`
   в контекст.[^4]

Дальше обработчик достаёт пользователя из контекста (`userFromContext`), а
устройство-специфичные операции — через `sessionFromContext`, который отказывает
контексту без `SessionID`.[^5]

## 4. Федеративная ветка

Операции со схемой `federationSignature` проходят отдельную проверку:
обязательные заголовки подписи (сервер, подпись, время, nonce) и отдельный заголовок версии протокола
(отсутствующий заголовок трактуется как v1 и отклоняется), допуск по времени ±300 секунд и
подпись над методом, URI и телом. Тело читается с жёстким капом 1 МиБ до
проверки подписи; превышение даёт 413, неверная подпись — 401. После успеха
домен отправителя кладётся в контекст.[^6]

## 5. Обработчик и ошибки

Обработчик возвращает либо результат, либо `huma.StatusError`. Сервисные ошибки
маппятся таблицей sentinel'ов; нераспознанная ошибка логируется и превращается в
500 «internal error».[^7] Клиенту всё уходит в форме `{"error": …}`, потому что
`huma.NewError` подменён на собственный тип ошибки.[^8]

## 6. Особый случай: SSE

SSE-поток регистрируется **до** аутентификации: клиент сначала открывает поток,
затем отдельным запросом `POST /api/auth/sse-auth` привязывает к нему сессию.
Чтобы анонимный клиент не держал потоки вечно, есть дедлайн 30 секунд и общий кап
1024 потока; повторная привязка к `connectionId`, уже занятому другим пользователем или
сессией, даёт 409, а retry той же привязки идемпотентен.[^9]

`BindSession` атомарен и сообщает, создал ли он новую привязку: только реальная
новая привязка инкрементит presence.[^10] На heartbeat сессия перепроверяется в
хранилище, поэтому logout и отзыв устройства закрывают поток, не дожидаясь
`ExpiresAt`.[^11]

## 7. Админка

Транспорт даёт быстрый отказ по `IsAdmin` из контекста, но сервис перечитывает
роль при каждом модерационном вызове — контекстный флаг не является
доказательством.[^12]

## Appearances in Sources

- `raw/backend-transport-auth-2026-11-30.go` L454-535 — AuthMiddleware целиком.
- `raw/backend-transport-transport-2026-11-30.go` L696-798 — федеративная проверка.
- `raw/backend-transport-transport-2026-11-30.go` L337-630 — SSE-поток и heartbeat.

## Related Concepts

- [[api-rest-conventions](pages/api-rest-conventions.md)] — формы ответов, пагинация и лимиты, которые видит клиент.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — подпись, которую проверяет федеративная ветка.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — реестр потоков, который стоит за SSE-веткой.
- [[mod-admin](pages/mod-admin.md)] — модерация поверх этой схемы авторизации.
- [[mod-backend](pages/mod-backend.md)] — модуль, в котором живёт эта middleware-цепочка.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — как клиент использует SSE-поток после авторизации.

[^1]: raw/backend-transport-transport-2026-11-30.go §rateLimitMiddleware L143-162 — "bot-api" и "sse-auth"
[^2]: raw/backend-transport-transport-2026-11-30.go §New L89-95 — "api.UseMiddleware(AuthMiddleware(deps.Store))" ... "api.UseMiddleware(requestStashMiddleware(ipExtractor))"
[^3]: raw/backend-transport-auth-2026-11-30.go §AuthMiddleware L458-468 — "Only protect operations that declare bearer security." ... "next(ctx)"
[^4]: raw/backend-transport-auth-2026-11-30.go §AuthMiddleware L473-532 — "The scheme is part of the credential" ... "IsAdmin:   user.IsAdmin,"
[^5]: raw/backend-transport-auth-2026-11-30.go §sessionFromContext L59-207 — "sessionFromContext" и "SessionID"
[^6]: raw/backend-transport-transport-2026-11-30.go §verifyFederatedRequest L749-785 — "serverDomain" и "MaxBytesReader"
[^7]: raw/backend-transport-errors-2026-11-30.go §mapServerError L22-147 — "unmapped service error" и "msgInternalError"
[^8]: raw/backend-transport-errors-2026-11-30.go §init L47 — "huma.NewError = func(status int, message string, _ ...error) huma.StatusError {"
[^9]: raw/backend-transport-transport-2026-11-30.go §runSSE L357-366 — "sseAuthDeadline bounds how long an unauthenticated SSE stream may stay" ... "const maxSSEConnections = 1024"
[^10]: raw/backend-transport-auth-2026-11-30.go §registerSSEAuth L304-324 — "BindSession is atomic and reports whether this call created the" ... "svc.BroadcastUserStatus(ctx, user.ID, true)"
[^11]: raw/backend-transport-transport-2026-11-30.go §checkSSEHeartbeat L589-603 — "The session is the source of truth: logout and per-device" ... "expired = true"
[^12]: raw/backend-transport-auth-2026-11-30.go §adminFromContext L380-385 — "The role is" ... "if !ok || !u.IsAdmin {"

[^10]: backend/store/sessions.go §GetSessionByTokenE/activeSessionBy — "The two ways a token can match are two indexed lookups, not one OR"; migrations 00011 (`idx_sessions_prev_token_hash`).
