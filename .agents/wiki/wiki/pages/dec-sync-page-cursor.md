---
title: Decision: keyset-paged sync deltas
category: Decisions
summary: Почему дельта синхронизации режется на страницы по (updated_at, id), треды и tombstone'ы идут отдельными списками, а ошибка страницы не превращается в пустой ответ.
tags: [decision, sync, pagination, sqlite, offline]
sources: [raw/backend-store-sync-2026-11-30.go, raw/readme-2026-11-30.md]
created: 2026-11-30
updated: 2026-12-12
---

# Decision: keyset-paged sync deltas

**Status:** implemented.
**Type:** reconstructed из `backend/store/sync.go`.

## Context

Клиент может вернуться после долгого офлайна, и «все изменения с момента X» —
это потенциально неограниченный ответ. Отдавать его одним куском нельзя ни по
памяти сервера, ни по памяти браузера; кроме того, клиент должен уметь
остановиться и продолжить, не теряя и не дублируя строки.

## Decision

**Курсор — ключ строки, а не offset.** Каждый список сортируется по
`(updated_at, id)` и режется `LIMIT`; клиент продолжает строго после
`(nextSince, nextID)`. Так страница режется на возобновляемой границе, и строки
с одинаковым timestamp не теряются и не повторяются.[^1] Курсор сравнивается
одним row-value `(updated_at, id) > (?, ?)`: записанный как `OR` он не давал
планировщику диапазона по индексу.[^13]

**Порядок чтения задан индексом явно.** Тот же запрос обслуживает федеративный
catch-up, поэтому страница читается через `INDEXED BY idx_messages_updated`
(`messages(updated_at, id, chat_id, thread_id)`, миграция 00010). Без подсказки
планировщик выбирает чат-первый индекс и на каждой странице сортирует всё
оставшееся: полная история — 281 страница за 50 с; с индексом — 0,9 с, тонкая
дельта 2–3 мс. Условие «у каждого списка дельты есть индекс под курсор» теперь
имеет и обратную силу: индекс назван в запросе, и тест планов это фиксирует.[^14]

**Размер страницы — 500.** Клиент и федеративный catch-up крутят цикл по
`NextSince`, пока хоть один список полон, поэтому большой бэклог приезжает
ограниченными страницами. Накладка на границе курсора безвредна: применение
дельты идемпотентно (upsert по id).[^2]

**Треды — отдельный список.** Сообщения тредов намеренно исключены из дельты
чата: клиент держит их в отдельном хранилище, а приложение дельты пишет всё
полученное в чат-стор — иначе каждое сообщение треда дублировалось бы в ленту
чата.[^3]

**Tombstone'ы — отдельные списки.** Удалённые сообщения и удалённые чаты едут
своими страницами со своими курсорами `(deleted_at, message_id)` и
`(deleted_at, chat_id)`.[^4] Так офлайн-клиент узнаёт и об удалении сообщения, и
о том, что группа, в которой он состоял, удалена.[^5]

**Файлы едут вместе со страницей, и их ошибка валит страницу.** Доставить
сообщения без вложений и сдвинуть курсор — значит спрятать файлы до следующего
редактирования, поэтому ошибка получения файлов не глотается.[^6]

**Ошибка запроса не превращается в пустую страницу.** Пустая страница для
вызывающего неотличима от «история кончилась», и он мог бы выбросить свой
кэш; поэтому ошибки возвращаются, а не логируются.[^7]

**Курсор нормализуется в UTC перед сравнением.** Хранимые timestamp'ы — текст с
смещением, и курсор с ненулевым смещением сравнивался бы по цифрам циферблата,
а не по мгновению.[^8]

## Реакции и read-статусы

Реакции и read/delivery-статусы теперь тоже входят в клиентскую дельту, но
отдельными списками: `reactionUpdates` (пересчитанные агрегаты по messageId,
authoritative REPLACE без tombstone'ов) и `readUpdates` (upsert читателей).
Оба списка листаются keyset-курсорами и участвуют в общем `nextSince`/`nextSinceID`
страницы `/api/sync`; реакции также прикрепляются к сообщениям, попавшим в
страницу.[^11][^12] Это позволяет офлайн-клиенту догнать изменения старых
сообщений без их повторной загрузки.

## Consequences

- Любой новый список дельты должен иметь индекс под свой курсор, иначе страница
  превращается в скан; дельта сообщений называет такой индекс явно.[^9][^14]
- Клиент обязан применять дельту идемпотентно: накладка на границе курсора —
  штатное поведение, а не ошибка.
- Новые социальные изменения (реакции/readBy и т.п.) кладутся в собственный
  список дельты, а не смешиваются с чат-лентой или тред-стором.[^10]

## Evidence

- `raw/backend-store-sync-2026-11-30.go` L10-35 — размер страницы, курсор, порядок.
- `raw/backend-store-sync-2026-11-30.go` L97-132 — разделение чата и тредов.
- `raw/backend-store-sync-2026-11-30.go` L134-213 — tombstone-страницы.
- `raw/readme-2026-11-30.md` §PWA L369-378 — клиентский контракт дельты.

## Related Concepts

- [[mod-store](pages/mod-store.md)] — индексы и схема, на которых держатся страницы.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — как клиент применяет эти страницы.
- [[dec-offline-conflict-resolution](pages/dec-offline-conflict-resolution.md)] — что клиент делает с tombstone'ами.
- [[api-rest-conventions](pages/api-rest-conventions.md)] — общие конвенции пагинации и ошибок `/api/*`.

[^1]: raw/backend-store-sync-2026-11-30.go §messagesChangedSince L26-35 — "Rows are ordered by the cursor (updated_at, id) so LIMIT cuts at a" ... "never sees a row twice nor skips one"
[^2]: raw/backend-store-sync-2026-11-30.go §DefaultSyncPageLimit L10-15 — "DefaultSyncPageLimit bounds one sync-delta page per list." ... "idempotent (upsert by id), so the"
[^3]: raw/backend-store-sync-2026-11-30.go §MessagesChangedSince L97-105 — "Thread messages are deliberately excluded" ... "would duplicate a thread"
[^4]: raw/backend-store-sync-2026-11-30.go §DeletedMessagesSince L134-143 — "DeletedMessagesSince returns a page of tombstones for messages removed" ... "(deleted_at, message_id)."
[^5]: raw/backend-store-sync-2026-11-30.go §DeletedChatsSince L176-186 — "tombstones for chats (visible to a" ... "was removed."
[^6]: raw/backend-store-sync-2026-11-30.go §messagesChangedSince L76-82 — "GetMessageFilesBatch fans out in bounded chunks." ... "hide the attachments until the next edit."
[^7]: raw/backend-store-sync-2026-11-30.go §messagesChangedSince L32-35 — "Failures are" ... "wrongly discard its cache."
[^8]: raw/backend-store-sync-2026-11-30.go §messagesChangedSince L53-56 — "a cursor carrying a non-zero offset" ... "comparison is over the instant."
[^9]: raw/backend-store-migrations-2026-11-30.go §createIndexes L123-127 — "Sync delta queries scan messages and tombstones by chat_id" ... "idx_deleted_chats_user_time"
[^10]: raw/session-state-2026-11-30b.md §Текущая сессия: исправление findings L72-73 — "Important: реакции/readBy в клиентском delta-sync"
[^11]: raw/backend-service-sync-2026-11-30.go §attachReactions L135-136 — "s.attachReactions(ctx, messages, userID)" и "s.attachReactions(ctx, threadMessages, userID)"
[^12]: raw/backend-store-reactions-2026-11-30.go §ReactionsChangedSince L103-105 — "ReactionsChangedSince returns a page of live reactions on messages of the" и "for the federation catch-up"

[^13]: backend/store/sync.go §messagesChangedSince L70-76 — "The cursor is compared as one row value." ... "cannot turn it into a single range on (chat_id, updated_at)."
[^14]: backend/store/sync.go §messagesChangedSince L77-90 — "The index is named on purpose." ... "340ms for one page and a quadratic full-history sync (50s for 281 pages)"; backend/store/migrations/00010_messages_cursor_index.go; backend/store/query_plan_test.go §TestMessageDeltaReadsThroughTheCursorIndex.
