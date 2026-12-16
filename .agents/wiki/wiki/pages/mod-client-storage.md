---
title: Client storage (IndexedDB)
category: Modules
summary: Локальное хранилище клиента — база на аккаунт, стор decryptedFiles с LRU, фоновый outbox через Service Worker и зеркало токена.
tags: [module, indexeddb, cache, service-worker, outbox]
sources: [raw/session-state-2026-11-30b.md, raw/readme-2026-11-30.md]
created: 2026-11-30
updated: 2026-12-15
---

# Client storage (IndexedDB)

## Description

Клиент хранит состояние локально: сообщения, файлы и треды — в IndexedDB, одна
база на аккаунт.[^1] Поверх этого лежат два независимых слоя, которые появились
позже и описаны только в журнале работ: кэш расшифрованных файлов и фоновый
outbox Service Worker'а.

## Decrypted file cache

Стор `decryptedFiles` (DB_VERSION 4) хранит расшифрованные вложения с LRU-вытеснением.
Ключ записи включает file key, поэтому смена ключа файла не отдаёт старое
содержимое, а `useDecryptedFileUrl` сначала читает кэш и только потом идёт в
сеть.[^2]

## Background outbox

Service Worker выполняет очередь отправки без открытого окна — через Background
Sync и Periodic Sync. Токен зеркалится в IndexedDB (`backgroundSession.ts`): без
этого SW не смог бы авторизовать запрос. На 401 креды удаляются, а transient
ошибка пробрасывается дальше, чтобы браузер сам запланировал ретрай.[^3]

## Cleanup rules

Кэш живёт не сам по себе: при удалении сообщения расшифрованное вложение
удаляется вместе с ним, а владение blob-URL передаётся строке сообщения —
репозитории освобождают URL при замене или удалении.[^4] При закрытии локального
замка расшифрованный кэш вложений и текстовый кэш очищаются.[^5]

## Resolved debts (2026-12-11)

- Реакции и readBy входят в клиентскую дельту: `GET /api/sync` отдаёт
  `reactionUpdates` (пересчитанные агрегаты, REPLACE по messageId) и
  `readUpdates` (upsert читателей в `readBy`), с тем же keyset-курсором
  `(updated_at, id)` и LWW-гардом против queued-операций outbox. Пропущенное
  офлайн больше не требует живого SSE — догон идёт через дельту.
- Запись «строка + blobs + enqueue» атомарна: `writeOptimisticMessage` /
  `writeOptimisticDelete` коммитят оптимистичную строку, staged-блобы и
  операцию outbox в одной `readwrite`-транзакции; крах между шагами больше
  не оставляет сирот (плюс одноразовая чистка `pendingBlobs` без ссылающихся
  строк при старте за флагом `optimisticOrphanSweep.v1`).

## Shared extraction (2026-12-15)

IndexedDB-репозитории остались веб-адаптером, но их контракты, типы stored-строк
и вся доменная работа с хранилищем перенесены в `@fastchat/shared`: `StoragePort`
и `OptimisticTxPort` (`ports/repositories.ts`, `ports/storage.ts`), фасады
`repositories.ts`, `storage/optimisticWrites.ts` (атомарный send/delete через
`runReadWriteTx`), `sync/messageStateMerges.ts`, `sync/deltaApplier.ts`,
`sync/syncEngine.ts` и `sync/outbox/*`.[^8] Веб-реализация портов — `frontend/src/platform/storage.ts` и
`storageMerges.ts`; браузерные триггеры фонового синка — `syncTriggers.ts`, а
Service Worker подключает минимальный `swRuntime.ts` (storage/files/locks +
no-op notifications), чтобы фоновый outbox не зависел от window-рантайма.[^9]

## Appearances in Sources

- `raw/session-state-2026-11-30b.md` §Остаток L195-202 — background outbox, conflict resolution, decryptedFiles.
- `raw/session-state-2026-11-30b.md` §Текущая сессия: исправление findings L70-77 — техдолг.
- `raw/readme-2026-11-30.md` §PWA L363-367 — база на аккаунт и outbox.

## Related Concepts

- [[flow-offline-sync](pages/flow-offline-sync.md)] — как это хранилище участвует в догоне состояния.
- [[dec-offline-conflict-resolution](pages/dec-offline-conflict-resolution.md)] — правила, по которым чистится очередь.
- [[mod-frontend](pages/mod-frontend.md)] — где живут хуки и репозитории, владеющие этим хранилищем.
- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — локальный замок, который чистит расшифрованный кэш.
- [[mod-e2ee](pages/mod-e2ee.md)] — почему расшифрованное не должно оставаться на диске.

[^1]: raw/readme-2026-11-30.md §PWA L364 — "Сообщения, файлы и треды сохраняются в IndexedDB (одна база на аккаунт)."
[^2]: raw/session-state-2026-11-30b.md §Остаток L201-202 — "Persistent decrypted cache: стор `decryptedFiles` (DB_VERSION 4), LRU, ключ включает file key; `useDecryptedFileUrl` читает кэш до сети."
[^3]: raw/session-state-2026-11-30b.md §Остаток L195-197 — "Background outbox: SW выполняет очередь без окна по Background Sync и Periodic Sync, токен зеркалится в IndexedDB (`backgroundSession.ts`), при 401 креды удаляются, transient ошибка пробрасывается для ретрая браузера."
[^4]: raw/session-state-2026-11-30b.md §Остаток L261-263 — "`clearAllPendingFiles` ревокал этот URL сразу после отправки" ... "владение URL передаётся строке сообщения, репозитории освобождают его при замене/удалении"
[^5]: raw/session-state-2026-11-30b.md §Текущая сессия: v3 E2EE L133-135 — "расшифрованные вложения и текстовый кэш чистятся при блокировке"
[^6]: raw/session-state-2026-11-30b.md §Текущая сессия: исправление findings L72-73 — "Important: реакции/readBy в клиентском delta-sync"
[^7]: raw/session-state-2026-11-30b.md §Текущая сессия: исправление findings L74 — "общая IDB-транзакция «строка + blobs + enqueue»"
[^8]: packages/shared/src/ports/repositories.ts; packages/shared/src/ports/storage.ts; packages/shared/src/repositories.ts; packages/shared/src/storage/optimisticWrites.ts; packages/shared/src/sync/ — контракты, фасады и вынесенная доменная логика хранилища/синка.
[^9]: frontend/src/platform/storage.ts; frontend/src/platform/storageMerges.ts; frontend/src/platform/syncTriggers.ts; frontend/src/platform/swRuntime.ts — веб-адаптеры портов и триггеры.
