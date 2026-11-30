---
title: Decision: tombstones win over queued local operations
category: Decisions
summary: Почему удаление на сервере отменяет локальные операции в очереди, как чистятся tombstone'ы и какие случаи считаются «не failed».
tags: [decision, offline, tombstones, conflict-resolution]
sources: [raw/session-state-2026-11-30b.md]
created: 2026-11-30
updated: 2026-11-30
---

# Decision: tombstones win over queued local operations

**Status:** implemented.
**Type:** reconstructed (журнал работ, явного ADR нет).

## Context

Клиент умеет работать офлайн: правки, реакции и закрепления складываются в очередь
и проигрываются при восстановлении связи. Если сообщение за это время удалили на
сервере, наивный реплей «воскресил» бы контент: очередь применила бы правку к
удалённой строке или создала бы реакцию на несуществующее сообщение.

## Decision

Удаление (tombstone) имеет приоритет над локальными операциями:

- tombstone удаляет queued edit/reaction/pin и staged blobs — всё, что относится к
  удалённому объекту;[^1]
- 404 на edit убирает операцию, локальную строку и её blobs;[^2]
- tombstone работает и в тредах, а не только в основном чате;[^3]
- `unauthorized` не помечает операцию `failed`: это временное состояние, иначе
  пользователь потерял бы правку из-за истёкшего токена.[^4]

## Chat tombstones

Для чатов семантика разная. Приватный чат скрывается только у текущего
пользователя через `deleted_chats`, а группа удаляется владельцем для всех.
Повторное открытие чата или новое сообщение снимает tombstone; повторное
добавление в группу и пересоздание «Избранного» тоже чистят старый tombstone, а
«Избранное» удалить нельзя.[^5]

## Consequences

- **Регрессия, которую это правило уже ловило.** Старый tombstone мог скрыть чат
  навсегда: после повторного добавления в группу или пересоздания «Избранного»
  чат оставался скрытым. Исправлено очисткой tombstone'а в этих путях.[^6]
- **Порядок операций важен.** Помимо tombstone, приходится соблюдать порядок
  «tombstone/чаты» в `Sync` и очищать staged blob'ы до revoke.[^7]
- **Остаточный разрыв.** Реакции и readBy ещё не входят в клиентский delta-sync,
  поэтому tombstone для них приходит только по SSE — офлайн-клиент может не
  узнать об удалении до следующей полной сверки.[^8]

## Evidence

- `raw/session-state-2026-11-30b.md` §Остаток L198-200 — conflict resolution.
- `raw/session-state-2026-11-30b.md` §Очередь от 2026-11-25 L278-283 — семантика tombstone для чатов.
- `raw/session-state-2026-11-30b.md` §Текущая сессия: исправление findings L72-73 — отложенный delta-sync для реакций/readBy.

## Related Concepts

- [[flow-offline-sync](pages/flow-offline-sync.md)] — сквозной путь, в котором действует это правило.
- [[mod-client-storage](pages/mod-client-storage.md)] — очередь, blobs и кэш, которые чистятся.
- [[mod-frontend](pages/mod-frontend.md)] — клиентские репозитории, реализующие очистку.

[^1]: raw/session-state-2026-11-30b.md §Остаток L198-199 — "Conflict resolution: tombstone удаляет queued edit/reaction/pin и staged blobs"
[^2]: raw/session-state-2026-11-30b.md §Остаток L199 — "404 на edit убирает op/локальную строку/блобы"
[^3]: raw/session-state-2026-11-30b.md §Текущая сессия: исправление findings L44-45 — "C3 tombstone в тредах"
[^4]: raw/session-state-2026-11-30b.md §Остаток L199-200 — "unauthorized больше не помечает операцию failed."
[^5]: raw/session-state-2026-11-30b.md §Очередь от 2026-11-25 L278-283 — "приватный чат скрывается только у текущего пользователя через `deleted_chats`; повторное открытие чата или новое сообщение снимает tombstone" ... "«Избранное» не удаляется."
[^6]: raw/session-state-2026-11-30b.md §Очередь от 2026-11-25 L299-301 — "исправлены повторное добавление в группу/пересоздание «Избранного» (старый tombstone скрывал чат навсегда)"
[^7]: raw/session-state-2026-11-30b.md §Очередь от 2026-11-25 L301-304 — "порядок tombstone/чатов в `Sync`, iOS-путь копирования изображения, очистка staged blob'ов и порядок revoke в tombstone-путях"
[^8]: raw/session-state-2026-11-30b.md §Текущая сессия: исправление findings L72-73 — "Important: реакции/readBy в клиентском delta-sync"
