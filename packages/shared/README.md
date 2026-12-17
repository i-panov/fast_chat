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
passkey, fileLifecycle, notifications, translator, authStorage, files, network,
sse, push, backgroundSync })`:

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
  `mergeAccounts`, `refreshDue` и headless-контроллер сессии (`controller.ts`:
  switch/add/remove/logout/logoutAll/expired/unauthorized/token-rotation);
- `src/realtime/sseEvents.ts` — доменный SSE-диспетчер (сообщения, чаты, треды,
  групповые звонки, typing, token events) с колбэками на UI/звонки;
- `src/realtime/sseTransport.ts` — контроллер SSE-соединения: auth-retry,
  reconnect/backoff, watchdog и последовательная очередь событий через
  `SseTransportPort` (`EventSource` на вебе, нативный/фетч-стрим на мобильном);
- `src/realtime/typing.ts` — `TypingController` (outbound-троттлинг и
  auto-expiring список набирающих);
- `src/config/serverConfig.ts` — загрузка конфига сервера и token-скоупс
  снапшота; `src/notifications/pushSetup.ts` — нормализация push-подписки,
  декодирование VAPID-ключа и one-shot unsubscribe за `PushPort`;
- `src/chat/` — платформенно-нейтральные контроллеры чатов: пайплайн
  отправки/редактирования/удаления сообщений (`messageSender.ts`), групп и
  офлайн-интентов (`groupSettingsActions.ts`), тредов (`threadActions.ts`,
  `threads.ts` — расшифровка, parent-превью, пагинация, offline-create),
  ленты сообщений (`messages.ts` — decrypt-кэш и пагинация), read-квитанций
  (`readStatuses.ts`), пинов (`pin.ts`, `pins.ts`), списка чатов (`list.ts`),
  редактора/ответов (`editor.ts`), композера (`submit.ts`, `composerState.ts`),
  пересылки/вложений (`forward.ts`), действий страницы чата
  (`chatPageActions.ts`), lifecycle-хелперов (`lifecycle.ts`);
- `src/search/messageSearch.ts` — debounce/sequence-контроллер поиска
  пользователей и каналов; `src/utils/chat.ts` — названия/пути/форматирование
  дат через `translator` (включая `currentLocale()`);
- `src/calls/` — платформенно-нейтральная логика звонков:
  `callPayloads.ts` (guard'ы signaling и union ICE), `callUi.ts` (проекции и
  error-коды), `callStore.ts` (store состояния), `callContext.ts`,
  `callEndings.ts` (settle/release/stopStream), `callSignaling.ts` (state
  machine для входящих/accept/ICE/ended/dismiss), `handleCallEvent.ts`,
  `groupCallKeys.ts` (E2EE-конверты групповых ключей), `groupCallSession.ts`
  (`errorCode`, owner/binding/seal), `groupCallKeyExchange.ts`
  (ensure/adopt/publish/rekey-race), `groupCallPolicy.ts` (quality ladder и
  video-cap); `callAvailability.ts`/`callSwitch.ts` — правило эксклюзивного
  звонка и переключение direct/group с офлайн-гардом;
- `src/sync/` — `deltaApplier`, `messageStateMerges`, `syncEngine`, `outbox/*`
  (outbox, раннеры, chatIntents, фоновый outbox) и tombstone-хранилище;
- `src/ports`, `src/runtime.ts` — порты (`crypto`, `events`, `locks`, `storage`,
  `changes`, `session`, `authStorage`, `fileCache`, `passkey`, `fileLifecycle`,
  `notifications` с `notifyOfflineHistoryOnce`, `translator` с `currentLocale`,
  `files` с ObjectURL, `network` с `onStatusChange`, `sse`, `push`,
  `backgroundSync`) и их конфигурация;
- `src/storage.ts` — фасады `metaRepo`/`getActiveAccountKey`/фоновой сессии.

Веб-специфичные `passkeyLock`, `fileCache` (Blob/ObjectURL), `PendingFile`
(UI-превью с `File`/blob URL), IndexedDB-реализации репозиториев остаются
платформенными адаптерами. React-хуки чатов, сессии, SSE-транспорта, звонков и
мелких контроллеров стали тонкими обвязками над shared-логикой; в `frontend`
остаются только платформенные адаптеры: `platform/sse.ts` (`EventSource`),
`platform/push.ts` (`PushManager`/`Notification`), `calls/callPeer.ts` и
медиа-часть `callManager.ts` (WebRTC/getUserMedia), `calls/groupCallManager.ts`
(LiveKit room), `calls/ringtone.ts` (Web Audio), `calls/callParticipants.ts`
(маппинг MediaStream/LiveKit в UI), браузерный tab-reconcile `useCall.ts`,
IndexedDB/Workbox/passkey/browser-service-worker адаптеры.

## Проверки

```sh
cd packages/shared
npm run typecheck       # production tsconfig + separate test tsconfig
npx vitest run
npx biome check && npx eslint .
```
