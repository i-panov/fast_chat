---
title: Bot API
category: APIs
summary: Полный контракт Bot API — 21 операция, два вида креденшелов, payload sendMessage, таблица кодов ошибок и защита файлового эндпоинта.
tags: [api, bot-api, long-poll, idempotency, e2ee, endpoints]
sources: [raw/backend-transport-bots-2026-12-06.go, raw/backend-transport-bots-2026-11-30.go, raw/session-state-2026-11-30b.md, backend/transport/files.go, backend/transport/bots_files.go, backend/config/config.go]
created: 2026-11-30
updated: 2026-12-16
---

# Bot API

## Description

Bot API — HTTP-контракт для внешних ботов и для управления ими. Он зарегистрирован
в одном обработчике `registerBots` и состоит из 21 операции Huma.[^1] В отличие от
остального `/api/*`, у ботов нет отдельного префикса для управления: создание бота
и открытие чата — обычные пользовательские эндпоинты, а собственно API бота живёт
под `/api/bot-api/*`.[^2]

## Credentials

Два разных креденшела:

- **Пользовательский Bearer** (`bearerScheme`) — создание, список и ротация токена
  бота, открытие bot-чата и нажатие inline-кнопки.[^3]
- **Токен бота** — для `/api/bot-api/*`. Он читается из того же заголовка
  `Authorization: Bearer …`, ищется через `GetBotByToken`; отсутствие токена или
  неверный токен дают 401.[^4]

Каждый вызов Bot API отмечает активность бота (`TouchBotActivity`), поэтому presence
не требует отдельного heartbeat.[^5]

## Management endpoints

| Метод | Путь | Успех | Назначение |
|---|---|---|---|
| `POST` | `/api/bots` | 201 | Создать бота (`{username, displayName?}`), вернуть токен |
| `GET` | `/api/bots` | 200 | Список ботов владельца |
| `POST` | `/api/bots/{username}/token` | 200 | Ротировать токен бота (старый сразу перестаёт работать) |
| `DELETE` | `/api/bots/{username}` | 200 | Soft delete: профиль скрывается, чаты и история остаются |
| `POST` | `/api/bot-chats` | 201 | Открыть чат 1-1 с ботом (`{username}`) |
| `POST` | `/api/bot-chats/{chatId}/callbacks` | 200 | Нажать inline-кнопку (`{messageId, data}`) |

Management-мутации (`POST /api/bots`, `POST /api/bots/{username}/token`,
`DELETE /api/bots/{username}`) ограничены 10 запросами в минуту на IP. В интерфейсе
отдельного раздела управления ботами нет: владелец работает с ними в чате
root-бота, а REST остаётся для CLI и интеграций.[^11]

## Bot API endpoints

| Метод | Путь | Успех | Назначение |
|---|---|---|---|
| `GET` | `/api/bot-api/getMe` | 200 | Идентичность бота: `id`, `username`, `display_name`, `is_bot`, `encryption_mode` |
| `POST` | `/api/bot-api/setDisplayName` | 200 | Бот задаёт своё отображаемое имя (`{name}`, 1..64 руны); username не меняется |
| `POST` | `/api/bot-api/getUpdates` | 200 | Long-poll обновлений (`{offset, limit, timeout}`) |
| `POST` | `/api/bot-api/sendMessage` | 201 | Отправить сообщение (текст/файлы/локация/шифротекст) |
| `POST` | `/api/bot-api/editMessageText` | 200 | Править своё сообщение; файлы и локация запрещены |
| `POST` | `/api/bot-api/deleteMessage` | 200 | Удалить своё сообщение |
| `POST` | `/api/bot-api/sendChatAction` | 200 | Действие в чате (например, `typing`) |
| `POST` | `/api/bot-api/getChat` | 200 | Данные bot-чата |
| `POST` | `/api/bot-api/uploadFile` | 200 | Multipart-загрузка файла потоком (лимит `uploads.max_file_bytes`, default 2 GiB)[^12] |
| `POST` | `/api/bot-api/sendFile` | 201 | Отправить ранее загруженный файл (`{chat_id, file_id, caption?}`) |
| `POST` | `/api/bot-api/sendLocation` | 201 | Отправить координаты |
| `GET` | `/api/bot-api/files/{fileId}` | 200 | Скачать вложение bot-чата потоком |
| `PUT` | `/api/bot-api/encryption-key` | 200 | Включить E2EE и зарегистрировать `publicKey` + `identityPublicKey` |
| `POST` | `/api/bot-api/getUserDeviceKeys` | 200 | Ключи устройств собеседника (`{userId}`) |
| `POST` | `/api/bot-api/answerCallbackQuery` | 200 | Ответить на callback |

## sendMessage payload

```json
{
  "id": "<клиентский id, обязателен при encrypted: true>",
  "chat_id": "…",
  "text": "…",
  "reply_markup": { "inline_keyboard": [[]] },
  "files": [{ "id": "…" }],
  "location": { "latitude": 0, "longitude": 0 },
  "encrypted": true,
  "encrypted_payload": "…"
}
```

При `encrypted: true` клиентский `id` обязателен, а `reply_markup` и `location`
живут внутри зашифрованного содержимого — plaintext-поля намеренно игнорируются.[^6]

## Error mapping

Ошибки сервиса переводятся в HTTP-коды одной функцией `botError`; всё
неопознанное становится 500.[^7]

| Код | Когда |
|---|---|
| 400 | невалидный username/display name, пустой или слишком длинный текст, плохие координаты, слишком много файлов, неверный inline-keyboard, неизвестный chat action, ошибка шифрованного payload, E2EE обязателен или запрещён |
| 401 | нет токена бота или токен неверный |
| 403 | бот неактивен, бот заблокирован пользователем, нет членства в чате (файл или ключи) |
| 404 | чат/сообщение не найдено, у получателя нет E2EE-ключа |
| 409 | ключи E2EE уже заданы **с другой identity** или попытка сменить ключ шифрования у бота без истории (легаси-бот без identity может получить identity на той же версии), username занят или зарезервирован, превышена квота ботов, второй параллельный long-poll, callback уже отвечен, `message_id` уже использован |

## File endpoint hardening

`GET /api/bot-api/files/{fileId}` отдаёт файл потоком — локально или с сервера-источника
для федеративных вложений — но только участнику чата (иначе 403) и только
существующий файл (иначе 404).[^8] Ответ принудительно защищён: `nosniff`,
`Content-Security-Policy: default-src 'none'; sandbox`, а `inline` выставляется
лишь для безопасных MIME — иначе файл отдаётся как attachment.[^9] Локальная
отдача, как и пользовательский `/api/files/{fileId}`, проверяет
`IsInsideUploads(cfg.Uploads.Dir, StoragePath)` и `os.Stat` до заголовков:
повреждённая строка БД не превращается в произвольное чтение или 404-тело под
attachment headers.[^12]

## SDKs

Официальные SDK — TypeScript и Python. В v3 у Python появился `identity_key`, у
TypeScript — `keyVersion`; `botID` подгружается лениво, а signing-ключи обоих SDK
совместимы (32-байтовый seed).[^10]

## Appearances in Sources

- `raw/backend-transport-bots-2026-12-06.go` §registerBots L31-566 — все 21 операция: 6 management + 15 методов `/api/bot-api/*`.
- `raw/backend-transport-bots-2026-11-30.go` §botFromContext L527-546 — авторизация по токену бота.
- `raw/backend-transport-bots-2026-11-30.go` §botError L548-597 — таблица кодов.
- `raw/session-state-2026-11-30b.md` §Текущая сессия: v3 E2EE L140-145 — SDK и идемпотентность.

## Related Concepts

- [[flow-bot-message](pages/flow-bot-message.md)] — серверный путь этих операций: update → long-poll → отправка.
- [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)] — как заводится бот и где хранится токен.
- [[mod-bots](pages/mod-bots.md)] — бот-платформа: root-бот, presence, bot-чаты.
- [[dec-bot-api-invariants](pages/dec-bot-api-invariants.md)] — почему эти инварианты устроены именно так.
- [[mod-e2ee](pages/mod-e2ee.md)] — конверты и ключи, на которых держится E2EE-отправка.
- [[api-rest-conventions](pages/api-rest-conventions.md)] — общие конвенции `/api/*`: коды ошибок, лимиты и пагинация, на которых стоит Bot API.

[^1]: raw/backend-transport-bots-2026-12-06.go §registerBots [synthesis] L31-566 — в функции зарегистрирована 21 операция: создание/список/ротация бота, открытие bot-чата, нажатие inline-кнопки и 15 методов `/api/bot-api/*`
[^2]: raw/backend-transport-bots-2026-11-30.go §registerBots L31 — "/api/bots"
[^3]: raw/backend-transport-bots-2026-11-30.go §registerBots L33 — "Security:    []map[string][]string{{bearerScheme: {}}},"
[^4]: raw/backend-transport-bots-2026-11-30.go §botFromContext L534-539 — "bot token required" и "invalid bot token"
[^5]: raw/backend-transport-bots-2026-11-30.go §botFromContext L543 — "svc.TouchBotActivity(ctx, bot)"
[^6]: raw/backend-transport-bots-2026-11-30.go §bot-send-message L331-340 — "encrypted message requires id"
[^7]: raw/backend-transport-bots-2026-11-30.go §botError [synthesis] L548-597 — switch по `service.Err…` и `store.Err…` переводит ошибки в 400/401/403/404/409, default — `errInternal`
[^8]: raw/backend-transport-bots-2026-11-30.go §bot-download-file L162-168 — "msgFileNotFound" и "UserCanAccessFile"
[^9]: raw/backend-transport-bots-2026-11-30.go §bot-download-file L191-193 — "nosniff" и "default-src 'none'; sandbox"
[^10]: raw/session-state-2026-11-30b.md §Текущая сессия: v3 E2EE L140-141 — "SDK: Python `identity_key`, TS `keyVersion`; `botID` подгружается лениво; signing-ключи TS/Python совместимы (32-байтовый seed)."
[^11]: raw/bots-profile-2026-12-01.md §Bot profile and display name L11-24 — "`POST /api/bot-api/setDisplayName` `{name}` → `{"ok": true}`… the username is never changed"; §One-time token L26-32 — "replaces the message text with `rootTokenExpiredText`"; management-мутации ограничены 10/мин (`backend/transport/transport.go` §isBotManagementMutation L307-322)

[^12]: backend/transport/files.go §maxStoredFileBytes, §maxUploadBodyBytes, §parseUploadMultipart, §uploadFile, §registerServeFile; backend/transport/bots_files.go §registerBotsFiles; backend/config/config.go §Uploads, §TransferTimeout — streaming multipart с настраиваемым лимитом и path guard на bot download.
