---
title: Bots (root bot and external bots)
category: Modules
summary: Бот-платформа fast_chat — root-бот с миграцией имени, bot-чаты 1-1, presence по Bot API, E2EE-вложения и федеративные бот-чаты.
tags: [module, bots, bot-api, root-bot, federation]
sources: [raw/session-state-2026-11-30b.md, raw/readme-2026-11-30.md, raw/backend-service-bots-2026-11-30.go]
created: 2026-11-30
updated: 2026-11-30
---

# Bots (root bot and external bots)

## Description

Боты — полноценная подсистема, а не надстройка: серверная и клиентская части,
bot-чаты 1-1, Bot API, inline-кнопки и callbacks, федеративные бот-чаты,
E2EE-вложения и Python SDK.[^1] В README боты не описаны вообще — единственное
упоминание там косвенное (`keyId` конверта может быть id бота), поэтому эта
страница опирается на `docs/SESSION-STATE.md`.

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

## Presence

Внешний бот считается онлайн 5 минут после любого запроса к Bot API;
`getUpdates` ограничен 2 минутами; root-бот онлайн всегда, а переход в offline
рассылается через SSE.[^4] Это даёт клиентам живую метку присутствия без
отдельного heartbeat-протокола для ботов.

## Bot chats

Bot-чаты — это чаты 1-1 с ботом: в шапке показывается `@username`, кнопка звонка
скрыта, а при пустом username используется display name.[^5] Бан владельца
выключает его ботов.[^6]

## Identity and E2EE

Бот не может сменить identity повторным `enableE2EE` — это защита от подмены
личности при повторной инициализации шифрования.[^7] E2EE-файлы ботов входят в
общую v3-схему: ключ файла едет внутри зашифрованного сообщения, поэтому
федеративные бот-чаты тоже обходятся без plaintext-канала.[^8]

## Lifecycle and limits

Имя бота обязано заканчиваться на `_bot` (6–32 символа, без `__`), имя root-бота
и его legacy-алиас зарезервированы, на владельца — не больше 20 ботов.[^9]
Пользовательская и ботовая строки создаются одной транзакцией, а plaintext-токен
возвращается один раз: в базе лежат только SHA-256 хеш и 12-символьный префикс.[^10]
Бан владельца закрывает боту доступ к Bot API, даже если админ включит бота
обратно.[^11]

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
