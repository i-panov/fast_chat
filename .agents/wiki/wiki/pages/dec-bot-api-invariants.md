---
title: Decision: Bot API invariants (single poll, client id, hardened files)
category: Decisions
summary: Три инварианта Bot API — один активный long-poll на бота, обязательный клиентский id для шифрованной отправки и защищённая отдача файлов.
tags: [decision, bot-api, long-poll, e2ee, security, reconstructed]
sources: [raw/backend-transport-bots-2026-11-30.go]
created: 2026-11-30
updated: 2026-12-06
---

# Decision: Bot API invariants (single poll, client id, hardened files)

**Status:** implemented.
**Type:** reconstructed из кода `backend/transport/bots.go` (явного ADR нет).

## Context

Bot API обслуживает процессы, которые живут вне сайта: их нельзя заставить
соблюдать протокол вежливости, а токен бота — единственный креденшел. Три
инварианта ниже — ответ на конкретные способы сломать сервер или клиента.

## Invariant 1: один активный long-poll на бота, второй получает 409

Request rate limiter считает входы, а не «висящие» запросы, поэтому один токен мог
бы держать сотни двухминутных поллингов, каждый из которых долбит SQLite каждые
100 мс.[^1] Поэтому на бота заводится слот: занят — второй запрос сразу получает
409 с сообщением «terminated by another getUpdates request», как в Telegram, чтобы
SDK знали этот статус и отбрасывали лишний поллер.[^2]

Следствие: SDK обязаны трактовать 409 на `getUpdates` как «поллер уже есть», а не
как ошибку конфигурации. Отмена контекста (клиент отключился или сервер
останавливается) не считается сбоем — возвращается пустой успешный ответ.[^3]

## Invariant 2: шифрованная отправка требует клиентский `id`

Бот подписывает AAD `chatId|messageId|fromId|threadId`, а `messageId` выбирает
клиент. Если бы id назначал сервер, подпись никогда бы не сошлась с сохранённым
сообщением, поэтому `encrypted: true` без `id` — это 400 «encrypted message
requires id».[^4] Коллизия занятого id не выдаётся за успех: она возвращается как
409 «message id already used».[^5]

Следствие: ретрай шифрованной отправки обязан переиспользовать тот же `id` — иначе
повтор создаст второе сообщение, а не идемпотентную переотправку.

## Invariant 3: файлы бота отдаются в «песочнице»

Файл, отданный inline, выполнился бы в origin сайта, поэтому эндпоинт ставит
`nosniff` и `Content-Security-Policy: default-src 'none'; sandbox`, а `inline`
выбирается только для безопасных MIME — HTML/JS/SVG уходят как attachment.[^6]
Доступ проверяется по членству бота в чате (403), отсутствие файла — 404.[^7]

## Invariant 4 (следствие, не отдельное решение): presence по факту вызова

Отдельного heartbeat у ботов нет: любой запрос к Bot API продлевает активность
через `TouchBotActivity`.[^8] Поэтому «бот онлайн» означает «бот недавно делал
запросы», а не «процесс запущен».

## Consequences

- Простой поллинг одним процессом становится проще: SDK держит один поллер и
  знает про 409.
- Ошибки бота отделены от ошибок сервера: неизвестная ошибка — всегда 500, а не
  «как получится».[^9]
- Файловый эндпоинт нельзя использовать как хостинг HTML — это часть модели
  безопасности, а не косметика.

## Evidence

- `raw/backend-transport-bots-2026-11-30.go` L276-309 — слот поллинга, 409, отмена контекста.
- `raw/backend-transport-bots-2026-11-30.go` L331-367 — обязательный `id` и идемпотентность.
- `raw/backend-transport-bots-2026-11-30.go` L152-209 — файловый эндпоинт и его заголовки.

## Related Concepts

- [[flow-bot-message](pages/flow-bot-message.md)] — где эти инварианты реализованы в пути сообщения.
- [[api-bot-api](pages/api-bot-api.md)] — контракт, в котором эти инварианты видны снаружи.
- [[mod-bots](pages/mod-bots.md)] — presence и bot-чаты на уровне платформы.
- [[mod-e2ee](pages/mod-e2ee.md)] — AAD-привязка, из-за которой id обязан быть клиентским.
- [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)] — где хранится и как ротируется токен.
- [[dec-bots-are-1-1-only](pages/dec-bots-are-1-1-only.md)] — почему файловый доступ проверяется только в bot-чате.

[^1]: raw/backend-transport-bots-2026-11-30.go §bot-get-updates L276-279 — "The rate limiter counts requests on entry, so one token could" ... "every 100ms. A second concurrent long poll answers 409 like"
[^2]: raw/backend-transport-bots-2026-11-30.go §bot-get-updates L280-284 — "acquireBotPoll" и "terminated by another getUpdates request"
[^3]: raw/backend-transport-bots-2026-11-30.go §bot-get-updates L289-294 — "// A cancelled context is the client that disconnected or the" ... "return emptyBotUpdates(), nil"
[^4]: raw/backend-transport-bots-2026-11-30.go §bot-send-message L331-339 — "encrypted message requires id"
[^5]: raw/backend-transport-bots-2026-11-30.go §botError L592-593 — "ErrMessageIDConflict" и "message id already used"
[^6]: raw/backend-transport-bots-2026-11-30.go §bot-download-file L188-196 — "nosniff" и "default-src 'none'; sandbox"
[^7]: raw/backend-transport-bots-2026-11-30.go §bot-download-file L162-168 — "ErrorMessage: msgFileNotFound, code: http.StatusNotFound" ... "if !svc.UserCanAccessFile(ctx, bot.UserID, input.FileID) {"
[^8]: raw/backend-transport-bots-2026-11-30.go §botFromContext L541-543 — "// Every Bot API call proves the bot process is alive." ... "svc.TouchBotActivity(ctx, bot)"
[^9]: raw/backend-transport-bots-2026-11-30.go §botError L594-596 — "default:" ... "return errInternal"
