---
title: Reactions
category: Modules
summary: Реакции на сообщения — идемпотентная запись, last-write-wins по timestamp с tombstone'ами, дельта для федерации и клиентского /api/sync, агрегаты Count/Me для ленты.
tags: [module, reactions, store, last-write-wins, federation]
sources: [raw/backend-store-reactions-2026-11-30.go, raw/backend-service-reactions-2026-11-30.go, raw/backend-service-sync-2026-11-30.go]
created: 2026-11-30
updated: 2026-12-25
---

# Reactions

## Description

Реакция — это строка `(message_id, user_id, emoji)` с составным первичным
ключом, поэтому повторный клик по тому же эмодзи ничего не меняет: вставка идёт
с `ON CONFLICT DO NOTHING`.[^1] Для ленты реакции агрегируются в
`ReactionSummary{Emoji, Count, Me}`, где `Me` выставляется для зрителя.[^2]

## Write rules: last-write-wins with tombstones

Добавление и удаление принимают явный момент времени, а не «сейчас». Это нужно
федерации: запоздавший ретрай не должен воскресить реакцию, которую уже убрали.

- `AddMessageReactionAt` сначала смотрит tombstone: если удаление произошло
  позже добавляемого мгновения, добавление игнорируется; иначе tombstone
  снимается и строка вставляется.[^3]
- `RemoveMessageReactionAt` зеркально игнорирует удаление, которое старше самой
  реакции, удаляет строку и пишет/обновляет tombstone в `reaction_deletions`.[^4]

Tombstone'ы живут дольше самого медленного курсора catch-up и чистятся по
возрасту; месяц — заведомо больше бюджета ретраев.[^5]

## Delta for federation

Для сервер-серверного догона есть две страницы с составным keyset-курсором:

- `ReactionsChangedSince` — живые реакции, курсор `(created_at, message_id,
  user_id, emoji)`;[^6]
- `ReactionDeletionsSince` — tombstone'ы, курсор `(removed_at, message_id,
  user_id, emoji)`.[^7]

Курсор упаковывается в строку `messageID|userID|emoji`, чтобы между страницами
передавать три поля через один параметр.[^8]

## Aggregates and delivery to clients

`GetReactionsForMessages` собирает агрегаты пачками по 500 id, чтобы не упираться
в лимит переменных драйвера,[^9] а `GetMessageReactionRows` отдаёт сырые строки
одного сообщения — сервис строит из них SSE-пейлоад для каждого участника без
запроса на участника.[^10]

Клиентский `/api/sync` отдаёт реакции двумя путями: агрегаты прикрепляются к
сообщениям, попавшим в страницу,[^11] а изменения по уже существующим
сообщениям приходят отдельным списком `reactionUpdates` — пересчитанные
агрегаты `(message_id, chat_id, reactions, updatedAt)` по курсору
`ReactionAggregatesChangedSince`. Это authoritative REPLACE без tombstone'ов:
полное удаление реакций приходит пустым массивом, а `Me` пересчитывается для
зрителя. Shared `deltaApplier` применяет `reactionUpdates` к локальным
сообщениям, поэтому офлайн-клиент догоняет реакции на старые сообщения.[^12]

## Appearances in Sources

- `raw/backend-store-reactions-2026-11-30.go` L15-101 — запись и tombstone'ы.
- `raw/backend-store-reactions-2026-11-30.go` L103-213 — страницы дельты и курсор.
- `raw/backend-service-reactions-2026-11-30.go` L149-165 — `attachReactions`.

## Blocks

Реакция — такой же канал контакта, как сообщение: для приватной пары
`ensureNotBlocked` проверяется и в локальном переключателе, и в приёме
федеративной реакции. Заблокированная пара не обменивается реакциями, а
relay-форма получает `ErrUserBlocked` и не ретраится (это permanent для
catch-up).[^9]

## Related Concepts

- [[mod-read-status](pages/mod-read-status.md)] — вторая «социальная» подсистема, которая тоже отдаёт отдельную дельту в `/api/sync`.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — общая схема страниц и курсоров.
- [[mod-store](pages/mod-store.md)] — слой, где живут эти таблицы и индексы.

[^1]: raw/backend-store-reactions-2026-11-30.go §AddMessageReaction L15-18 — "AddMessageReaction is idempotent: the composite primary key makes a" ... "return s.AddMessageReactionAt(ctx, messageID, userID, emoji, time.Now().UTC())"
[^2]: raw/backend-store-reactions-2026-11-30.go §GetReactionsForMessages L249-267 — "for _, row := range rows {" ... "Me:    row.UserID == viewerID,"
[^3]: raw/backend-store-reactions-2026-11-30.go §AddMessageReactionAt L21-40 — "applies an add at the given instant. A stale" и "cannot resurrect a reaction the user already removed."
[^4]: raw/backend-store-reactions-2026-11-30.go §RemoveMessageReactionAt L58-99 — "RemoveMessageReactionAt applies a removal at the given instant. A stale" и "removal (older than the reaction it targets) is ignored, mirroring"
[^5]: raw/backend-store-reactions-2026-11-30.go §PruneReactionDeletions L193-198 — "They only need to outlive" ... "result.RowsAffected, result.Error"
[^6]: raw/backend-store-reactions-2026-11-30.go §ReactionsChangedSince L103-105 — "ReactionsChangedSince returns a page of live reactions on messages of the" ... "(created_at, message_id|user_id|emoji)."
[^7]: raw/backend-store-reactions-2026-11-30.go §ReactionDeletionsSince L148-151 — "ReactionDeletionsSince returns the reaction tombstones of the given chats" ... "(removed_at, message_id|user_id|emoji)."
[^8]: raw/backend-store-reactions-2026-11-30.go §reactionCursorID [synthesis] L201-213 — курсор кодируется строкой `messageID|userID|emoji` и разбирается обратно в три части
[^9]: raw/backend-store-reactions-2026-11-30.go §GetReactionsForMessages L239-240 — "for start := 0; start < len(messageIDs); start += 500 {" ... "end := min(start+500, len(messageIDs))"
[^10]: raw/backend-store-reactions-2026-11-30.go §GetMessageReactionRows L215-223 — "returns the raw rows of one message" и "GetMessageReactionRows"
[^11]: raw/backend-service-sync-2026-11-30.go §attachReactions L135-136 — "s.attachReactions(ctx, messages, userID)" ... "s.attachReactions(ctx, threadMessages, userID)"

[^12]: backend/service/sync.go §buildReactionUpdates; backend/store/reactions.go §ReactionAggregatesChangedSince; packages/shared/src/sync/deltaApplier.ts §applyReactionUpdates.

[^9]: backend/service/reactions.go §toggleReaction/ApplyFederatedReaction — "A reaction is a way to reach the other side"; backend/service/block_channels_test.go §TestBlockSilencesReactions.
