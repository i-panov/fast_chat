# @fastchat/shared

Платформенно-нейтральное ядро fast_chat для веба и будущего React Native
клиента. Пакет подключается как npm workspace (`packages/shared`), поставляется
исходниками TypeScript без сборки (`main`/`types` → `src/index.ts`).

## Границы

Разрешено: чистый TypeScript, `Uint8Array`, `fetch` через `configureApi`,
`AbortSignal`, `URL`, типы из `src/types`.

Запрещено (проверяется `eslint.config.mjs` и `lib: ["ES2022"]` в `tsconfig`):
`window`, `document`, `navigator`, `localStorage`, `indexedDB`,
`BroadcastChannel`, `EventSource`, React/JSX, Mantine, TanStack, `idb`,
`libsodium-wrappers`, `livekit-client`, workbox.

Платформенные реализации подключаются хостом один раз через
`configureShared({ crypto, events, locks, storage, changes, session, fileCache,
passkey })`:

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
  identity trust, ротация и локальный PIN/passkey-интерфейс;
- `src/sync/outbox` — классификация ошибок outbox и tombstone-хранилище;
- `src/ports`, `src/runtime.ts` — порты и их конфигурация;
- `src/storage.ts` — фасады `metaRepo`/`getActiveAccountKey` для кода, который
  пока пользуется привычными именами репозиториев.

Веб-специфичные `passkeyLock`, `fileCache` (Blob/ObjectURL) и IndexedDB
репозитории остаются в `frontend`; `message.ts`/`chat-encrypt.ts`, sync-раннеры,
сессия и доменные хуки ещё ждут своих портов (файлы/перевод/репозитории с
транзакциями).

## Проверки

```sh
cd packages/shared
npx tsc --noEmit        # lib ES2022, без DOM
npx vitest run
npx biome check && npx eslint .
```
