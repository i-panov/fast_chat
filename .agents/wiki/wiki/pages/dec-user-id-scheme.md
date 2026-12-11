---
title: Decision: user identity scheme (username:domain vs UUID + server)
category: Decisions
summary: Почему id пользователя — `username:domain`, чем это хрупко (смена ника и домена) и при каких условиях переходим на UUID + отдельное поле server.
tags: [decision, identity, federation, users, migration]
sources: [raw/user-id-scheme-2026-12-01.md]
created: 2026-12-01
updated: 2026-12-06
---

# Decision: user identity scheme

**Status:** accepted for now; UUID migration deferred.
**Type:** reconstructed из `store/users.go` и федеративного слоя.

## Context

Федеративному чату нужен идентификатор, по которому можно понять, на каком
сервере живёт пользователь, и который нельзя подделать чужому пиру. Сейчас id —
это `username:domain`: ник и домен одновременно.[^1]

Такой id попадает во все таблицы (`messages.from_id`, `chat_members`, `bots`,
`files`, `sessions`, `blocks`, `read_statuses`, `reactions`, `threads`, `push`,
`devices`), поэтому смена ника или домена — это миграция всех ссылок, а не
изменение одного поля. Переименование root-бота, где id менялся в 18 таблицах,
показывает масштаб.[^2]

## Decision

Оставляем `username:domain` до появления продуктовой необходимости в смене ника
или домена.

- **Username неизменяем** (у людей смены ника нет; у ботов — зафиксировано в
  [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)]).
- **Домен фиксируется при установке**; смена домена считается миграцией.
- **Принадлежность проверяется суффиксом**: `UserIDBelongsToServer` и проверка
  `FromID` в федеративном пути не дают пиру писать от имени чужого домена.[^3]

## Options

**A. Оставить как есть.** Дешево, совместимо с Matrix/ActivityPub; ник и домен
фактически заморожены.

**B. UUID + `users.server`.** Стабильный id, ник и домен — атрибуты; федерация
передаёт `{id, server}` и проверяет, что `server` совпадает с аутентифицированным
пиром. Снимает ограничения, но требует миграции всех таблиц, API, SDK и e2e и
явного механизма смены домена с уведомлением пиров.

**C. `public_id` рядом со старым id.** Новые ссылки — по UUID, старые строки
сохраняют составной id. Нет big-bang миграции, но две идентичности сосуществуют,
а старые строки всё равно не переименовать.

## Transition criteria

Переходим на B, если выполняется хотя бы одно:

1. пользователи должны менять username;
2. инстанс должен менять публичный домен;
3. id не должен раскрывать ник/домен (приватность).

До этого действует A с зафиксированными ограничениями.

## Consequences

- Смена домена — это миграция всех локальных id и координация с пирами, а не
  правка конфига.
- Смена ника человека невозможна без переписывания истории ссылок.
- Зато принадлежность пользователя проверяется без реестра и дополнительных
  полей, а отладка и логи читаемы.

## Related Concepts

- [[api-federation-protocol](pages/api-federation-protocol.md)] — как id ходят между серверами.
- [[mod-backend](pages/mod-backend.md)] — слой, в котором живут идентификаторы.
- [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)] — почему username бота неизменяем.
- [[mod-sdk](pages/mod-sdk.md)] — клиенты, которые видят `user.id`.
- [[mod-chat-domain](pages/mod-chat-domain.md)] — проверка `nick:domain` при добавлении в чат.

[^1]: raw/user-id-scheme-2026-12-01.md §Current shape L9-17 — "A user id is `username + \":\" + serverDomain`… The same string is the primary key everywhere"
[^2]: raw/user-id-scheme-2026-12-01.md §Current shape L22-25 — "The root-bot rename migration … rewrote the id in 18 tables in one transaction"
[^3]: raw/user-id-scheme-2026-12-01.md §Current shape L18-21 — "`UserIDBelongsToServer` … a peer may only author messages whose id ends with the peer's domain"
