---
title: Bots (root bot and external bots)
category: Modules
summary: Бот-платформа fast_chat — root-бот как единственный интерфейс управления, soft delete, смена display name, bot-чаты 1-1, presence по Bot API и федеративные бот-чаты.
tags: [module, bots, bot-api, root-bot, federation]
sources: [raw/session-state-2026-11-30b.md, raw/readme-2026-11-30.md, raw/backend-service-bots-2026-11-30.go, raw/hermes-fastchat-readme-2026-12-02.md, raw/hermes-fastchat-adapter-2026-12-02.py, raw/hermes-fastchat-adapter-2026-12-04.py]
created: 2026-11-30
updated: 2026-12-25
---

# Bots (root bot and external bots)

## Description

Боты — полноценная подсистема, а не надстройка: серверная и клиентская части,
bot-чаты 1-1, Bot API, inline-кнопки и callbacks, федеративные бот-чаты,
E2EE-вложения и Python SDK.[^1] В README боты не описаны вообще — единственное
упоминание там косвенное (`keyId` конверта может быть id бота), поэтому эта
страница опирается на снапшоты `raw/session-state-*.md`.

## Root bot

Root-бот живёт под именем `root_bot` / «Root Bot» и заводится транзакционной
миграцией `fastchat_bot:domain`, которая переименовывает пользователя и правит
ссылки в 18 таблицах (пользователи, сессии, боты, участники и сообщения чатов, файлы,
закрепления, реакции, устройства, push, блокировки, удалённые чаты, read-status,
состояния bot-father, bot-чаты, bot-updates, callback-queries, чаты). Коллизии
имени отклоняются, имена `root_bot` и `fastchat_bot` зарезервированы, миграция
выполняется один раз.[^2]

Root-бот отвечает по-английски, показывает inline-кнопки Create a bot / My bots /
Help, обрабатывает callbacks локально, без очереди, и имеет контекстный Cancel.[^3]

## Management through the root bot

Отдельного раздела «Боты» в интерфейсе нет: владелец управляет ботами в чате
root-бота. `/mybots` и кнопка «My bots» показывают список кнопками, карточка бота
даёт «New token» и «Delete bot»; карточки редактируются на месте. Новый токен
отзывает старый, а сообщение с токеном через минуту не удаляется, а заменяется
заглушкой — токен стирается, след остаётся. `setDisplayName` позволяет боту
задавать отображаемое имя при подключении; username неизменяем. Удаление —
soft delete: профиль и токен скрываются из списка, поиска и Bot API, а чаты и
история остаются.[^12] Удалённый бот оставляет чат доступным только для чтения:
отправка и нажатия кнопок получают 403, квота не освобождается, а удаление
пишется в audit.[^13]

## Presence

Внешний бот считается онлайн 5 минут после любого запроса к Bot API;
`getUpdates` ограничен 2 минутами; root-бот онлайн всегда, а переход в offline
рассылается через SSE.[^4] Это даёт клиентам живую метку присутствия без
отдельного heartbeat-протокола для ботов.

## Bot chats

Bot-чаты — это чаты 1-1 с ботом: в шапке показывается `@username`, кнопка звонка
скрыта, а при пустом username используется display name.[^5] Бан владельца
выключает его ботов.[^6] Hermes-адаптер рисует exec approval опасной команды
inline-кнопками `once` / `session` / `always` / `deny`: callback `ea:<choice>:<id>`
проверяет чат и сообщение, вызывает `resolve_gateway_approval_card`, отвечает на
callback и редактирует карточку, убирая клавиатуру. Срок задаёт
`approvals.timeout` Hermes, локальный pending ограничен 64 записями; истёкшее
нажатие получает `Approval expired`.[^15] Адаптер явно заявляет
`supports_exec_approval_buttons() == True`, поэтому Hermes не уходит в
текстовый fallback с ручным `/approve`. Карточка использует реальный лимит
Fast Chat в 10000 рун (как `MaxMessageLen` backend), а не старые 4096, поэтому
команда не обрезается с `...`; сообщения длиннее лимита адаптер режет на
markdown-safe чанки (через `truncate_message` Hermes с fallback-сплиттером), а
длинная команда в approval сначала отправляется отдельным полным сообщением.
После обновления плагина gateway нужно перезапустить — иначе старый процесс
продолжит слать текстовый `/approve`.[^16]

## Identity and E2EE

Бот не может сменить identity повторным `enableE2EE` — это защита от подмены
личности при повторной инициализации шифрования.[^7] E2EE-файлы ботов входят в
общую v3-схему: ключ файла едет внутри зашифрованного сообщения, поэтому
федеративные бот-чаты тоже обходятся без plaintext-канала.[^8]

Hermes-плагин включает E2EE по умолчанию: на первом коннекте к server-mode боту
он генерирует пару, сохраняет приватную половину в `fastchat/keys/` внутри
Hermes home (`~/.hermes` по умолчанию) с режимом 0600 и вызывает
`enable_e2ee` (`PUT /api/bot-api/encryption-key`); при потере
файла адаптер падает с `e2ee_key_missing`, а не создаёт новую identity. Это
ломает конкретный бот-чат и его зашифрованную историю, но не память Hermes:
агент может продолжить в новом боте и новом чате. `FASTCHAT_BOT_E2EE=false`
оставляет server mode, а уже включённый E2EE назад не откатывается. После
рестарта gateway проактивная отправка не работает до нового входящего
сообщения: `_chat_users` живёт в памяти.[^14]

## Lifecycle and limits

Имя бота обязано заканчиваться на `_bot` (6–32 символа, без `__`), имя root-бота
и его legacy-алиас зарезервированы, на владельца — не больше 20 ботов.[^9]
Пользовательская и ботовая строки создаются одной транзакцией, а plaintext-токен
возвращается один раз: в базе лежат только SHA-256 хеш и 12-символьный префикс.[^10]
Бан владельца закрывает боту доступ к Bot API, даже если админ включит бота
обратно.[^11]

**Федеративные бот-чаты:** inline-клавиатуры (`replyMarkup`) и геолокация
передаются через федеративный протокол (`FederatedInboundMessage`,
`federatedMessageBody`, catch-up-снапшоты и правки); при создании сообщения
клавиатура сохраняется в `messages.reply_markup`, при редактировании — может
быть заменена или очищена (`replyMarkup: null`). Ограничение
`ErrBotAttachmentRemote` для этих полей снято; E2EE-боты по-прежнему не могут
публиковать plaintext-разметку/локацию в зашифрованном чате.

**Упоминания:** сервер хранит только ids упомянутых участников
(`messages.mentions`), поэтому считает `mentionCount` и отправляет mention-push,
не читая текст; клиенты парсят `@username`/`@ник`, подсвечивают упоминания и
показывают `@`-бейдж. Правка сообщения заменяет/очищает `mentions` (и в live
relay, и в federation catch-up; новый mention получает push). Для личных
отображаемых имён (алиасов) сервер хранит только клиентский `box_seal`-blob в
`contact_aliases` с FK на `users` и отдаёт его в `/api/users/me/aliases` и
`/api/sync`; расшифровка и подстановка в список/шапку/сообщения/push — на
устройствах владельца.

## Appearances in Sources

- `raw/session-state-2026-11-30b.md` §Сделано L172-174 — перечень этапов по ботам и коммиты.
- `raw/session-state-2026-11-30b.md` §Остаток L228-240 — root-бот, presence, bot-чаты.
- `raw/readme-2026-11-30.md` §Шифрование L142-144 — `keyId` конверта как id пользователя или бота.

## Related Concepts

- [[api-bot-api](pages/api-bot-api.md)] — контракт, которым внешний бот пользуется.
- [[mod-sdk](pages/mod-sdk.md)] — официальные SDK для авторов ботов.
- [[dec-bot-api-invariants](pages/dec-bot-api-invariants.md)] — почему один поллер, клиентский `id` и «песочница» для файлов.
- [[mod-admin](pages/mod-admin.md)] — бан владельца как способ выключить его ботов.
- [[mod-e2ee](pages/mod-e2ee.md)] — шифрование сообщений и файлов ботов.
- [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)] — почему бот это пользовательская строка и как хранится токен.
- [[flow-bot-message](pages/flow-bot-message.md)] — путь сообщения бота от update до доставки.
- [[dec-bots-are-1-1-only](pages/dec-bots-are-1-1-only.md)] — почему бот не может стать участником группы.

[^1]: raw/session-state-2026-11-30b.md §Сделано L172-174 — "**Боты** — серверная и клиентская часть, bot-чаты 1-1, Bot API, кнопки, callbacks, federated bot chats, E2EE bot files, Python SDK."
[^2]: raw/session-state-2026-11-30b.md §Остаток L228-233 — "Root-бот: `root_bot` / «Root Bot», транзакционная миграция `fastchat_bot:domain`" ... "Коллизии имени отклоняются, имена `root_bot`/`fastchat_bot` зарезервированы, миграция выполняется один раз."
[^3]: raw/session-state-2026-11-30b.md §Остаток L234-235 — "Root-бот: английские ответы, inline-кнопки Create a bot / My bots / Help, локальная обработка callbacks без очереди, контекстный Cancel."
[^4]: raw/session-state-2026-11-30b.md §Остаток L236-238 — "Presence: внешние боты онлайн 5 минут после любого Bot API запроса, `getUpdates` ограничен 2 минутами, root всегда онлайн, offline-переход рассылается через SSE."
[^5]: raw/session-state-2026-11-30b.md §Остаток L239-240 — "Бот-чаты: в шапке `@username`, кнопка звонка скрыта; fallback на display name при пустом username."
[^6]: raw/session-state-2026-11-30b.md §Остаток L210-211 — "Бан ревокирует сессии/push/device keys, закрывает SSE и выключает ботов владельца; повторный вход запрещён."
[^7]: raw/session-state-2026-11-30b.md §Текущая сессия: v3 E2EE L129-130 — "боты не меняют identity повторным `enableE2EE`"
[^8]: raw/session-state-2026-11-30b.md §Сделано L172-174 — "federated bot chats, E2EE bot files"
[^9]: raw/backend-service-bots-2026-11-30.go §ParseBotUsername L74-88 — "_bot" и "len(username) < 6"
[^10]: raw/backend-service-bots-2026-11-30.go §newBotToken L95-102 — "return plain, hashBotToken(plain), plain[:12]"
[^11]: raw/backend-service-bots-2026-11-30.go §GetBotByToken L178-182 — "// A banned owner must not regain Bot API access just because an admin" ... "if owner, ok := s.store.GetUserByID(ctx, bot.OwnerID); !ok || owner.Banned {"
[^12]: raw/bots-profile-2026-12-01.md §Root bot menu L34-42 — "`/mybots` … one inline button per bot … `New token` … `Delete bot` … Owner-facing enable/disable was removed"; §One-time token L26-32 — "replaces the message text with `rootTokenExpiredText`"; §Bot profile and display name L11-24 — "soft-deleted bot … invisible … username is never changed"
[^13]: raw/bots-profile-2026-12-01b.md §Soft-deleted bot L11-22 — "the chat keeps the history but is read-only … `CountBotsByOwner` counts soft-deleted rows too … writes a `bot.deleted` audit entry"
[^14]: raw/hermes-fastchat-readme-2026-12-02.md §E2EE and key backup L91-110 — "E2EE is enabled by default" … "`~/.hermes/fastchat/keys/`" … "`e2ee_key_missing`"; raw/hermes-fastchat-adapter-2026-12-02.py §connect L286-330 — "keys = _load_bot_keys(me.id)" … "client.enable_e2ee"
[^15]: raw/hermes-fastchat-adapter-2026-12-04.py §_send_exec_approval_prompt L805-844 — "inline_keyboard" с `ea:<choice>:<id>`; §_dispatch_callback L873-929 — проверка `chat_id`/`message_id`/offered choice, `resolve_gateway_approval_card`, `answer_callback_query`, `edit_message_text` и возврат typing; §_poll_loop L949-953 — callback_query обрабатывается до message.
[^16]: integrations/hermes-fastchat/adapter.py §FastChatAdapter — `MAX_MESSAGE_LENGTH = 10000`, `_EA_CARD_CAP = MAX_MESSAGE_LENGTH`, `_EA_REASON_BUDGET = 0`, явный `supports_exec_approval_buttons`; §send/`_split_outgoing` — чанки длинных исходящих; integrations/hermes-fastchat/README.md §What works/Limitations — полный текст команды и перезапуск gateway; backend/service/messages.go §MaxMessageLen — 10000.
