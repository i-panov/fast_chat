---
title: Shared core (@fastchat/shared)
category: Modules
summary: Платформенно-нейтральная библиотека для веба и будущего React Native клиента — API-клиент, типы, утилиты, крипто-протокол, ключи, message/file pipeline, storage/repositories, optimisticWrites, delta/sync/outbox, session-утилиты и SSE-диспетчер.
tags: [module, shared, typescript, workspaces, ports, e2ee, api, storage, sync, outbox, session, realtime]
sources: [packages/shared/package.json, packages/shared/src/runtime.ts, packages/shared/src/ports/storage.ts, packages/shared/src/repositories.ts, packages/shared/src/realtime/sseEvents.ts, packages/shared/src/session/activeToken.ts, frontend/src/platform/runtime.ts]
created: 2026-12-15
updated: 2026-12-16
---

# Shared core (`@fastchat/shared`)

## Description

Корень репозитория — npm workspaces `frontend` и `packages/shared`; lock-файл
поднят в корень (`package-lock.json`). Пакет `@fastchat/shared` поставляется
исходниками TypeScript без сборки (`main`/`types` → `src/index.ts`), его
транспилируют Vite и будущий Metro. В `tsconfig` только `lib: ["ES2022"]` без `@types/node`, плюс минимальный `host.d.ts`
(fetch/Headers/FormData/Blob/File, таймеры, `structuredClone`), а
ESLint-конфиг пакета запрещает DOM-глобалы, React, Mantine, `idb`,
`libsodium-wrappers`, `livekit-client` и workbox.[^1]

Границы проверяются технически: платформенный код живёт в
`frontend/src/platform/` и подключается через `configureShared()`;
мобильное приложение позже принесёт свои реализации тех же портов.

## Что уже в shared

- **Типы и API.** `types/api.ts`, чистые утилиты (`base64`, `utf8`, `files`,
  `fileType`, `helpers`, `identityTimeline`, `messageRead`, `ordering`,
  `pushText`) и все эндпоинты `api/*`. HTTP-клиент не знает про same-origin:
  `configureApi({ baseUrl, fetch, onUnauthorized, replacementToken })` задаёт
  хост, а `ApiError`/`request` остаются общими.[^2] Веб подключает относительный
  `baseUrl` и `window`-события в `frontend/src/platform/apiRuntime.ts`.
- **Крипто-протокол.** Форматы v3/v4, AAD, подписи, конверты, шифрование
  содержимого, файловый AEAD, бэкап v3/v4 и `identityFingerprint` не зависят от
  libsodium напрямую: примитивы приходят через `CryptoPort` (`box_easy`,
  `box_seal`, Ed25519, XChaCha20-Poly1305, BLAKE2b, SHA-256, PBKDF2,
  randombytes).[^3] Веб-адаптер `frontend/src/platform/crypto.ts` оборачивает
  текущие `libsodium-wrappers` и WebCrypto; base64/UTF-8 реализованы в shared
  чисто, без `atob`/`TextEncoder`, чтобы формат байтов не зависел от runtime.
- **Жизненный цикл ключей.** `identity`, `identityTrust`, `keyLocks`,
  `keyBackup`, `keyRotation*`, `keys`, `localLock`, `localLockSettings`,
  `channelKeys`, `channelDecrypt` перенесены в `packages/shared/src/e2ee`;
  в `frontend/src/e2ee` остались реэкспорты и браузерные адаптеры
  (`passkeyLock`, `fileCache`). Им нужны порты `events` (локальные события и
  cross-tab BroadcastChannel), `locks` (Web Locks + fallback-лиз),
  `storage` (meta-репозиторий и активный аккаунт), `changes`, `session`,
  `fileCache` и `passkey`.[^4]
- **Сообщения и вложения.** `message.ts` (v3/v4 decryption, reply handling,
  identity change markers) и `chat-encrypt.ts` (шифрование для получателей и
  каналов, подготовка файлов) перенесены в `packages/shared/src/e2ee`; вместо
  `navigator`/i18n/global crypto используются порты `network`, `notifications`,
  `translator`, `crypto`, а `PendingFileInput` принимает Blob-подобный файл;
  веб-специфичные `fileCache`, `passkeyLock` и `PendingFile` остаются в
  `frontend`.[^7]
- **Сессия и realtime.** `session/activeToken`, `session/accounts`,
  `session/refresh`, `session/mutations`, `session/actions` работают через порт
  `authStorage` (веб-адаптер `frontend/src/platform/authStorage.ts`); `realtime/sseEvents.ts` содержит
  доменный процессор SSE-событий (сообщения, чаты, треды, групповые звонки,
  typing, token events) с колбэками на UI/звонки, а `useSseEvents` — тонкая
  React-обвязка.[^8] Политика reconnect/backoff и watchdog вынесена в
  `realtime/ssePolicy.ts`; локальный поиск сообщений и политика typing также
  вынесены (`search/localMessages.ts`, `realtime/typingPolicy.ts`), как и
  `groupCallAvailability`.
- **Хранилище и синк.** Контракты репозиториев (`ChatsRepoPort`,
  `MessagesRepoPort`, `ThreadMessagesRepoPort`, `ThreadsRepoPort`,
  `OutboxRepoPort`, `PendingBlobsRepoPort`), `OptimisticTxPort` и
  `runReadWriteTx` живут в `ports/repositories.ts`/`ports/storage.ts`;
  `repositories.ts` даёт привычные фасады `chatsRepo`, `messagesRepo` и т.д.
  Веб-адаптер `frontend/src/platform/storage.ts` реализует их поверх
  IndexedDB-репозиториев и одной IDB-транзакции; мобильный клиент позже
  подставит SQLite. В shared перенесены `optimisticWrites`, `deltaApplier`,
  `messageStateMerges` (транзакционная часть — метод порта), `syncEngine`,
  `outbox/*`, `chatIntents`, `backgroundOutbox`.[^5] Для них добавлены порты
  `fileLifecycle`, `notifications`, `files`, `network`, `backgroundSync` и
  методы фоновой сессии в `storage`; веб-триггеры service worker вынесены в
  `frontend/src/platform/syncTriggers.ts`. Service Worker подключает
  `frontend/src/platform/swRuntime.ts` (storage/files/locks + no-op
  notifications), чтобы фоновый outbox не зависел от window-рантайма.[^6]

## Что пока осталось в вебе

`fileCache`/`passkeyLock` и IndexedDB-реализации репозиториев остаются
платформенными адаптерами; React-хуки сессии/refresh, доменные операции чатов
(`useMessageSender`, `useThreads`, `useGroupSettings`, `useChat*`) и транспорт
`useSse` пока остаются в вебе — их вынос в контроллеры следующий этап.
`calls/` и Service Worker-обновления остаются платформенными до отдельного
этапа звонков и мобильного push-адаптера.

## Build & tooling

`make lint` включает `make shared:lint` и `make shared:typecheck`, `make test`
включает `make shared:test`; CI ставит зависимости из корня (`npm ci`) и
проверяет `@fastchat/shared` вместе с фронтендом. Веб-адаптеры и порты
покрыты прежними vitest-тестами через реэкспорты, плюс тесты shared для
base64/UTF-8/утилит, `sync/deltaApplier.test.ts`, `sync/messageStateMerges.test.ts`
и контрактные тесты `testing/inMemoryStorage.test.ts` (in-memory `StoragePort`).

## Related Concepts

- [[mod-frontend](pages/mod-frontend.md)] — веб-клиент и его платформенные адаптеры.
- [[mod-e2ee-crypto](pages/mod-e2ee-crypto.md)] — крипто-примитивы и формат payload.
- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — локальное хранилище ключей и локи.
- [[mod-client-storage](pages/mod-client-storage.md)] — состав локального хранилища.

[^1]: packages/shared/package.json; packages/shared/tsconfig.json; packages/shared/eslint.config.mjs — exports, `lib: ["ES2022"]`, запреты импортов и глобалов.
[^2]: packages/shared/src/api/runtime.ts; packages/shared/src/api/client.ts; frontend/src/platform/apiRuntime.ts — `configureApi`, `apiUrl`, `request`.
[^3]: packages/shared/src/ports/crypto.ts; packages/shared/src/e2ee/crypto.ts; packages/shared/src/e2ee/backup.ts; packages/shared/src/e2ee/file-crypto.ts; frontend/src/platform/crypto.ts — порт и веб-адаптер.
[^4]: packages/shared/src/runtime.ts; packages/shared/src/ports/; frontend/src/platform/runtime.ts, events.ts, locks.ts, storage.ts — регистрация портов и реализации.
[^5]: packages/shared/src/ports/repositories.ts; packages/shared/src/repositories.ts; packages/shared/src/storage/optimisticWrites.ts; packages/shared/src/sync/deltaApplier.ts; packages/shared/src/sync/syncEngine.ts; packages/shared/src/sync/outbox/; frontend/src/platform/storage.ts; frontend/src/platform/syncTriggers.ts — контракты, фасады и вынесенный синк.
[^6]: frontend/src/sw.ts §import; frontend/src/platform/swRuntime.ts; frontend/src/platform/__tests__/swRuntime.test.ts — минимальная конфигурация портов storage/files/locks для service worker.
[^7]: packages/shared/src/e2ee/message.ts; packages/shared/src/e2ee/chat-encrypt.ts; frontend/src/e2ee/message.ts; frontend/src/e2ee/chat-encrypt.ts; frontend/src/i18nBridge.ts; frontend/src/platform/notifications.ts — message/file pipeline и порты translator/notifications/network/crypto.
[^8]: packages/shared/src/session/activeToken.ts; packages/shared/src/session/accounts.ts; packages/shared/src/session/refresh.ts; packages/shared/src/realtime/sseEvents.ts; frontend/src/platform/authStorage.ts; frontend/src/hooks/useSseEvents.ts — сессионные утилиты, SSE-процессор и веб-адаптер authStorage.
