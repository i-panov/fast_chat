---
title: Shared core (@fastchat/shared)
category: Modules
summary: Платформенно-нейтральная библиотека для веба и будущего React Native клиента — API-клиент, типы, чистые утилиты, крипто-протокол и жизненный цикл ключей за портами crypto/events/locks/storage.
tags: [module, shared, typescript, workspaces, ports, e2ee, api]
sources: [packages/shared/package.json, packages/shared/src/runtime.ts, frontend/src/platform/runtime.ts]
created: 2026-12-15
updated: 2026-12-15
---

# Shared core (`@fastchat/shared`)

## Description

Корень репозитория — npm workspaces `frontend` и `packages/shared`; lock-файл
поднят в корень (`package-lock.json`). Пакет `@fastchat/shared` поставляется
исходниками TypeScript без сборки (`main`/`types` → `src/index.ts`), его
транспилируют Vite и будущий Metro. В `tsconfig` только `lib: ["ES2022"]`, а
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
- **Синк-хелперы.** Классификация ошибок outbox и хранилище tombstone'ов
  перенесены в `sync/outbox` (tombstone'ы работают через facade `metaRepo`).[^5]
  Service Worker подключает минимальный `frontend/src/platform/swRuntime.ts`
  (только порт `storage`), чтобы фоновый outbox не зависел от window-рантайма.[^6]

## Что пока осталось в вебе

IndexedDB-репозитории (`frontend/src/db`), обработчики сообщений и вложений
(`e2ee/message.ts`, `e2ee/chat-encrypt.ts`), sync engine/outbox-раннеры,
сессия/refresh хуков и доменные операции чатов пока используют браузерные
репозитории, i18n и File/Blob; их вынос — следующий этап вместе с портами
репозиториев и файлов. `calls/` и Service Worker остаются платформенными до
отдельного этапа звонков и мобильного push-адаптера.

## Build & tooling

`make lint` включает `make shared:lint` и `make shared:typecheck`, `make test`
включает `make shared:test`; CI ставит зависимости из корня (`npm ci`) и
проверяет `@fastchat/shared` вместе с фронтендом. Веб-адаптеры и порты
покрыты прежними vitest-тестами через реэкспорты, плюс тесты shared для
base64/UTF-8/утилит.

## Related Concepts

- [[mod-frontend](pages/mod-frontend.md)] — веб-клиент и его платформенные адаптеры.
- [[mod-e2ee-crypto](pages/mod-e2ee-crypto.md)] — крипто-примитивы и формат payload.
- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — локальное хранилище ключей и локи.
- [[mod-client-storage](pages/mod-client-storage.md)] — состав локального хранилища.

[^1]: packages/shared/package.json; packages/shared/tsconfig.json; packages/shared/eslint.config.mjs — exports, `lib: ["ES2022"]`, запреты импортов и глобалов.
[^2]: packages/shared/src/api/runtime.ts; packages/shared/src/api/client.ts; frontend/src/platform/apiRuntime.ts — `configureApi`, `apiUrl`, `request`.
[^3]: packages/shared/src/ports/crypto.ts; packages/shared/src/e2ee/crypto.ts; packages/shared/src/e2ee/backup.ts; packages/shared/src/e2ee/file-crypto.ts; frontend/src/platform/crypto.ts — порт и веб-адаптер.
[^4]: packages/shared/src/runtime.ts; packages/shared/src/ports/; frontend/src/platform/runtime.ts, events.ts, locks.ts, storage.ts — регистрация портов и реализации.
[^5]: packages/shared/src/sync/outbox/outboxPolicy.ts; packages/shared/src/sync/outbox/tombstones.ts; packages/shared/src/storage.ts — вынесенные синк-хелперы и facade `metaRepo`.
[^6]: frontend/src/sw.ts §import; frontend/src/platform/swRuntime.ts; frontend/src/platform/swRuntime.test.ts — отдельная конфигурация порта storage для service worker.
