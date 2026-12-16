# @fastchat/shared

Платформенно-нейтральное ядро fast_chat для веба и будущего React Native
клиента. Пакет подключается как npm workspace (`packages/shared`), поставляется
исходниками TypeScript без сборки (`main`/`types` → `src/index.ts`).

## Границы

Разрешено: чистый TypeScript, `Uint8Array`, типы из `src/types` и минимальный
host-контракт из `src/host.d.ts` — `fetch` (через `configureApi`), `Headers`,
`FormData`, `Blob`, `File`, `URLSearchParams`, `AbortSignal`/`AbortController`, таймеры,
`console`, `structuredClone`. Production-typecheck (`tsconfig.json`, без тестов и `vitest.config.ts`) больше не
подключает `@types/node`: всё, что не объявлено в `host.d.ts` или портах, не
пройдёт typecheck. Тесты и конфиг проверяются отдельным `tsconfig.test.json`.

Запрещено (проверяется `eslint.config.mjs` и `host.d.ts`): `window`, `document`,
`navigator`, `localStorage`, `indexedDB`, `BroadcastChannel`, `EventSource`,
`TextEncoder`/`TextDecoder`, `atob`/`btoa`, React/JSX, Mantine, TanStack, `idb`,
`libsodium-wrappers`, `livekit-client`, workbox.

Платформенные реализации подключаются хостом один раз через
`configureShared({ crypto, events, locks, storage, changes, session, fileCache,
passkey, fileLifecycle, notifications, translator, authStorage, files, network, backgroundSync })`:

- веб — `frontend/src/platform/runtime.ts` (libsodium/WebCrypto, Web Locks,
  BroadcastChannel, IndexedDB-репозитории);
- мобильный клиент позже — свой модуль с JSI libsodium, SQLite, in-process
  событиями и моками ключей.

## Что здесь лежит

- `src/api` — HTTP-клиент (`configureApi` с `baseUrl`/fetch/auth callbacks) и
  все эндпоинты;
- `src/types`, `src/utils` — типы API и чистые утилиты (base64/UTF-8 без
  `atob`/`TextEncoder`, ordering, identityTimeline, pushText и т.д.);
- `src/e2ee` — протокол v3/v4, AAD, подписи, конверты, файловый AEAD, бэкап,
  identity trust, ротация и локальный PIN/passkey-интерфейс, а также
  шифрование/расшифровка сообщений (`message.ts`, `chat-encrypt.ts`) и
  подготовка вложений (`prepareFilePayloads`);
- `src/types/storage.ts`, `src/ports/repositories.ts`, `src/repositories.ts` —
  контракты репозиториев и optimistic-транзакций, фасады `chatsRepo`,
  `messagesRepo`, `outboxRepo` и т.д.;
- `src/storage/optimisticWrites.ts` — атомарные optimistic send/delete и sweep
  staged-блобов через `StoragePort.runReadWriteTx`;
- `src/session` — типы аккаунтов, работа с active-token через `AuthStoragePort`,
  `mergeAccounts` и `refreshDue`;
- `src/realtime/sseEvents.ts` — доменный SSE-диспетчер (сообщения, чаты, треды,
  групповые звонки, typing, token events) с колбэками на UI/звонки;
- `src/sync/` — `deltaApplier`, `messageStateMerges`, `syncEngine`, `outbox/*`
  (outbox, раннеры, chatIntents, фоновый outbox) и tombstone-хранилище;
- `src/ports`, `src/runtime.ts` — порты (`crypto`, `events`, `locks`, `storage`,
  `changes`, `session`, `authStorage`, `fileCache`, `passkey`, `fileLifecycle`,
  `notifications`, `translator`, `files`, `network`, `backgroundSync`) и их
  конфигурация;
- `src/storage.ts` — фасады `metaRepo`/`getActiveAccountKey`/фоновой сессии.

Веб-специфичные `passkeyLock`, `fileCache` (Blob/ObjectURL), `PendingFile`
(UI-превью с `File`/blob URL), IndexedDB-реализации репозиториев остаются
платформенными адаптерами; React-обвязки сессии/refresh, транспорт `useSse`,
крупные доменные хуки чатов и медиа-часть звонков пока остаются в `frontend`.

## Проверки

```sh
cd packages/shared
npm run typecheck       # production tsconfig + separate test tsconfig
npx vitest run
npx biome check && npx eslint .
```
