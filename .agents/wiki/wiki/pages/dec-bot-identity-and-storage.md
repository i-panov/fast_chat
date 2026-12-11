---
title: Decision: bot identity and token storage
category: Decisions
summary: Почему бот — это пользовательская строка плюс профиль, токен хранится хешем с префиксом, а имя необратимо и квота ограничена двадцатью.
tags: [decision, bots, security, identity, tokens]
sources: [raw/backend-service-bots-2026-11-30.go]
created: 2026-11-30
updated: 2026-12-06
---

# Decision: bot identity and token storage

**Status:** implemented.
**Type:** reconstructed из `backend/service/bots.go`.

## Context

Боту нужны идентичность в чатах, вход в Bot API и отображаемое имя. Проще всего
было бы завести отдельную таблицу ботов и ходить в неё, но тогда каждый чат,
сообщение и federated-запрос должны были бы знать про двух видов участников.

## Decision

**Бот — это пользователь плюс профиль.** При создании пишутся две строки: `users`
с `IsBot: true` и id `username:domain`, и `bots` с владельцем, режимом шифрования,
хешем токена и флагом активности.[^1] Email синтетический —
`bot+<userID>@bots.local` — чтобы пользовательские инварианты (уникальность,
поиск, участие в чатах) работали без отдельной ветки кода.[^2]

**Токен не хранится в открытом виде.** Генерируются 32 случайных байта,
публичная часть — `fcb_` + base64url, а в базе лежат SHA-256 хеш и 12-символьный
префикс; plaintext возвращается один раз при создании.[^3] Аутентификация ищет
бота по хешу токена.[^4]

**Username необратим, display name — нет.** Username обязан заканчиваться на
`_bot`, быть от 6 до 32 символов, без `__` и без завершающего `_`.[^5] Имена
root-бота и его legacy алиаса зарезервированы.[^6] Поскольку id включает имя,
смена username равносильна смене идентичности, поэтому она не предусмотрена.
Отображаемое имя (1..64 руны) отделено от username: владелец меняет его в профиле,
а бот — методом `setDisplayName` при подключении.[^11]

**Токен один, ротация отзывает старый.** `RotateBotToken` перезаписывает хеш:
прежний токен сразу перестаёт работать, нового «второго» токена не существует.
Это и есть отзыв скомпрометированного токена.

**Удаление — soft delete.** `Bot.DeletedAt` скрывает бота из списка, поиска и
Bot API, но строки `users`, `chats` и `messages` остаются: история в чате
сохраняется, а username удалённого бота не переиспользуется.[^11] Чат удалённого
бота остаётся доступным только для чтения: отправка сообщений и нажатия кнопок
получают 403, удаление пишется в audit, а квота считает удалённых.[^12]

**Квота — 20 ботов на владельца.**[^7] Ограничение проверяется до создания, вместе
с занятостью имени.[^8]

**Создание атомарно.** Пользовательская и ботовая строки пишутся одной
транзакцией: сбой между вставками не должен оставить «ботовидную» строку
пользователя, которая навсегда займёт имя. Конфликт уникальности превращается в
«username taken», а прочие ошибки (БД, CSPRNG) возвращаются как есть, чтобы
пользователь не менял имя из-за сбоя.[^9]

**Бан владельца закрывает доступ.** `GetBotByToken` проверяет не только
активность бота, но и то, что владелец существует и не забанен: иначе админ,
включивший бота обратно, вернул бы забаненному аккаунту Bot API.[^10]

## Consequences

- Токен нельзя восстановить — только ротировать; потеря означает перевыпуск.
- Боты видны в поиске и списках чатов как обычные пользователи (с `is_bot`),
  поэтому клиентам не нужен отдельный рендер участника.
- Имя бота — постоянная часть идентификатора: `username:domain` попадает в
  сообщения и федеративные запросы, как у людей.
- Квота и резерв имён защищают от сквоттинга «ботоподобных» имён.

## Evidence

- `raw/backend-service-bots-2026-11-30.go` L114-166 — создание бота.
- `raw/backend-service-bots-2026-11-30.go` L90-102 — генерация и хеширование токена.
- `raw/backend-service-bots-2026-11-30.go` L169-184 — проверки при аутентификации.

## Related Concepts

- [[mod-bots](pages/mod-bots.md)] — платформа целиком: presence, bot-чаты, root-бот.
- [[api-bot-api](pages/api-bot-api.md)] — как токен используется в запросах.
- [[flow-bot-message](pages/flow-bot-message.md)] — что происходит после аутентификации.
- [[dec-user-id-scheme](pages/dec-user-id-scheme.md)] — почему id — `username:domain` и когда переходим на UUID.
- [[dec-bots-are-1-1-only](pages/dec-bots-are-1-1-only.md)] — следствие «бот — пользовательская строка» для членства.
- [[dec-bot-api-invariants](pages/dec-bot-api-invariants.md)] — токен как единственный креденшел с точки зрения API.

[^1]: raw/backend-service-bots-2026-11-30.go §CreateBot L150-157 — "bot := &model.Bot{" ... "if err := s.store.CreateBotAccount(ctx, user, bot); err != nil {"
[^2]: raw/backend-service-bots-2026-11-30.go §CreateBot L141-148 — "s.ServerDomain()" и "IsBot"
[^3]: raw/backend-service-bots-2026-11-30.go §newBotToken L95-102 — "fcb_" и "plain[:12]"
[^4]: raw/backend-service-bots-2026-11-30.go §GetBotByToken L169-171 — "bot, ok := s.store.GetBotByTokenHash(ctx, hashBotToken(token))"
[^5]: raw/backend-service-bots-2026-11-30.go §ParseBotUsername L74-88 — "_bot" и "len(username) < 6"
[^6]: raw/backend-service-bots-2026-11-30.go §CreateBot L122-124 — "if username == MasterBotUsername || username == legacyMasterBotUsername {"
[^7]: raw/backend-service-bots-2026-11-30.go §MaxBotsPerOwner L37-38 — "// MaxBotsPerOwner bounds how many bot identities one account can create." ... "const MaxBotsPerOwner = 20"
[^8]: raw/backend-service-bots-2026-11-30.go §CreateBot L128-133 — "CountBotsByOwner" и "MaxBotsPerOwner"
[^9]: raw/backend-service-bots-2026-11-30.go §CreateBot L155-164 — "One transaction: a failure between the two inserts must not leave a" ... "return nil, err"
[^10]: raw/backend-service-bots-2026-11-30.go §GetBotByToken L178-182 — "// A banned owner must not regain Bot API access just because an admin" ... "if owner, ok := s.store.GetUserByID(ctx, bot.OwnerID); !ok || owner.Banned {"
[^11]: raw/bots-profile-2026-12-01.md §Bot profile and display name L11-24 — "`setDisplayName` … 1..64 runes … the username is never changed"; "soft-deleted bot … invisible to `GetBot`…"; §One-time token L26-32 — "replaces the message text"
[^12]: raw/bots-profile-2026-12-01b.md §Soft-deleted bot L11-22 — "read-only … `CountBotsByOwner` counts soft-deleted rows … `bot.deleted` audit entry"
