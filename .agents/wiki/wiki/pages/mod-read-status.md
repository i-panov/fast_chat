---
title: Read and delivery statuses
category: Modules
summary: Статусы сообщений — delivered и read с приоритетом read, bulk-upsert пачками, отчёты для отправителя, проверка владения сообщением перед отметкой и дельта readUpdates в /api/sync.
tags: [module, read-status, receipts, store]
sources: [raw/backend-store-read-statuses-2026-11-30.go, raw/session-state-2026-11-30b.md]
created: 2026-11-30
updated: 2026-12-25
---

# Read and delivery statuses

## Description

Статус сообщения для конкретного пользователя — одна строка
`(message_id, user_id)` со значением `read` или `delivered`. Запись идёт
upsert'ом, поэтому переход `delivered → read` не создаёт вторую строку.[^1]

## Priority: read wins

`MarkMessagesDelivered` использует upsert с условным обновлением: если строка
уже в статусе `read`, она остаётся `read` и время прочтения не перетирается;
иначе ставится `delivered`.[^2] Обратный переход невозможен — `read` выше
`delivered` по смыслу, и откат статуса вниз был бы ложью для отправителя.

## Bulk writes

Обе отметки пишут пачками по 2000 строк: одна строка связывает четыре колонки, и
такая пачка остаётся далеко ниже лимита переменных драйвера.[^3]

`MarkMessagesReadAt` принимает явное мгновение, потому что уведомление о
прочтении уходит авторам отдельно от записи в БД: время в событии и в строке
должно совпадать.[^4]

## Sender-facing views

- **Read receipts:** `GetMessageReadStatusesForSender` отдаёт список тех, кто
  прочитал, только по сообщениям самого отправителя и без него самого в
  списке.[^5]
- **Delivery status:** `GetMessageDeliveryStatuses` сводит статусы получателей к
  одному на сообщение — `sent` по умолчанию, `delivered` если кто-то доставил,
  `read` если кто-то прочитал.[^6]
- Перед отметкой прочтения сервер проверяет, что сообщение принадлежит чату, а не
  только существует: `GetMessagesByIDs` фильтрует по `chat_id`.[^7]

## Client delta

Клиентский `/api/sync` отдаёт изменения read/delivery-статусов отдельным
списком `readUpdates`: `ReadStatusesChangedSince` листает строки по keyset-
курсору `(read_at, message_id, user_id)`, а ответ несёт
`(messageId, chatId, userId, status, readAt)`. Shared `deltaApplier` вливает их
в `readBy` сообщений, поэтому офлайн-клиент догоняет и прочтения, а не только
SSE-события.[^8]

## Appearances in Sources

- `raw/backend-store-read-statuses-2026-11-30.go` L22-100 — upsert и приоритет.
- `raw/backend-store-read-statuses-2026-11-30.go` L102-255 — отчёты для отправителя.
- `raw/session-state-2026-11-30b.md` §Текущая сессия: исправление findings L72-73 — отложенный delta-sync.

## Related Concepts

- [[mod-reactions](pages/mod-reactions.md)] — реакции с такой же отдельной дельтой в `/api/sync`.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — какие списки дельта отдаёт и чего в них нет.
- [[mod-store](pages/mod-store.md)] — таблицы и индексы статусов.

[^1]: raw/backend-store-read-statuses-2026-11-30.go §MarkMessagesRead L26-29 — "Uses upsert to" ... "return s.MarkMessagesReadAt(ctx, messageIDs, userID, time.Now().UTC())"
[^2]: raw/backend-store-read-statuses-2026-11-30.go §MarkMessagesDelivered L66-67 — "MarkMessagesDelivered marks messages as delivered for a user." и "read is higher priority than delivered"
[^3]: raw/backend-store-read-statuses-2026-11-30.go §readStatusBulkChunk L22-24 — "readStatusBulkChunk bounds one bulk upsert." ... "far below the driver's variable ceiling."
[^4]: raw/backend-store-read-statuses-2026-11-30.go §MarkMessagesReadAt L32-34 — "MarkMessagesReadAt is MarkMessagesRead with an explicit instant, so the" ... "holds."
[^5]: raw/backend-store-read-statuses-2026-11-30.go §GetMessageReadStatusesForSender L131-133 — "returns the list of user IDs who read" ... "Returns map[messageID][]userID."
[^6]: raw/backend-store-read-statuses-2026-11-30.go §GetMessageDeliveryStatuses L186-191 — "For each message, returns the highest status achieved" ... "Returns map[messageID]status."
[^7]: raw/backend-store-read-statuses-2026-11-30.go §GetMessagesByIDs L257-259 — "returns messages by their IDs filtered by chat ID." ... "before marking as read."
[^8]: backend/store/read_statuses.go §ReadStatusesChangedSince; backend/service/sync.go §buildReadUpdates; packages/shared/src/sync/deltaApplier.ts §applyReadUpdates.
