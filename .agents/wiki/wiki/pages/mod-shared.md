---
title: Shared core (@fastchat/shared)
category: Modules
summary: Платформенно-нейтральная библиотека для веба и React Native клиента — API-клиент, типы, утилиты, крипто-протокол, ключи, message/file pipeline, storage/repositories, optimisticWrites, delta/sync/outbox, session-контроллер, чат-контроллеры, SSE-транспорт, логика звонков и мелкие контроллеры.
tags: [module, shared, typescript, workspaces, ports, e2ee, api, storage, sync, outbox, session, realtime, chat, calls, push]
sources: [packages/shared/package.json, packages/shared/src/runtime.ts, packages/shared/src/ports/storage.ts, packages/shared/src/repositories.ts, packages/shared/src/realtime/sseEvents.ts, packages/shared/src/session/activeToken.ts, packages/shared/src/session/controller.ts, packages/shared/src/chat/, packages/shared/src/search/messageSearch.ts, packages/shared/src/utils/chat.ts, packages/shared/src/calls/callAvailability.ts, packages/shared/src/calls/callSwitch.ts, packages/shared/src/calls/callSignaling.ts, packages/shared/src/calls/groupCallKeyExchange.ts, packages/shared/src/realtime/sseTransport.ts, packages/shared/src/notifications/pushSetup.ts, packages/shared/src/e2ee/file-crypto.ts, packages/shared/src/e2ee/fileMaps.ts, packages/shared/src/chat/forward.ts, packages/shared/src/ports/crypto.ts, frontend/src/platform/runtime.ts, frontend/src/platform/cryptoOffload.ts, frontend/src/platform/cryptoWorker.ts]
created: 2026-12-15
updated: 2026-12-29
---

# Shared core (`@fastchat/shared`)

## Description

Корень репозитория — npm workspaces `frontend` и `packages/shared`; lock-файл
поднят в корень (`package-lock.json`). Пакет `@fastchat/shared` поставляется
исходниками TypeScript без сборки (`main`/`types` → `src/index.ts`), его
транспилируют Vite и Metro. В `tsconfig` только `lib: ["ES2022"]` без `@types/node`, плюс минимальный `host.d.ts`
(fetch/Headers/FormData/Blob/File, таймеры, `structuredClone`), а
ESLint-конфиг пакета запрещает DOM-глобалы, React, Mantine, `idb`,
`libsodium-wrappers`, `livekit-client` и workbox.[^1]

Границы проверяются технически: платформенный код живёт в
`frontend/src/platform/` и подключается через `configureShared()`;
мобильное приложение использует те же порты через свои адаптеры в
`mobile/src/platform/` (SQLite, SecureStore, JSI-крипто, fetch-SSE, Unified Push).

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
  Файловый AEAD — потоковый `FCFILE01` (4 МиБ чанки, legacy whole-file fallback):
  хеширование, шифрование и расшифровка идут чанками, а необязательные методы
  `CryptoPort` (`hashBlob`, `hashAndEncryptFileBlob`, `encryptFileBlob`,
  `decryptFileBlob`) позволяют хосту вынести их в worker; без порта работает
  локальный streaming-код.[^10]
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
  веб-специфичные `fileCache` и `passkeyLock` остаются в `frontend`; тип
  `PendingFile` живёт в `packages/shared/src/types/chat.ts`, а браузерное
  превью вложений (`File`/ObjectURL) — в UI-слое.[^7] Подготовка вложений в
  `chat-encrypt.ts`/`fileMaps.ts`: одинаковые plaintext- и encrypted-байты в
  одном сообщении отклоняются (формат ключует `fileKeys`/`fileMeta` только по
  plaintext-хешу), encrypted-дубликаты переиспользуют ключ первого вхождения, а
  уникальный файл с новым размером хешируется и шифруется за один проход.
  `forward.ts` проверяет `maxFileBytes` по метаданным до fetch/decrypt и
  фактический размер после расшифровки, очищает ObjectURL при частичной ошибке
  и показывает `error.fileTooLarge`.[^10]
- **Сессия и realtime.** `session/activeToken`, `session/accounts`,
  `session/refresh`, `session/mutations`, `session/actions` работают через порт
  `authStorage` (веб-адаптер `frontend/src/platform/authStorage.ts`);
  `session/controller.ts` — headless-контроллер switch/add/remove/logout/
  logoutAll/expired/unauthorized/token-rotation с колбэками эффектов, а
  `useSessionAccounts`/`useSessionActions`/`useUnauthorizedSync` остаются
  React-обвязкой; `realtime/sseEvents.ts` содержит
  доменный процессор SSE-событий (сообщения, чаты, треды, групповые звонки,
  typing, token events) с колбэками на UI/звонки, а `useSseEvents` — тонкая
  React-обвязка.[^8] Политика reconnect/backoff и watchdog вынесена в
  `realtime/ssePolicy.ts`; локальный поиск сообщений и политика typing также
  вынесены (`search/localMessages.ts`, `realtime/typingPolicy.ts`), как и
  `groupCallAvailability`.
- **Доменные контроллеры чатов.** В `packages/shared/src/chat/` вынесены
  платформенно-нейтральные операции: `messageSender.ts` (отправка/правка/
  удаление/retry/cancel, optimistic writes, подготовка вложений),
  `groupSettingsActions.ts` (группы, участники, аватар, офлайн-интенты),
  `threadActions.ts`/`threads.ts` (треды, расшифровка, parent-превью,
  пагинация, offline-create), `messages.ts` (decrypt-кэш с ревизиями и
  пагинация ленты), `readStatuses.ts` (очередь/дебаунс/ретраи read-квитанций; при смене
  identity pending-очередь и таймер сбрасываются, чтобы старые квитанции не
  ушли под новым аккаунтом),
  `pin.ts`/`pins.ts`, `list.ts`, `editor.ts`, `submit.ts`, `composerState.ts`,
  `forward.ts`, `chatPageActions.ts`, `lifecycle.ts`. Поиск пользователей и
  каналов — `search/messageSearch.ts`; `utils/chat.ts` (заголовки/пути/форматы
  дат) работает через `translator` (`translate` + `currentLocale`), а
  `useSse`-независимые правила звонков — `calls/callAvailability.ts` и
  `calls/callSwitch.ts`. Веб-хуки `useMessageSender`, `useThreads`,
  `useGroupSettings`, `useMessages`, `useMessageReadStatuses`, `useChatPin`,
  `useChatList`, `useMessageEditor`, `useMessageSearch`, `useChatSubmit`,
  `useChatPageState`, `useChatLifecycle`, `useChatInteraction` стали тонкими
  React-обвязками над этими контроллерами; порты `translator`, `notifications`
  (включая `notifyOfflineHistoryOnce`) и `files` (ObjectURL) расширены.[^9]
- **SSE-транспорт и звонки.** `realtime/sseTransport.ts` переносит lifecycle
  EventSource-потока (connectionId, `sseAuth`, auth-retry, reconnect/backoff,
  watchdog, последовательная очередь данных) за `SseTransportPort`; веб-адаптер
  `platform/sse.ts` лишь оборачивает `EventSource`, `useSse` — тонкая
  React-обвязка. `calls/` содержит платформенно-нейтральные куски звонков:
  payload-валидаторы и union ICE (`callPayloads.ts`), UI-проекции и error-коды
  (`callUi.ts`), generic store (`callStore.ts`), контекст/endings/media-release
  (`callContext.ts`, `callEndings.ts`), state machine signaling-событий
  (`callSignaling.ts`), роутинг событий (`handleCallEvent.ts`), групповые
  E2EE-ключи (`groupCallKeys.ts`), owner/binding/seal и `errorCode`
  (`groupCallSession.ts`), ensure/adopt/publish/rekey-race
  (`groupCallKeyExchange.ts`) и quality ladder/video-cap policy
  (`groupCallPolicy.ts`). `callManager.ts`, `groupCallManager.ts` и `useGroupCall`
  стали тоньше; WebRTC/LiveKit-медиа, `callPeer`, `ringtone`, `callParticipants`
  и браузерный tab-reconcile `useCall` остаются хостом.
- **Мелкие контроллеры.** `realtime/typing.ts` (`TypingController`),
  `chat/pendingFiles.ts` (создание вложений и `PendingFileUrlTracker`),
  `chat/locationPicker.ts` (reducer), `config/serverConfig.ts`,
  `notifications/pushSetup.ts` (`parsePushSubscription`, VAPID decode и
  `PushNotificationController`) закрывают оставшиеся мелкие хуки; порты
  расширены `NetworkPort.onStatusChange` и `PushPort`. Веб-адаптер
  `platform/push.ts` и `platform/network.ts` — тонкие обёртки над браузерными
  API. `PushPort` поддерживает режим `unifiedpush` (endpoint без WebPush-ключей);
  бэкенд принимает такие подписки под `push.ntfy_url` (по умолчанию
  стандартный `https://ntfy.sh`) и доставляет payload HTTP POST-ом на
  ntfy/Unified Push topic-endpoint (`backend/push/ntfy.go`,
  `backend/config/config_push.go`).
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

Веб-часть выноса платформенно-нейтральной логики закрыта: хуки сессии, чатов, SSE,
звонков, typing, вложений, location picker, server config и push-оркестрации —
тонкие обвязки над shared-контроллерами. В `frontend/src/platform` и `calls`
остались только платформенные адаптеры: `EventSource` (`sse.ts`),
`PushManager`/`Notification` (`push.ts`), WebRTC/getUserMedia/MediaStream
(`callPeer.ts`, медиа-часть `callManager.ts`), LiveKit room
(`groupCallManager.ts`), Web Audio (`ringtone.ts`), UI-маппинг
`callParticipants.ts`, браузерный tab-reconcile `useCall.ts`, IndexedDB,
Workbox, passkey и browser service worker. В `mobile/` работает React Native-клиент Android (Expo dev builds, SQLite
`StoragePort`, SecureStore `AuthStoragePort`, JSI `CryptoPort`, fetch-SSE,
экраны чатов/профиля/настроек, Unified Push/ntfy-мост, локальный PIN/бэкап,
1-1 и групповые LiveKit-звонки); iOS-путь (APNs/сборка) остаётся ручным/
запланированным, см. `mobile/README.md`.

## Build & tooling

`make lint` включает `make shared:lint` и `make shared:typecheck`, `make test`
включает `make shared:test`; CI ставит зависимости из корня (`npm ci`) и
проверяет `@fastchat/shared` вместе с фронтендом. Веб-адаптеры и порты
покрыты прежними vitest-тестами через реэкспорты, плюс тесты shared для
base64/UTF-8/утилит, `sync/deltaApplier.test.ts`, `sync/messageStateMerges.test.ts`,
`realtime/sseTransport.test.ts`, `calls/callSignaling.test.ts`,
`calls/groupCallPolicy.test.ts`, `notifications/pushSetup.test.ts` и контрактные
тесты `testing/inMemoryStorage.test.ts` (in-memory `StoragePort`).

## Related Concepts

- [[mod-frontend](pages/mod-frontend.md)] — веб-клиент и его платформенные адаптеры.
- [[mod-e2ee-crypto](pages/mod-e2ee-crypto.md)] — крипто-примитивы и формат payload.
- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — локальное хранилище ключей и локи.
- [[mod-client-storage](pages/mod-client-storage.md)] — состав локального хранилища.


### Утилиты чата: инфо, алиасы, упоминания, клавиатуры (2026-12-25)

- `utils/chatInfo.ts` — `collectChatInfo`/`extractLinks` агрегируют файлы,
  видео, аудио, геолокации и ссылки из локально загруженных сообщений для окна
  информации о чате (web/mobile, offline-first).
- `chat/contactAliases.ts` + `e2ee/aliasCrypto.ts` — личные имена контактов
  шифруются `box_seal` мастер-ключом аккаунта; в `meta`-кэше и `/api/sync`
  (`contactAliases`) лежат только ciphertext; `saveContactAlias`/`loadContactAliases`
  обновляют кэш и расшифровывают на устройстве. `readCachedContactAliasesFor`
  читает кэш конкретного аккаунта из service worker (push), а
  `pushTitleWithAlias` подменяет имя отправителя в push-заголовке; mobile
  зеркалит расшифрованный alias-map в нативный модуль (`setContactAliases`),
  чтобы `FastChatNotice` показывал алиас и при убитом приложении.
- `utils/mentions.ts` — `parseMentions`/`highlightMentions` резолвят
  `@username`/`@ник` в id участников, считают self-mention и режут текст на
  подсвеченные сегменты; `messageSender`/outbox передают `mentions` (ids) на
  сервер и обновляют их при редактировании (`OutboxOpEdit.mentions`,
  `DecodedEditRequest.Mentions *[]string` — `[]` очищает упоминания), не
  раскрывая текст.
- `utils/inlineKeyboard.ts` — нормализация строк, тип кнопки, flex-вес подписи
  для адаптивных inline-клавиатур web/mobile и `activeInlineKeyboard`
  (клавиатура последнего сообщения для панели над композером).

[^1]: packages/shared/package.json; packages/shared/tsconfig.json; packages/shared/eslint.config.mjs — exports, `lib: ["ES2022"]`, запреты импортов и глобалов.
[^2]: packages/shared/src/api/runtime.ts; packages/shared/src/api/client.ts; frontend/src/platform/apiRuntime.ts — `configureApi`, `apiUrl`, `request`.
[^3]: packages/shared/src/ports/crypto.ts; packages/shared/src/e2ee/crypto.ts; packages/shared/src/e2ee/backup.ts; packages/shared/src/e2ee/file-crypto.ts; frontend/src/platform/crypto.ts — порт и веб-адаптер.
[^4]: packages/shared/src/runtime.ts; packages/shared/src/ports/; frontend/src/platform/runtime.ts, events.ts, locks.ts, storage.ts — регистрация портов и реализации.
[^5]: packages/shared/src/ports/repositories.ts; packages/shared/src/repositories.ts; packages/shared/src/storage/optimisticWrites.ts; packages/shared/src/sync/deltaApplier.ts; packages/shared/src/sync/syncEngine.ts; packages/shared/src/sync/outbox/; frontend/src/platform/storage.ts; frontend/src/platform/syncTriggers.ts — контракты, фасады и вынесенный синк.
[^6]: frontend/src/sw.ts §import; frontend/src/platform/swRuntime.ts; frontend/src/platform/__tests__/swRuntime.test.ts — минимальная конфигурация портов storage/files/locks для service worker.
[^7]: packages/shared/src/e2ee/message.ts; packages/shared/src/e2ee/chat-encrypt.ts; packages/shared/src/types/chat.ts; frontend/src/e2ee/message.ts; frontend/src/e2ee/chat-encrypt.ts; frontend/src/types/pendingFile.ts; frontend/src/i18nBridge.ts; frontend/src/platform/notifications.ts — message/file pipeline, тип вложения и порты translator/notifications/network/crypto.
[^8]: packages/shared/src/session/activeToken.ts; packages/shared/src/session/accounts.ts; packages/shared/src/session/refresh.ts; packages/shared/src/session/mutations.ts; packages/shared/src/session/controller.ts; packages/shared/src/realtime/sseEvents.ts; frontend/src/platform/authStorage.ts; frontend/src/hooks/useSseEvents.ts; frontend/src/hooks/auth/session.ts; frontend/src/hooks/auth/refresh.ts — сессионные утилиты/контроллер, SSE-процессор и веб-адаптер authStorage.
[^9]: packages/shared/src/chat/messageSender.ts; packages/shared/src/chat/groupSettingsActions.ts; packages/shared/src/chat/threadActions.ts; packages/shared/src/chat/threads.ts; packages/shared/src/chat/messages.ts; packages/shared/src/chat/readStatuses.ts; packages/shared/src/chat/pin.ts; packages/shared/src/chat/pins.ts; packages/shared/src/chat/list.ts; packages/shared/src/chat/editor.ts; packages/shared/src/chat/submit.ts; packages/shared/src/chat/composerState.ts; packages/shared/src/chat/forward.ts; packages/shared/src/chat/chatPageActions.ts; packages/shared/src/chat/lifecycle.ts; packages/shared/src/search/messageSearch.ts; packages/shared/src/utils/chat.ts; packages/shared/src/calls/callAvailability.ts; packages/shared/src/calls/callSwitch.ts; packages/shared/src/ports/platform.ts; frontend/src/platform/runtime.ts; frontend/src/platform/files.ts; frontend/src/platform/notifications.ts; frontend/src/i18nBridge.ts; frontend/src/hooks/useMessages.ts; frontend/src/hooks/useThreads.ts; frontend/src/hooks/useChatPageState.ts; frontend/src/hooks/useChatLifecycle.ts; frontend/src/hooks/useChatInteraction.ts — доменные контроллеры чатов, расширенные порты и тонкие веб-обёртки.

[^10]: packages/shared/src/e2ee/file-crypto.ts §FILE_MAGIC/FILE_CHUNK_SIZE, §hashAndEncryptFileBlob, §encryptFileBlob, §decryptFileBlob; packages/shared/src/e2ee/chat-encrypt.ts §prepareFilePayloads; packages/shared/src/e2ee/fileMaps.ts §buildFileMaps, §dropPreparedBlobs; packages/shared/src/ports/crypto.ts §CryptoPort; packages/shared/src/chat/forward.ts; packages/shared/src/chat/forward.test.ts; frontend/src/platform/cryptoOffload.ts; frontend/src/platform/cryptoWorker.ts — потоковый файловый AEAD, worker-offload порт, дедупликация по режиму и лимит пересылки.

## Общие права чатов (2026-12-28)

`packages/shared/src/chat/permissions.ts` экспортирует `canPinChat` и `canDeleteChat`; веб (`ActiveChatView`, `ChatList`) и mobile используют одни и те же правила для видимости pin/unpin и удаления чата. Источник: `packages/shared/src/chat/permissions.ts`, `packages/shared/src/chat/permissions.test.ts`.

## Mobile UI (профиль, новые чаты, группы)

- `mobile/src/screens/settings/profile/ProfileScreen.tsx` — профиль в
  grouped-настройках: `SettingsHeader`/`SettingsSection`/`SettingsRow` +
  `SettingsActionSheet` из `settings/components/`, шапка профиля с аватаром
  (upload/remove), inline-редактированием display name (`getMyProfile`/
  `updateProfile`), копированием ID, секциями Security/Notifications/App,
  списком аккаунтов (переключение/удаление с подтверждением, добавление,
  logout/logout all с подтверждением) и компактным footer сервера/версий.
- Уведомления в профиле — строка статуса `NotificationsSummaryRow`; детальная
  диагностика и действия открываются на отдельном экране
  `mobile/src/screens/settings/profile/NotificationsScreen.tsx`.
- Системный back (`mobile/src/app/navigation/useSystemBack.ts`,
  `useMobileBackStack`) образует двухуровневый стек панелей профиля: из
  Security/Sessions/Blocked/Admin/Notifications — обратно в профиль, из
  профиля — в список чатов. Вложенные состояния (recovery внутри Security,
  inline-редактирование имени в профиле, настройки/тред/выбор сообщений/меню
  в `ChatScreen`) перехватывают back раньше родительского стека.
- `mobile/src/screens/NewChatScreen.tsx` — поиск пользователей
  (`searchUsers` + debounce), приватный чат (`createChat` или offline intent
  `createPrivate`) и создание группы (`createGroupOrQueue`).
- `mobile/src/screens/GroupSettingsScreen.tsx` +
  `mobile/src/app/useMobileGroupSettings.ts` — переименование, участники,
  leave/delete с онлайн-путём и офлайн-очередью shared
  `groupSettingsActions`.
- Валидация имён вынесена в `mobile/src/app/formValidation.ts` и покрыта
  vitest-тестами.

## Мобильный паритет (chat actions, channels, security, admin)

- Чат (`mobile/src/screens/chat/`): `MessageBubble`, `MessageActionSheet`,
  `SelectedMessageActions`, `ChatComposer`, `ChatMessageList`,
  `ForwardModal`, `LocationModal`; действия reply/edit/delete/reactions/
  forward/pin/retry/cancel поверх shared `messageSender`/`forward`/`pins`,
  read-receipts (`ReadStatusController`), typing (`TypingController`),
  пагинация сообщений и тредов, геолокация, отправка вложений через
  `File.pickFileAsync`, превью/открытие/шаринг вложений и аватары. В пузыре
  есть inline-клавиатура ботов (`InlineKeyboard`: callback через
  `pressBotCallback`, http/https-ссылки через `Linking`, ошибка — текстом под
  кнопками): адаптивные кнопки с минимальной высотой 44 px и flex-весом по длине
  подписи из shared `inlineKeyboardButtonWeight`, строки переносятся, длинные
  подписи центрируются; общие `inlineKeyboardRows`/`inlineKeyboardButtonKind`
  используются и в web. Также счётчик просмотров каналов (`👁 viewCount`).
- Каналы/группы/поиск (`mobile/src/screens/chats/`, `settings/`):
  создание каналов с `rotateChannelKeyForChat`, поиск и подписка
  (`searchChannels`/`subscribeChannelByHandle`), настройки канала (роли,
  инвайты, бот-админы), группы, deep links `join/<token>`.
- Безопасность (`settings/security/`): fingerprint, локальный PIN/авто-lock,
  серверный бэкап, восстановление, ротация ключей; сессии/устройства и
  blocked users; `PushNotificationController` подключён к сессии.
- Админка — web-only (`/admin`); в мобильном приложении её экранов нет, чтобы не раздувать бандл и не поддерживать неиспользуемый интерфейс.

## Зум фото в мобильном лайтбоксе (2026-12-29)

`parts/image/ImageLightbox.tsx` показывает текущее фото через `ZoomablePhoto` без `FlatList`: единый responder-слой перехватывает касания, двумя пальцами масштабирует изображение в диапазоне 1..5×, при увеличении одной точкой панорамирует кадр (с ограничением по границам экрана), а при 1× одной точкой свайпает к соседнему фото (с сопротивлением на краях). `imageZoom.ts` содержит чистую математику pinch/pan; при переходе на другое фото компонент перемонтируется по `key` и сбрасывает масштаб. Тест `parts/tests/ImageLightbox.test.tsx` проверяет pinch, возврат к 1× и свайп.

Источник: `mobile/src/screens/chat/parts/image/{ImageLightbox,ZoomablePhoto,imageZoom}.tsx`, `mobile/src/screens/chat/parts/tests/ImageLightbox.test.tsx`.

## Открытие APK-вложений на Android (2026-12-29)

`FastChatFileIntents` больше не отклоняет намерение открыть файл, если `queryIntentActivities` вернул пустой список: на Android 11+ package visibility может скрывать системный установщик пакетов, хотя `startActivity` его разрешает. URI всё равно выдаётся через `FastChatFileProvider` с `FLAG_GRANT_READ_URI_PERMISSION` и `ClipData`; при ошибке `ACTION_VIEW` для APK делается fallback на `ACTION_INSTALL_PACKAGE`. В манифест модуля добавлены явные `<queries>` для `VIEW`/`INSTALL_PACKAGE` с MIME `application/vnd.android.package-archive` (и `*/*`), а `openFile`/`shareFiles` используют текущую Activity вместо одного application-контекста. JS-слой `openLocalFile` сначала открывает через `expo-file-system` preview (провайдер с доступом ко всему cache-руту — рабочий путь до появления кастомного моста), а при ошибке делает fallback на нативный мост; `shareLocalFiles` пробует нативный мост, затем RN share sheet. В манифест также добавлены query-интенты с `scheme=content|file` и `CATEGORY_DEFAULT` для APK, чтобы `queryIntentActivities` видел установщик пакетов.

Источник: `mobile/modules/fastchat-unified-push/android/src/main/java/com/fastchat/unifiedpush/{FastChatFileIntents,FastChatDownloadsModule}.kt`, `mobile/modules/fastchat-unified-push/android/src/main/AndroidManifest.xml`.

## Мобильные вложения-медиа, камера и голосовые

- Новые нативные зависимости Expo SDK 58: `expo-video`, `expo-audio`,
  `expo-camera` (плагины в `mobile/app.json`, разрешения CAMERA и RECORD_AUDIO
  в `AndroidManifest.xml`).
- `MessageAttachment` выбирает компонент по `fileType`/mime: изображения —
  как раньше; видео — `VideoAttachment` (`useVideoPlayer` + `VideoView` с
  `nativeControls`, автозагрузка до 20 МБ, крупные — по «Load preview»);
  аудио — `AudioAttachment` через app-level `AudioPlayerProvider`
  (`useAudioPlayer`/`useAudioPlayerStatus` в `mobile/src/components/AudioPlayerProvider.tsx`):
  один активный трек и глобальный `AudioPlaybackBar` переживают уход из чата,
  сбрасываются при смене account scope/локе; кнопка ▶/⏸, время `m:ss / m:ss`,
  waveform из 28 реальных RMS-пиков (нативный Android-декодер
  `FastChatWaveform.kt` в `modules/fastchat-unified-push`: `MediaExtractor` +
  `MediaCodec` → `computeWaveform(uri, bars)`, `platform/waveform.ts` +
  `useMobileAudioWaveform` с кэшем на 100 треков, fallback-иконка при ошибке
  декодирования), для `voice-<N>s.m4a` подпись «Voice message · Ns», после
  окончания перематывает на 0.
- Голосовые: `useVoiceRecorder` (`useAudioRecorder` +
  `RecordingPresets.HIGH_QUALITY`, разрешение через
  `requestRecordingPermissionsAsync`, `setAudioModeAsync`), лимит 300 с,
  слишком короткая запись отклоняется; в композере при записи вместо поля
  ввода строка с таймером, Cancel и Send (`voice-<N>s.m4a`, audio/mp4).
  `useMobilePendingFiles.addLocalFiles` добавляет файлы из камеры/записи через
  тот же `MobileFileBlob` путь.
- Камера: `CameraCaptureModal` (`CameraView`, `useCameraPermissions`,
  `useMicrophonePermissions`; фото `takePictureAsync`, видео
  `recordAsync/stopRecording`, переключение камеры и режима Photo/Video),
  пункт Camera в меню вложения; снимок/видео уходят в `addLocalFiles`.

## Offline-first список чатов и статус сети (mobile)

- Причина ложного «No chats yet»: `useChats` (дочерний эффект) читал SQLite
  раньше, чем `useMobileClient` выставлял `setActiveAccountKey` в своём
  эффекте; `getAll()` шёл в пустую служебную БД. Онлайн список появлялся
  только после первой записи синка (`notify`), оффлайн не появлялся вовсе.
- Исправление: `MobileSessionController` синхронно синхронизирует
  `platform.storage.setActiveAccountKey(...)` в конструкторе и `emit()`;
  `sqliteStorage.setActiveAccountKey` вызывает `notify()` при смене ключа;
  `useChats` перед чтением гарантирует активный ключ аккаунта, держит
  module-level кэш последнего локального списка по `accountKey` (мгновенный
  возврат из чата/профиля), разделяет `hydrated` и сетевой синк и не отдаёт
  `loading=false` с пустым списком до локального чтения. «No chats yet»
  показывается только после завершённого локального чтения.
- Статус сети: `netInfoSource.subscribe` теперь передаёт первое событие
  NetInfo; `createMobileNetwork` стартует консервативно с `online=false`,
  `refresh()` уведомляет `onStatusChange`; `createMobilePlatform` делает
  `await network.refresh()` до первого рендера. `useMobileClient` отдаёт
  `online` через `useSyncExternalStore`, `ChatListScreen` показывает
  `Offline`/`Нет сети` при отсутствии сети и только при `online` —
  `Syncing…`/`Sync error`/`Online`.
- Ручная кнопка `Sync` убрана из шапки списка чатов (автосинк уже
  запускается на старте, foreground, SSE, push, reconnect и после действий).
  Вместо неё у `FlatList` добавлен `RefreshControl` (pull-to-refresh),
  который вызывает `runSync()` без debounce и показывает системный индикатор;
  при оффлайне синк сразу выходит, статус остаётся `Offline`.
- Превью последнего сообщения в списке чатов (и веб, и mobile) прогоняется
  через shared `markdownPreview`: снимает разметку GFM (`**`, `_`, `` ` ``,
  ссылки/картинки, заголовки, цитаты, списки, таблицы, fenced code) и
  схлопывает в одну читаемую строку; encrypted-превью из локальной истории
  очищается в `useChatPreviews`, plaintext — в `previewOf`/`chatPreview`.
- Проверено на эмуляторе в авиарежиме: локальные чаты появляются сразу,
  статус `Offline`; после выключения авиарежима статус переходит в `Online`.
  Тесты mobile: 124 (добавлены `useChats` offline-first/cache,
  `createMobileNetwork` refresh/status и `ChatListActionSheet`); shared 71
  (`markdownPreview`).

## Вложения: скачивание, прогресс и открытие (mobile)

- `mobileAttachmentManager.ts` — единый менеджер загрузок вложений: состояние
  `idle/downloading/decrypting/ready/error`, прогресс 0..1 и
  `indeterminate`; один in-flight запрос на файл; очередь с ограничением
  конкурентности. Файлы пишутся атомарно в `cache/fastchat-<key>/<originalName>`
  через `.part`-временные файлы (отдельные для шифртекста и расшифровки),
  проверяется полнота plaintext-файла, битый/частичный кэш перекачивается. Для E2EE
  прогресс комбинирует скачивание шифртекста (0..85%) и расшифровку чанков
  `decryptFileToFile(..., onProgress)` (85..100%).
- `MessageAttachment` — компактная карточка файла (иконка типа, имя, размер)
  вместо трёх кнопок `Save offline/Open/Share` и зелёной надписи; тап по
  карточке/иконке скачивает и автоматически открывает файл, долгий тап
  открывает меню сообщения. Поверх иконки — круговой прогресс
  `FileProgressRing` (чистый RN, две полуокружности) или зелёный бейдж с
  галочкой после скачивания. Для медиа карточка показывается до готовности,
  затем превью/плеер.
- Действия с вложениями вынесены в меню сообщения (`useMessageFileActions` +
  `MessageActionSheet`): `Open` (для одного файла), `Save offline` (скрыт,
  если файл уже в кэше), `Share`; для нескольких файлов — `Save all offline`
  и `Share files`. `Save offline` только скачивает и ставит галочку, не
  открывая файл.
- Нативный мост `FastChatDownloadsModule` в `modules/fastchat-unified-push`:
  `openFile`/`shareFiles` через собственный `FastChatFileProvider`
  (`${applicationId}.fastchat.files`) и `ACTION_VIEW` / `ACTION_SEND(_MULTIPLE)`
  с `FLAG_GRANT_READ_URI_PERMISSION`. MIME определяется **по расширению в
  приоритете** над серверным sniff (`FastChatFileIntents.resolveMime` и
  `localFileIntents.inferredMime`), потому что APK/DOCX/XLSX/PPTX/EPUB — это
  ZIP и бэкенд сохраняет их как `application/zip`; `.apk` должен открываться
  как `application/vnd.android.package-archive`. Параметры вида
  `; charset=...` отбрасываются. Это чинит открытие обычных файлов, шаринг
  (RN `Share.share({url})` на Android игнорирует `url`) и установку APK.
- Установка APK: в манифесте объявлен
  `android.permission.REQUEST_INSTALL_PACKAGES` (и в `app.json`). Без него
  `PackageInstaller` молча закрывается (`PackageUtil: needs to declare
  permission android.permission.REQUEST_INSTALL_PACKAGES`). С ним Android сам
  показывает системный диалог «Allow Fast Chat to install apps?» / экран
  установки-обновления; тихой установки нет. Ошибки загрузки/открытия теперь
  показываются Alert'ом (а не только мелким текстом), для E2EE не проверяется
  plaintext-размер против `file.size` (серверный размер может быть размером
  шифртекста), целостность гарантирует `decryptFileToFile`.
- Системное уведомление прогресса: `FastChatDownloadNotice` в канале
  `fastchat_downloads` (`IMPORTANCE_LOW`, silent, ongoing,
  `setProgress`), обновляется с троттлингом из явных загрузок (тап/Open/Save
  offline), но не из авто-превью медиа; по завершении — короткое
  `File downloaded` с тапом на открытие файла (тот же content URI), при
  отказе в `POST_NOTIFICATIONS` уведомление тихо пропускается. Прогресс
  виден и в шторке, и кольцом в чате; ошибки показываются в карточке, а не
  теряются за зелёным текстом.
- i18n: ключи `media.downloading/fileDownloaded/downloadIncomplete/
  downloadFailed/noFileHandler/saveAllOffline/shareFiles/shareFailed` в
  `shared-en.json` и `shared-ru.json`.

## Мобильные звонки 1-1 и групповые (LiveKit RN)

- WebRTC-транспорт: единый `@livekit/react-native-webrtc` (вместо
  `react-native-webrtc`); `registerGlobals()` из `@livekit/react-native`
  вызывается в `mobile/index.ts`, а `LiveKitReactNative.setup(this,
  AudioType.CommunicationAudioType())` — в `MainApplication.onCreate` до
  `loadReactNative` (обязательно для аудио-сессии и нативных E2EE-крипторов).
- `mobile/src/calls/`: `callManager.ts` — адаптация веб-менеджера поверх
  shared `callSignaling`/`callEndings`/`callPayloads` и shared `callStore`:
  транспорт @livekit/react-native-webrtc (`mediaDevices.getUserMedia` с
  откатом на audio-only, `RTCPeerConnection`, `_switchCamera`, ICE через
  `candidate.toJSON()`), те же правила generation/accepting, ICE-очередь,
  переподключение/таймауты.
- `useMobileCall(token, userId)` в `useMobileClient`: менеджер на аккаунт,
  `handleCallEvent` из shared SSE-процессора (`onCallEvent`), сверка
  `GET /api/calls/current` при старте/возврате в foreground и каждые 5 с для
  ringing, таймаут 60 с, вибрация вместо веб-рингтона, `hangupCallOnLeave` и
  `manager.end()` при смене аккаунта/размонтировании.
- UI: `CallScreen` (`screens/call/`) — входящий (Accept/Decline), исходящий
  (Cancel), активный (RTCView remote/local, mute/camera/switch camera/hangup),
  ended-сообщения (not answered/missed/peer left/declined + Close). В
  `ChatScreen` для private-чата кнопка звонка (кроме чата с самим собой и
  каналов), `ChatScreen`/`ThreadScreen` передают `call`. В `MobileApp`
  активный вызов заменяет экран; его можно свернуть в компактный CallBar в
  `ChatBottom`.
- Проверено на эмуляторе Pixel_7 (API 37, release x86_64): исходящий звонок
  создаёт offer/`POST /api/calls` 201, шлёт ICE, показывает экран вызова,
  hangup → 200 и возврат в чат; входящий (созданный API) показывает Accept/
  Decline, reject → 200; камера/микрофон запрашиваются и после разрешения
  медиа-поток и RTC-соединение создаются (`onIceCandidate`, `onFirstFrame`).
  Принятие с реальным ответом peer ещё не проверялось.
- Групповые звонки (`mobile/src/calls/groupCallManager.ts`,
  `hooks/call/useMobileGroupCall.ts`, `hooks/call/groupCallBus.ts`,
  `screens/call/GroupCallBanner.tsx`, `screens/call/GroupCallScreen.tsx`):
  - `GroupCallManager` — RN-порт веб-менеджера: `RNKeyProvider` с
    `setSharedKey` для версионных ключей и `RNE2EEManager` в
    `Room({ encryption: { e2eeManager } })` (нативный frame cryptor, без Web
    Worker), `AudioSession.startAudioSession/stopAudioSession` вокруг комнаты,
    `setE2EEEnabled(true)` до публикации треков, `switchCamera` через
    `_switchCamera()` у опубликованного видео-трека, та же политика качества
    `nextVideoCap`/`orderRemoteParticipants`/`applyVideoPolicy`.
  - `useMobileGroupCall`: `joinGroupCall` → `ensureGroupCallKey`/
    `publishNextGroupCallKey`/`openGroupCallKey` (shared key exchange),
    переподключение комнаты при ошибке (кроме `e2eeUnsupported`),
    `DisconnectReason.DUPLICATE_IDENTITY` → `moved`, `ended`, rekey по
    `group_call_updated` с `rekeyBy === userId`. SSE-события
    `group_call_key`/`group_call_updated` приходят в `useMobileClient`
    (`createSseEventProcessor`) и передаются в `GroupCallBus`, на который
    подписан хук открытого чата; активный звонок чата подтягивается через
    `getChatGroupCall`, `livekitEnabled` — через `fetchServerConfig`.
  - UI: кнопка звонка в заголовке группового чата (доступность через
    `groupCallAvailability`: бот/выключенный SFU/занятой прямым звонком),
    баннер `GroupCallBanner` над композером (Join/Leave, Return after
    minimize, ошибки `callErrorKey`, `moved`, предупреждения о медиа),
    полноэкранный `GroupCallScreen` с `VideoTrack` из `@livekit/react-native`
    по `Track.Source.Camera`/`ScreenShare` (экранный трек — contain во весь
    ряд), заглушками с инициалами и иконкой микрофона, E2EE-статусом,
    контролами mic/camera/screen share/switch camera/audio-only/leave и
    сворачиванием (заголовок «Return to call» + баннер). Android MediaProjection
    работает через `@livekit/react-native-webrtc` (permissions
    FOREGROUND_SERVICE/FOREGROUND_SERVICE_MEDIA_PROJECTION); iOS-ветка
    использует `ScreenCapturePickerView`/ReplayKit, а
    `plugins/withIosScreenBroadcast.js` добавляет Broadcast Upload Extension
    (`FastChatBroadcast`, App Group, `RTCAppGroupIdentifier`/
    `RTCScreenSharingExtension`, Swift `SampleHandler`/`SampleUploader`/
    `SocketConnection`) при prebuild.
  - Уведомления о звонках: `FastChatNotice` выносит call-push в отдельный
    канал `fastchat_calls` (category=call) с действиями Accept/Decline,
    ведущими на `fastchat://call/<callId>?action=accept|decline&chatId=...`;
    `links.ts::callActionFromUrl` и `useNotificationDeepLinks` открывают чат
    и вызывают `useMobileCall.handleAction` (сверка `GET /api/calls/current`
    перед accept/reject). Проверено на эмуляторе: фоновый call-push пришёл
    через ntfy, в dumpsys notification видны `channel=fastchat_calls`,
    `category=call`, `actions=2` («Accept», «Decline»), deep link decline →
    `POST /api/calls/<id>/reject` 200.
  - Проверено на эмуляторе Pixel_7 (API 37, release x86_64) с реальным
    LiveKit 1.14.1 в Docker (node_ip = LAN IP хоста, backend `livekit.url` =
    `ws://<host>:7880`): join POST 200 и key PUT 200, подключение к комнате
    (`connected`), E2EE включён (UI «1 in call · E2EE»), видео-трек
    опубликован, mute/minimize/return/leave работают, disconnect чистый.
    Тестовая среда требовала cleartext APK для `ws://` (в релиз не входит).
    Реальное многопользовательское соединение и iOS — ручная проверка.

## Мобильный паритет: второй проход (чат, медиа, звонки)

- Текст сообщений: `parts/markdown/MessageText.tsx` + `MessageMarkdown.tsx` +
  `CodeBlock.tsx` + `messageText.styles.ts` — GFM-рендер без новых зависимостей:
  fenced code blocks всегда рендерятся как код (без схлопывания в `…`): пузырь
  с кодом получает фиксированную ширину 82%, блок скроллится горизонтально
  (`ScrollView` с `nestedScrollEnabled`), по вертикали код идёт в полную высоту
  и прокручивается общим списком сообщений; есть кнопка копирования через
  `expo-clipboard`; таблицы тоже горизонтально скроллятся. Также заголовки
  h1–h6, маркированные/нумерованные списки, цитаты, горизонтальные правила,
  inline code, bold/strikethrough, markdown-ссылки и голые http(s)/mailto-ссылки
  через `Linking.openURL` (небезопасные схемы не кликабельны), markdown-картинки
  (block-level `![alt](url)`: remote `http(s)` грузятся только по тапу
  «Load external image» — защита read-receipt как в вебе, `data:` до 200 КБ
  рендерится сразу). Вместо `[encrypted message]` показываются причины
  `message.undecryptable`/`identityPending`/`ownIdentityChanged` и индикатор
  незашифрованного сообщения.
- Действия над сообщением: в `MessageActionSheet` добавлены `Copy`
  (`expo-clipboard` → `Clipboard.setStringAsync`, ошибка →
  `message.copyTextFailed`), `Block user` (`blockUser` из shared API для
  не-своих sent-сообщений) и `Select` (старт мультивыбора с выделенного
  сообщения); `SelectedMessageActions` читает `messageEditTTL`/
  `messageDeleteTTL` через `fetchServerConfig` и передаёт `canEdit`/`canDelete`
  в `MessageActionSheet`, который скрывает Edit/Delete при `-1` (запрещено) или
  истёкшем окне и показывает их при `0` (без ограничения).
- Мультивыбор и массовое удаление: `useMessageSelection` (режим выбора,
  переключение только своих сообщений, `deleteSelectedMessages` из shared,
  подтверждение через Alert) + `ChatSelectionBar` в заголовке чата, кнопка
  выбора в `ChatHeaderBar`, чекбоксы в `MessageBubble` в режиме выбора.
- Подтверждение смены identity: `parts/IdentityChange.tsx` —
  `collectIdentityChanges` (группировка по отправителю), `IdentityChangeBanner`
  с Confirm-модалкой (fingerprints через `identityFingerprint`,
  `trustSenderIdentity`), notice в таймлайне (`collectIdentityChangeEvents` из
  shared) на первом сообщении с новым ключом.
- Треды: ссылка в пузыре показывается только при существующем треде и с
  количеством ответов; создание треда — действие «Создать обсуждение» в
  `MessageActionSheet`, `threadsByParent` приходит из `useMobileThreadOpener`
  (загрузка из storage + `subscribeChanges`).
- Закреплённые: кнопка 📌 в заголовке с количеством, `PinnedMessagesModal`
  (`loadPinnedMessages`, авторы/время/превью, Unpin через `actions.togglePin`).
- Поиск: клик по результату `SearchScreen` открывает чат и передаёт
  `focusMessageId`; `useFocusMessageLoader` догружает старые страницы, пока
  сообщение не появится, список скроллит к нему (`scrollToIndex` +
  `onScrollToIndexFailed`) и подсвечивает пузырь.
- Редактирование: `useChatComposerState` использует shared `chat/editor`
  (`buildEditingMessage`/`removeExistingFile`/`removeExistingLocation`) и
  передаёт `filesToRemove`/`clearLocation` в `doEditMessage`; в композере
  показываются существующие вложения/локация с кнопками удаления, reply-превью
  показывает вложения/локацию.
- Медиа: галерея `parts/ImageLightbox.tsx` (горизонтальный FlatList с
  пейджингом, счётчик N/M, close) с URIs, собранными `MessageAttachment`;
  кнопка «Сохранить офлайн» и статус «Сохранено офлайн» для вложений;
  `Story`/видео-постер уже были.
- Прямые звонки: `CallScreen` сворачивается (call-minimize) в компактный
  CallBar в `ChatBottom` (Return/Hangup); входящий звонок можно отложить
  (`onSnoozeIncoming`) — `IncomingCallBanner` в чате и списке чатов с
  Accept/Decline/Return.
- Групповой call-push: `FastChatNotice` для `callKind=group` показывает
  действие «Join» (`fastchat://call/<id>?action=join&chatId=...`), которое
  через `links.ts`/`useNotificationDeepLinks` открывает чат и запускает
  `groupCall.join()` (`groupJoinRequest` + `useGroupJoinRequest`). Для direct
  остаются Accept/Decline.
- Админка: в `AdminChats` сообщения чата листаются курсором («Load older
  messages») с prepend старой страницы.
- Тесты mobile: 124 (добавлены `MessageText` (GFM-блоки/таблицы/картинки,
  длинный код без схлопывания и копирование кода),
  `MessageActionSheet` (Copy/Block/Select), `SelectedMessageActions`, `useMessageSelection`,
  `IdentityChange`, `PinnedMessagesModal`, `ImageLightbox`, `ChatComposer`
  editing, snooze/minimize в `CallScreen`, join-action в `links`,
  waveform/fallback в `AudioAttachment`). Waveform проверен на эмуляторе Pixel_7: нативное
  декодирование AAC через MediaCodec даёт разно-высотные синие полосы, без
  fallback-иконки.

### Мобильный дизайн-пасс (токены, bottom sheets, reduced motion)

- `mobile/src/platform/theme.ts` — общие токены цветов/отступов/радиусов/
  типографики/motion и `useReducedMotion` на `AccessibilityInfo`
  (`reduceMotionChanged`); ключевые экраны и компоненты переведены с
  разрозненных hex-литералов на токены.
- `MessageActionSheet` переделан в modal bottom sheet: затемнение фона, карточка
  превью сообщения, компактный ряд быстрых реакций, вертикальный список
  действий с иконками и отдельной destructive-группой (`Delete`, `Block`),
  компактное закрытие крестиком в верхней строке (без дублирующей широкой
  кнопки), `accessibilityRole="button"`/labels, `animationType="none"` при
  reduced motion.
- `AttachMenu` (`ChatComposerMenu.tsx`) — компактный bottom sheet с сеткой
  вложений 3×N без крупных плиток, иконками Ionicons, заголовком/закрытием и
  доступными подписями; `ChatComposer` получил focus-ring поля ввода, 44px
  touch-targets, токены и запись голоса в виде pill-строки с доступными
  кнопками.
- `ChatListScreen` — компактная шапка: заголовок/статус с точкой синхронизации
  и ряд круглых icon-only кнопок (primary `New chat`, Search, Sync, Profile);
  убраны debug-футер (`Accounts`/`user:`) и `Logout`; строки чатов — плоский
  список с разделителями вместо карточек, токены, empty-state с иконкой.
  Выход из аккаунта — в профиле (`AccountsCard`: `Logout` и
  `Log out all accounts`).
- `ChatHeaderBar` (`ChatScreenChrome`) — icon-only кнопки Ionicons
  (back, call, select, settings) и бейдж закреплённых; `MessageBubble`,
  `ChatComposerTop`, `PinnedMessagesModal`, `OsmMap` и `MessageActionSheet`
  переведены на Ionicons и токены (замок/глаз/вложения/location/статусы
  доставки). Иконка закрепления оставлена прежней `📌` (в шапке, бейдже
  пузыря и меню действий): Ionicons `pin` читался как геометка. В списке
  чатов нет inline-кнопок Pin/Unpin: у закреплённых только статичный маркер
  `📌`, а долгое нажатие (350 мс) на строку открывает bottom sheet
  `ChatListActionSheet` с пунктом `Закрепить`/`Открепить` (задел под будущие
  действия над чатом).
- Дизайн входа: `ServerAddressScreen` и `LoginScreen` — общий auth-макет с
  логотипом-бейджем, иконками в полях, подписями, токенами и состояниями
  disabled/pressed.
- `GroupCallBanner` больше не показывает постоянный баннер недоступного
  call-сервера: при выключенном/неподдерживаемом LiveKit баннер скрыт, кнопка
  группового звонка в шапке остаётся приглушённой и по нажатию показывает
  Alert с причиной (`call.error.livekitDown`/`call.error.botMember`).
- `CallBar` в `ChatBottom`, `IncomingCallBanner`, `GroupCallBanner` и
  `AudioAttachment` переведены на токены; CallBar показывает аватар-иконку,
  имя/статус, Return и Hangup; waveform аудио подсвечивает проигранные полосы
  по `currentTime/duration`.
- Тесты mobile: 124 (доступные bottom sheet, reduced motion, AttachMenu,
  отложенное открытие чата после sync в `openStoredChat`, менеджер загрузок
  вложений, E2EE-файл с ciphertext-размером, APK MIME поверх `application/zip`,
  fallback open/share, профиль/аккаунты/уведомления и back-stack); web: новый
  тест `useReducedMotion` и Escape-закрытие контекстного меню.

### Фоновые звонки и CallKeep (граница веб-паритета)

- Входящий direct/group call в фоне покрыт push-уведомлением: `FastChatNotice`
  использует канал `fastchat_calls` (`category=call`) и действия Accept/Decline
  для direct и Join для group; deep links `fastchat://call/...` обрабатываются
  `useNotificationDeepLinks` → `useMobileCall.handleAction` (сверка
  `GET /api/calls/current` перед accept/reject) или `groupJoinRequest` →
  `groupCall.join()` в открытом чате. Тап по уведомлению открывает чат, где
  сверка/SSE поднимают `CallScreen`.
- Нативный экран звонилки (CallKeep/ConnectionService) и foreground-service
  для удержания звонка при заблокированном экране — мобильно-специфичная
  возможность, которой нет в веб-клиенте; в рамках паритета с вебом она не
  реализуется (задокументировано как вне веб-паритета). Активный звонок при
  открытом приложении показывает `CallScreen` (direct/group) с
  minimize/CallBar; при сворачивании приложения Android может приостановить
  медиа-поток — для продакшена на реальных устройствах потребуется
  foreground-service (вне объёма веб-паритета).

## Мобильный композер и потоковые вложения

- `mobile/src/screens/chat/ChatComposer.tsx`: Ionicons, кнопка-скрепка с меню
  File/Photo/Video/Audio/Camera/Location, TextInput 1–6 строк, Send/Check при
  `canSend`, неактивная Mic-заглушка при пустом поле, баннеры reply/edit, чипы
  вложений с превью/размером.
- `useMobilePendingFiles` открывает «Фото»/«Видео» через
  `ImagePicker.launchImageLibraryAsync`, «Файл»/«Аудио» — через
  `File.pickFileAsync`; аватары — `mobile/src/app/pickImage.ts`.
- React Native не поддерживает `new Blob([ArrayBuffer])`, поэтому вложения
  передаются как `MobileFileBlob` (`mobile/src/platform/mobileFile.ts`) —
  uri-backed обёртка над `ExpoFile`, которую RN FormData загружает с диска.
- `platform/crypto.ts` реализует `hashBlob`/`hashAndEncryptFileBlob`/
  `encryptFileBlob`/`decryptFileBlob` потоково через `FileHandle` (чанки
  `FILE_CHUNK_SIZE`, magic/длина/теги как в shared `file-crypto`), временные
  файлы — в `Paths.cache`; `platform/streamingFileCrypto.ts` (`decryptFileToFile`)
  расшифровывает скачанный зашифрованный файл на диск без загрузки в JS heap.
- `useMobileAttachment` качает файлы нативно (`File.downloadFileAsync` с
  Authorization), расшифровывает потоково, ограничивает параллельность двумя
  загрузками; `MessageAttachment` автогрузит только картинки ≤20 МБ, остальные —
  по «Load preview».
- Окна сообщений (`getWindowByChat`/`getOlderByChat`, последние 30) и
  инвертированный FlatList: `loadOlder` с ref-guard и префиксом старых строк
  без повторной расшифровки всего окна; SQLite сортирует по
  `julianday(json_extract(data,'$.createdAt'))`, поэтому порядок старых сверху,
  новых снизу.

## Мобильные runtime-фиксы после запуска на эмуляторе

- `KeySetupModal` показывает запрос shared-контроллера на подтверждение
  создания первого ключа/замены identity и вызывает `createNewKey`.
- `mobile/App.tsx` обёрнут в `SafeAreaProvider`/`SafeAreaView` из
  `react-native-safe-area-context`, иначе edge-to-edge Android перекрывает
  композер системной навигационной панелью.
- `platform/crypto.ts` переводит AAD из `Uint8Array` в UTF-8-строку для
  `react-native-libsodium` JSI (binding принимает только string AAD).

## Unified Push и нативные уведомления (mobile)

- `mobile/modules/fastchat-unified-push` — локальный Expo-модуль (Android):
  Kotlin `FastChatUnifiedPushModule` + `FastChatUnifiedPushService` на
  `org.unifiedpush.android.connector.PushService`. `android/build.gradle` —
  обязательное место для Gradle-файла: при корневом `build.gradle` Expo
  autolinking молча пропускал модуль, и `requireOptionalNativeModule` возвращал
  `null`. Endpoint сохраняется в SharedPreferences `fastchat_unifiedpush`
  (`endpoint_url/pubkey/auth/distributor`), события идут в JS через
  `Events("endpoint", "message", "registrationFailed", "unregistered")`.
- `FastChatNotice` рисует push-payload (`{title, body, tag, data}`) системным
  уведомлением в канале `fastchat_messages` из PushService, поэтому уведомление
  работает и при убитом процессе; PendingIntent открывает
  `fastchat://chat/<chatId>` с extras. Small icon берётся из
  `@drawable/notification_icon` (белый силуэт логотипа). Для E2EE пуш от
  сервера содержит отправителя (`title`/`data.fromNick`) и `chatName`, но не
  текст; пустой body в `FastChatNotice` заменяется локализованной заглушкой
  «New message»/«Новое сообщение» (с именем чата для групп). Каналы сохраняют
  анонимность: в пуш уходит имя канала без автора.
- `useNotificationDeepLinks` держит колбэки в ref и подписывается один раз на
  `enabled` (раньше эффект пересоздавался на каждом рендере, терял warm-start
  тап и повторно читал initial URL); `MainActivity.onNewIntent` вызывает
  `setIntent(intent)` до `super`, чтобы `Linking.getInitialURL()` видел новый
  deep link, даже если Expo-обёртка не успела отдать `url`-событие. Холодный
  старт с уведомления ждёт локальную строку чата: `openStoredChat` подписывается
  на изменения storage, дёргает `scheduleSync` и открывает чат, когда sync его
  сохранит (с отменой при новом переходе/смене аккаунта).
- `mobile/src/platform/push.ts` — адаптер к shared `PushPort` (режим
  `unifiedpush`): permission через `expo-notifications`, `subscribe` через
  нативную регистрацию, `getSubscriptionJSON` из сохранённого endpoint (с
  фоновой перерегистрацией у дистрибьютора), `unsubscribe` чистит кэш и
  дистрибьютора, `openUnifiedPushDistributor` запускает приложение
  дистрибьютора. Диагностика — `getUnifiedPushDiagnostics()` (permission,
  дистрибьюторы, saved/ack/stored distributor, endpoint).
- Нативный `register` не требует foreground Activity; выбирает дистрибьютор
  (явный → сохранённый → `io.heckel.ntfy` → первый установленный), сохраняет
  его и вызывает connector `register`. `getStoredEndpoint` не зависит от
  `getSavedDistributor`. При старте/возврате в приложение
  `useMobilePushNotifications` перерегистрирует тему у дистрибьютора (если
  ntfy переустановлен или его данные очищены — придёт новый endpoint), а
  подписка на бэкенде обновляется по событию endpoint; входящее сообщение
  будит `scheduleSync()`. Тап по локальному уведомлению
  (`notificationTapTarget`) открывает чат/тред или invite.
- SSE в фоне: `useMobileClient` останавливает `SseTransportController` при
  `AppState` не `active` (`applyAppStateToSse` в `platform/sse.ts`) и
  переподключает его с `scheduleSync` при возврате. Без этого открытый в фоне
  SSE держал сессию онлайн на сервере, и `SendPushForMessage` пропускал все
  Unified Push-подписки — ntfy-уведомления в фон не приходили.
- Экран «Notifications» из профиля (`NotificationsCard` +
  `usePushNotificationsCard`, сводная строка статуса в профиле): строки permission/дистрибьютор/тема и отдельный
  статус сервера (`Checking...`/`Subscription confirmed`/ошибка). Сервер
  проверяется идемпотентным `POST /api/push/subscribe`; пока он не подтвердил
  подписку, строка «connected» не показывается. 400 (старый сервер без
  поддержки `?up=1` или несовпадение `push.ntfy_url`) выводится красным с
  подсказкой обновить сервер/проверить `push.ntfy_url`; ошибки — красные,
  успех — зелёный. Кнопки по состоянию: Allow notifications только без
  permission; Connect/Retry при разрешённых уведомлениях без подтверждённой
  подписки; Send test notification шлёт реальный тестовый push через сервер
  (`POST /api/push/test`) и не вызывает `subscribePush`; Disconnect
  (DELETE подписки + unregister); Refresh реально перепроверяет permission и
  сервер (переподписывает существующий endpoint или запускает регистрацию у
  ntfy). При отсутствии дистрибьютора — Install ntfy (F-Droid), при
  установленном без темы — подсказка открыть ntfy один раз (Android не
  доставляет broadcast'ы stopped-приложению) и Open ntfy. Слушает событие
  endpoint и `AppState`.
- `expo-notifications` подключён через конфиг-плагин; `POST_NOTIFICATIONS`
  объявляется в `app.json` и плагином `withFastChatUnifiedPush`.
- Доставка ntfy: backend шлёт `X-UnifiedPush: 1` и raw Fast Chat JSON-тело на
  topic endpoint; ntfy не интерпретирует тело как обычный текст и не требует
  своего `{topic, message}` envelope. Endpoint ntfy несёт query `?up=1`
  (`https://ntfy.sh/<topic>?up=1`), бэкенд принимает его и сохраняет query при
  POST; HTTP `push.ntfy_url` запрещён валидацией. Logout удаляет подписку на
  бэкенде (транзакция revoke сессии) и вызывает локальный unregister.
  Тестовый push: `POST /api/push/test` через `Service.SendTestPush` шлёт
  payload всем подпискам пользователя (включая онлайн-сессии — пользователь
  смотрит в приложение) синхронно через `push.Service.SendToUserSync` и
  возвращает `{subscriptions, delivered, errors}`; эндпоинты в ответ не
  попадают. Карточка показывает ноль подписок или текст ошибки доставки
  красным, принятый сервисом push — зелёным. Это отличает локальное
  уведомление от реального пути сервер → ntfy → устройство.

Проверено на эмуляторе Pixel_4 (API 31) с реальным ntfy 1.25.2 и release
сборкой: автосоздание темы `https://ntfy.sh/up...?up=1`, подписка на бэкенде,
остановка SSE при уходе в фон (`/api/users/search` показывает `online:false`),
доставка системного уведомления фоновому живому процессу и при убитом
процессе, тап открывает нужный чат, возврат в foreground переподключает SSE
(`online:true`) и синхронизирует сообщения; disconnect → Open ntfy →
авто-переподключение и обновление карточки, старый сервер (v38) даёт красную
ошибку 400 и Retry, после обновления сервера Refresh переводит в Subscription
confirmed, Refresh без темы заново создаёт тему, тест-уведомление не вызывает
subscribePush, logout чистит подписку и prefs. До фикса фоновый процесс с
открытым SSE не получал push вовсе (сервер считал сессию онлайн). На Pixel_7
(API 37) дополнительно проверены гонка «Home → сообщение сразу» (push доходит)
и кнопка тестового push: `POST /api/push/test` 200 через ntfy (≈4.5 с),
системное уведомление `tag=fastchat-test`, зелёный статус в карточке. Реальное
устройство и iOS-APNs — ручная проверка.

## Иконка приложения, сплэш и уведомления (mobile Android)

- Иконка приложения и сплэш сделаны из веб-логотипа
  (`frontend/public/logo512.png`): `mobile/assets/icon.png` (1024, тёмный
  фон `#0f1115`), `adaptive-icon.png` (прозрачный foreground, логотип в
  безопасной зоне adaptive icon), `splash-icon.png`,
  `notification-icon.png` (белый монохромный силуэт).
- Нативные ресурсы `mobile/android/app/src/main/res`: adaptive icon
  `mipmap-anydpi-v26/ic_launcher{,_round}.xml` + `mipmap-*/ic_launcher_foreground.png`
  + legacy `mipmap-*/ic_launcher{,_round}.png` вместо дефолтных Expo webp;
  `drawable-*/notification_icon.png` (24dp белый силуэт);
  `drawable-*/splashscreen_logo.png` + `drawable/splashscreen.xml` (layer-list
  с фоном `#0f1115` и центрированным логотипом) вместо дефолтной серой сетки
  Expo; `Theme.App.SplashScreen` и `AppTheme` используют тёмный
  `windowBackground`, `colors.xml` содержит `splashscreen_background`,
  `ic_launcher_background` и `colorPrimary`.
- `mobile/app.json` синхронизирован: `icon`, `android.adaptiveIcon`,
  `splash`.

## Адрес сервера в мобильном клиенте

- Адрес backend не зашивается в APK: `mobile/src/platform/serverAddress.ts`
  хранит пользовательский адрес в SecureStore (`fastchat.serverAddress`),
  нормализует и валидирует URL (http/https, без userinfo/query/fragment).
- Без сохранённого адреса `App.tsx` показывает `ServerAddressScreen` до
  загрузки платформы; после сохранения платформа пересоздаётся с новым
  baseUrl. Смена адреса — карточка Server в профиле.
- Версии: клиент — `app.json` version (`mobileClientVersion`), сервер —
  `buildNumber` из `/api/config`; выводятся в профиле и на экране адреса
  (`formatVersionFooter`, аналог web VersionFooter).

[^41]: mobile/src/platform/theme.ts, mobile/src/screens/chat/MessageActionSheet.tsx, mobile/src/screens/chat/parts/ChatComposerMenu.tsx, mobile/src/screens/chat/ChatComposer.tsx, mobile/src/screens/chats/ChatListScreen.tsx, mobile/src/screens/chat/parts/ChatBottom.tsx, mobile/src/screens/chat/media/AudioAttachment.tsx, mobile/src/screens/call/IncomingCallBanner.tsx, mobile/src/screens/call/GroupCallBanner.tsx — токены, доступные bottom sheets, reduced motion, persistent call bar и прогресс waveform.
