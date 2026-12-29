# Состояние работ

Единственный файл о том, где сейчас проект и что делать дальше. Новая сессия
(на любом компьютере) поднимается по нему за один ход: здесь состояние, планы,
точки входа и грабли. Историю сессий и отчёты ревью не храним — они отработаны.

- Обновлено: 2026-12-29 (настройки TTL сообщений в админке, web-only админка, удаление админки из mobile).
- Ветка: `master` (последний коммит — `git log -1`).
- Счётчики сборок: актуальные значения — в `backend/VERSION` и `frontend/VERSION`;
  оба файла принадлежат pre-commit хуку — руками не править.

## Первый запуск на новом компьютере

```sh
make setup   # core.hooksPath -> .agents/wiki/bin/hooks (гейты вики + бамп версий)
make lint    # golangci-lint + shared biome/eslint/tsc + frontend biome/eslint + ruff + mypy
make test    # go test -race + vitest
```

`make setup` обязателен: без него коммит пройдёт без wiki-гейтов и без
автобампа `VERSION`. Проект — Go 1.26 (backend) + React/TS (frontend) + Python
(SDK, плагин, вики-скрипты).

## Что уже сделано (крупными блоками)

Подробности — в вики `.agents/wiki/wiki/index.md` (генерируется:
`python3 .agents/wiki/bin/generate-index.py`). Не пересказывать код в этом файле:
вики — источник правды по архитектуре.

| Блок | Состояние | Страница вики |
|---|---|---|
| Каналы: роли, публичный/приватный режим, ники, инвайты, боты-админы, UI | готово | `mod-channels` |
| E2EE: pairwise-конверты, AAD, бэкап, ротация | готово | `mod-e2ee` |
| Федерация: подписи, catch-up, DLQ, политика пиров, ключи в БД | готово | `mod-federation-policy` |
| Версии сборок и баннер обновления | готово | `mod-build-deploy` |
| Версия клиента и обновление без Ctrl+R | готово | `mod-frontend` |
| Анонимность автора в каналах (вариант B): payload v4, ключ канала, конверты админов | готово | `mod-channels-deferred-anonymity` |
| Федерация каналов: `@handle@domain`, подписка на удалённый канал, реплики | готово | `mod-channels` |
| Просмотры каналов: `messages.view_count` вместо per-reader `readBy` | готово | `mod-channels` |
| Резервирование старого ника при переименовании канала (30 дней, `reserved_at`) | готово | `mod-channels` |
| CodeQL в CI | готово — отдельный workflow уже сканирует Go/JS/TS/Python; локальные `scripts/codeql-*.sh` оставлены ручным инструментом | `mod-build-deploy` |
| Багфиксы каналов: имя/маршрут `/channel/<id>`, отзыв инвайтов, поиск каналов (локальный и федеративный), отступы кнопок меню аккаунта; запрет звонков в каналах и plaintext для публичных каналов; UI добавления бота-админа и правка E2EE-постов канала в обоих BotSDK | готово | `mod-channels`, `mod-frontend`, `mod-group-calls`, `mod-sdk` |
| Стабильность e2e: общий layout чат-маршрутов (без ремаунта `ChatPage`) и создание первого ключа без reload | готово | `mod-frontend` |
| UI аккаунтов: полноэкранный Drawer с тематическими подменю без `@` и без дубля версии; постоянный маркер смены ключа подписи в хронологии | готово | `mod-frontend`, `mod-e2ee` |
| Общая библиотека `@fastchat/shared` (npm workspaces): типы, утилиты, API, крипто-протокол и жизненный цикл ключей за портами; веб-адаптеры в `frontend/src/platform` | готово | `mod-shared`, `mod-frontend` |
| Storage + sync core в `@fastchat/shared`: контракты репозиториев и транзакций, optimisticWrites, deltaApplier, syncEngine и outbox-раннеры; IndexedDB-адаптер в `frontend/src/platform` | готово | `mod-shared`, `mod-client-storage` |
| Message/file pipeline в `@fastchat/shared`: шифрование/расшифровка сообщений и каналов, подготовка вложений за портами translator/notifications/network/crypto | готово | `mod-shared`, `mod-e2ee` |
| Session-утилиты и SSE-диспетчер в `@fastchat/shared`: active-token/merge/refreshDue за `AuthStoragePort`, headless-контроллер сессии, доменный процессор SSE-событий; веб-хуки остаются обвязкой | готово | `mod-shared`, `mod-frontend` |
| Доменные контроллеры чатов в `@fastchat/shared`: `useMessageSender`, `useGroupSettings`, `useThreads`, `useMessages`, read statuses, pin/list/submit/editor/search, `useChatPageState`/`useChatLifecycle`/`chatPageAssembly`, `utils/chat.ts` за портами translator/notifications/network/files | готово | `mod-shared`, `mod-frontend` |
| Backend push transport ntfy/Unified Push: `push.ntfy_url` в конфиге (по умолчанию стандартный `https://ntfy.sh`), allowlist endpoint'ов под этим URL, HTTP POST payload'а на topic-endpoint, API подписки без WebPush-ключей для ntfy; shared `PushPort` поддерживает режим `unifiedpush` | готово | `mod-shared`, `mod-build-deploy` |
| SSE-транспорт, логика звонков и мелкие контроллеры в `@fastchat/shared`: `SseTransportController` за `SseTransportPort`, `PushNotificationController` за `PushPort`, `TypingController`, `PendingFileUrlTracker`/создание вложений, `locationPicker` reducer, загрузка `serverConfig`; call signaling/state/endings/UI/store, group-call keys/key-exchange/policy и `handleCallEvent` в `shared/calls` | готово | `mod-shared`, `mod-frontend` |
| Каркас React Native `mobile/`: Expo dev builds, SQLite `StoragePort` (контрактные тесты на `node:sqlite`), SecureStore `AuthStoragePort`, JSI libsodium + quick-crypto `CryptoPort`, files/fileCache/fileLifecycle/events/locks/network/translator, fetch-SSE транспорт, `createMobilePlatform()`, `MobileSessionController`/`useMobileClient`, фоновая задача outbox (`expo-background-task`) | готово | `mod-shared`, `mobile/README.md` |
| Мобильный паритет: чат с действиями над сообщениями (reply/edit с удалением существующих вложений/локации, delete, reactions, forward, pin, retry, cancel), inline-клавиатура ботов (callback/URL-кнопки), счётчик просмотров каналов, GFM-рендер (код-блоки/заголовки/списки/цитаты/таблицы/выделение/ссылки/картинки с загрузкой по тапу), Copy/Block user в меню сообщения, мультивыбор и массовое удаление, TTL для edit/delete, подтверждение identity и notice смены ключа, закреплённые (📌 модалка), поиск с переходом к сообщению, галерея фото, «Сохранить офлайн», настройка тредов (ссылка только при наличии, создание из меню), read-receipts, typing, пагинация сообщений/тредов, геолокация, отправка вложений через `File.pickFileAsync`, плееры/постеры видео (`expo-video`, `expo-image`), аудио и waveform (`expo-audio` + нативный MediaCodec-декодер в `fastchat-unified-push`), камера фото/видео (`expo-camera`), запись голосовых (`expo-audio`, до 300 с), прямые звонки 1-1 (сворачивание в CallBar, snooze входящего) и групповые E2EE звонки (`@livekit/react-native` + `@livekit/react-native-webrtc` вместо Web Worker, `RNKeyProvider`/`RNE2EEManager`, `AudioSession`, `GroupCallBanner`/`GroupCallScreen`, `GroupCallBus` из SSE, `LiveKitReactNative.setup` в `MainApplication.kt`; 1-1: исходящий/входящий/активный экран, mute/camera/switch camera/hangup, сверка `GET /api/calls/current`, SSE-события звонков), превью/Open/Share вложений, аватары профиля/групп/каналов; каналы (создание, поиск/подписка, настройки, роли, инвайты, deep links); группы; превью чатов; профиль, аккаунты, сессии, blocked users; локальный PIN/авто-lock, key backup/recovery, key rotation, fingerprint; локализация ru/en с выбором языка; wiring `PushNotificationController`, уведомления через `Alert` | готово | `mod-shared`, `mobile/README.md` |
| Мобильный Android: `expo prebuild`, debug APK на эмуляторе Pixel_4 (API 31), синхронизация версий Expo SDK 58 (`react-native@0.88.2`, `react-native-safe-area-context`), экран подтверждения создания ключа E2EE, исправлены safe-area/edge-to-edge и AES AAD-строка для libsodium JSI, Maestro smoke `make e2e:maestro:android` (регистрация → ключ → «Избранное» → сообщение) | готово | `mod-build-deploy`, `mobile/README.md` |
| Мобильный recovery ключей: shared pending-replay recovery-needed, мобильный RecoveryScreen при первом входе без локального ключа и вход из Security | готово |
| Мобильный адрес сервера без хардкода: экран ввода адреса при первом запуске, адрес в SecureStore, проверка `/api/config`, смена адреса в профиле, версии клиент/сервер в UI | готово | `mod-shared`, `mod-build-deploy`, `mobile/README.md` |
| Мобильный профиль: grouped-настройки, аватар-шит, inline-редактирование имени, копирование ID, язык-шит, аккаунты/подтверждения, отдельный экран уведомлений, исправленные возвраты back | готово (APK 59, тесты 119) | `mod-shared`, `mobile/README.md` |
| Локальный нагрузочный стенд: `backend/cmd/loadtest` (seed/run сценариев smoke/read/write/mixed/sse/files/limits, JSON-отчёт, метрики SSE и CPU/RSS), `config/loadtest.yaml` и `config/loadtest-limits.yaml`, цели `make backend:loadtest:*`, защитный монитор `scripts/loadtest-monitor.sh` | полный прогон 2026-12-25 (~57 мин, 150 users/17 chats/8000 msgs) выполнен: read-100 1193 rps (read-150 плато 1191 rps, p95 110 мс), write-75 1168 rps (send p95 58 мс), mixed-50 20 мин 328 rps (send p95 815 мс), soak-50 20 мин 275 rps (send p95 1055 мс), SSE-1024 2 отправителя p99 21.5 мс/3.23 млн событий, 0 сетевых ошибок/OOM; БД max 369 MiB, WAL max 146 MiB; ограничения (один инстанс, без федерации/звонков/HTTPS/push) и следующие шаги — в `docs/LOADTEST.md` | `docs/LOADTEST.md` |
| Багфикс по итогам loadtest: `PATCH /api/chats/{id}/messages/{messageId}` принимает text-only тело (`omitempty` в `DecodedEditRequest`) | готово, регрессионный тест `TestEditMessageAcceptsTextOnlyBody` | `mod-backend` |
| Mobile code blocks: длинный fenced-код всегда виден (без заглушки `…`), горизонтальный скролл в пузыре фиксированной ширины 82%, вертикально прокручивается общим списком сообщений, кнопка копирования (`expo-clipboard`), таблицы тоже скроллятся | готово (APK 62) | `mod-shared`, `mobile/README.md` |
| Инлайн-кнопки ботов (web + mobile): адаптивные крупные кнопки (flex-вес по длине подписи, перенос строк/подписей, безопасные touch-targets), общие shared-хелперы `inlineKeyboard*`, Telegram-подобная панель активной клавиатуры последнего сообщения у поля ввода в web (`activeInlineKeyboard`, keyboard скрыт в пузыре этого сообщения), URL/callback и блокировка клавиатуры на время запроса | готово (shared 85, frontend 1364, mobile 125; APK 67 опубликован) | `mod-frontend`, `mod-shared` |
| Окно информации о чате (web + mobile): тап по заголовку открывает вкладки Файлы/Видео/Аудио/Геолокации/Ссылки + участники/профиль; данные агрегируются из локально загруженных сообщений (offline-first), без нового API | готово, тесты web/mobile | `mod-shared`, `mod-frontend` |
| Личные отображаемые имена (алиасы): `box_seal`-blob на сервере (`contact_aliases`, FK на `users`, `/api/users/me/aliases`, поле `contactAliases` в `/api/sync`), расшифровка на устройствах, редактор в информации о чате и отображение в списке/шапке/сообщениях/push (web SW + нативный alias-map на mobile) | готово, тесты backend/shared | `mod-bots`, `mod-shared`, `mod-frontend` |
| @упоминания: ids упомянутых в `messages.mentions` (без чтения текста сервером), `mentionCount` в sync, mention-push, парсинг/подсветка `@username`/`@ник` и `@`-бейдж в web/mobile; обновление/очистка mentions при редактировании (включая федерацию) | готово, тесты backend/shared/frontend/mobile | `mod-bots`, `mod-shared`, `mod-frontend` |
| Screen sharing: web-групповые звонки (`getDisplayMedia`/LiveKit ScreenShare, E2EE, on/off, отключение при audio-only); mobile Android MediaProjection + foreground service permission + удалённый ScreenShare-трек; iOS — `ScreenCapturePickerView`/ReplayKit + Expo config plugin `withIosScreenBroadcast.js` с нативным Broadcast Upload Extension (`FastChatBroadcast`, Swift `SampleHandler`/`SampleUploader`/`SocketConnection`, App Group/entitlements, `RTCAppGroupIdentifier`/`RTCScreenSharingExtension`, embed `.appex`) | web + Android готово, тесты mobile (iOS-тест picker); iOS-интеграция в репозитории, сборка/проверка на macOS/Xcode — ручной шаг | `mod-group-calls`, `mobile/README.md` |
| Mobile crash fix: `MobileChatScreen` рендерится через JSX (а не прямым вызовом функции в `MobileApp`) — устранён `Rendered more hooks than during the previous render` при открытии чата | готово, тесты mobile 125 (APK 67) | `mod-shared` |
| Ревью 2026-12-26 (клиенты, полное закрытие): SDK TS/PY (TOFU-пины identity и получателей, `fcbenc:v2` с привязкой chat/message и подписью identity, таймауты/лимиты потоков, валидация BotContent, ключи enableE2EE), Hermes/DSH (fail-closed авторизация, лимиты/TTL вложений, HTTPS, temp-файлы, очереди/retry), shared/frontend (пин ключей каналов и v4-постов, TOFU-подтверждение смены ключа получателя, подпись account-key identity, композитные ключи IndexedDB v5, атомарные точечные обновления, SSRF/URL-проверки, очистка вложений, подтверждения, пароль бэкапа 12+), mobile (исключение БД из бэкапов, SecureStore для фонового токена, композитные ключи SQLite, nonce+подтверждение deep-link звонков, очистка/шифрование вложений, error boundary, подтверждения, кэш расшифровки), backend intent-idempotency групп (миграция `00028`) и account-key identity signature (миграция `00029`) | готово, `make lint` и `make test` зелёные (backend race — 18/18 пакетов) | `mod-e2ee`, `mod-frontend`, `mod-channels`, `mobile/README.md`, `sdk/*/README.md` |
| Ревью 2026-12-26 (финальный добор Low/Medium): mobile шифрует `meta`/кэш/outbox/`pending_blobs` ключом из SecureStore (XChaCha20-Poly1305, ленивое чтение legacy plaintext), push payload подписывается HMAC подписки (`00030`, проверка в web SW и Android `onMessage`), direct-call SDP offer/answer подписываются identity-ключом и проверяются по пину на обоих концах (shared signer + backend/federation relay + /api/calls/current), fail-closed геттеры store получили error-aware `...E` варианты, все сервисные/транспортные вызовы перечисленных bool-геттеров переведены на них с пробросом ошибки БД, удаление чата двухфазное (скрытие + батчи сообщений), busy-проверка групповых звонков идёт батчем чатов и ограниченным pipeline к SFU | готово, `make lint` и `make test` зелёные | `mod-store`, `flow-call-setup`, `mod-e2ee`, `mod-group-calls`, `mod-shared` |
| UI чатов (web + mobile): разделители дат по дням (как в вебе) в мобильных `ChatMessageList`/`ThreadScreen`, плавающая кнопка «вниз к последнему сообщению» при прокрутке вверх в web и mobile, переводы и тесты | готово, `make lint` и `make test` зелёные | `mod-frontend` |
| Deslop-уборка mobile: `SqliteExecutor` вынесен в `sqliteTypes.ts` (разорван цикл миграций и storage), хуки чата перенесены в `chat/parts/hooks/`, native-мост Unified Push добавлен в allow как осознанно тонкая поверхность; тест `aliasCrypto` больше не флейкает на подмене последнего байта base64url | готово, `make deslop`, `make lint` и `make test` зелёные | `mod-build-deploy` |
| Паритет mobile ↔ web: обязательный backup gate и recipient-key confirmation, сила backup-пароля и recovery-предупреждения, PIN только с backup + inactivity/background-таймеры; app-level групповые звонки с глобальным экраном/баром, переключением звонков, GroupCallCard и адаптивным layout 1/2/3+ (focus, PiP, filmstrip, активный говорящий); права pin/delete и удаление чата из списка; presence/bot-индикаторы, active inline keyboard panel, channelAuthorUnverified, identity/location в тредах, черновики; приватная загрузка карты и кэш геолокации, app-level аудиоплеер (переживает уход из чата, останавливается при смене аккаунта/локе) и иконки медиа/канала в списке; login resend/displayName/компактный выбор языка до входа, очистка локальных ключей/истории/кэша при выходе и выходе из всех аккаунтов, Android edge-to-edge keyboard padding (композер не перекрывается клавиатурой), foreground service + retry для скачивания вложений в фоне, обновление роли админа, rotate peer key, пагинация и refresh/поля audit в админке; тесты P0-механизмов и админки | готово, `make deslop`, `make lint` и `make test` зелёные | `mod-frontend`, `mod-shared`, `mod-e2ee`, `mobile/README.md` |
| Ревью 2026-12-26 (клиенты, начало): окно refresh `60m` (больше не 3 дня при 24ч токене) — остановлен цикл ротации на mobile/web; group-call identity по `userId` (ротация токена не рвёт звонок); dsh-fastchat default-deny allowlists с `"*"` и молчаливым игнором чужих, README обновлён | готово, тесты refresh/checker зелёные | `mod-frontend`, `mobile/README.md` |
| Ревью 2026-12-26 (бэкенд, добор Low/Info): атомарные edit сообщения с вложениями/mentions/markup, атомарный `admin-patch-user`, атомарный replay dead-letter, push-очередь вместо drop при >8, батч подписок push, запрет переноса чужой push-подписки, таймаут `push/test`, per-peer async outbox drain, проверка конвертов/санитизация карточек федеративных звонков, лимит federated call-invite, кэш/лимитер поиска каналов с санитизацией карточек, лимит/валидация block-list, скрытие аватара при блокировке, durable key-loss guard, opt-in OpenAPI/docs + guard-тест Security, уведомление long-poll ботов, `GetPeerKeyE`/fail-closed блокировки, атомарные username/invite/боты, DELETE 404 в outbox, POST без inline retry, SSRF-диапазоны, атомарный replay DLQ | готово, `make backend:lint` и `go test ./...` зелёные | `mod-backend`, `mod-federation-policy`, `mod-group-calls` |
| Ревью 2026-12-26 (бэкенд, финальный добор): per-peer лимит поиска пользователей, резервирование мест группового звонка до подключения клиента, лимит нажатий inline-кнопок, атомарный аудит peer keys, admin-reset версии мастер-ключа, предупреждение об отсутствии SMTP, opt-in OpenAPI/docs, документация трест-модели/квот TURN | готово, `make backend:lint` (0 issues), `go test ./...` зелёные | `mod-backend`, `mod-federation-policy`, `mod-channels-deferred-anonymity` |
| Ревью 2026-12-26 (бэкенд, волна B2): присутствие без гонки reconnect, ключи групповых звонков только от `RekeyBy` с проверкой конвертов/версии и сохранением на реплике, валидация ICE-серверов от пира, kick забаненного из групповых звонков, санитизация поиска пользователей/каналов от пира, durable-прин ботов и ошибка БД на SSE-heartbeat не рвёт потоки, батчевая чистка сессий | готово, `make backend:lint` и `make backend:test` зелёные | `mod-group-calls`, `mod-store`, `mod-backend` |
| Ревью 2026-12-26 (бэкенд, волна B1): канонизация доменов федерации и singleton-политика (fail-closed, миграция `00025`), проверки `CanPost`/payload/членства/файлов/typing/push во входящей федерации, маскирование анонимности каналов (`lastMessage`, typing, `create-thread`, fed-треды) и обязательная ротация ключа канала при снятии админа (миграция `00026`), safety lag sync/catch-up и clamp `ServerNow`, атомарные инвайты/username/регистрация, боты только владельцем канала и авто-понижение ботов, `geolocation=(self)`, read/write дедлайны и IPv6/SSE-rate-limit, `max_user_storage_bytes`, durable-очистка токенов root-бота (миграция `00027`) | готово, `make backend:lint` и `make backend:test` зелёные | `mod-federation-policy`, `mod-channels-deferred-anonymity`, `mod-backend` |
| Store refactor: 19 доменных интерфейсов `backend/store/repository` (Users/Auth/Presence/Admin/Chats/Invites/ChannelKeys/Messages/Threads/Reads/Reactions/Pins/Files/Bots/Push/Blocks/GroupCalls/Federation/Aliases), SQLite-адаптер `Store.Repositories()`, сервис работает только через `repository.Repositories` (`NewWithRepositories`), контрактный тест для будущего PostgreSQL; FK для `contact_aliases` | готово, тесты store/repository/service | `mod-store` |
| Федеративные бот-чаты: inline-клавиатуры и геолокация проходят через федеративный протокол (create/edit/catch-up/relay), `ErrBotAttachmentRemote` для них снят | готово, тест `TestFederatedBotMessageKeepsKeyboardAndLocation` | `mod-bots`, `mod-federation-policy` |
| Hermes approval: карточка использует лимит Fast Chat 10000 рун (без `...`), длинные сообщения режутся на чанки, кнопки подтверждения заявлены явно; очистка `replyMarkup` после нажатия покрыта тестом | готово в репозитории; `[manual]` обновить плагин и перезапустить gateway на машине с Hermes | `mod-bots` |
| Мобильные вложения и композер: `MobileFileBlob` (uri-backed вместо `new Blob`), потоковые hash/encrypt/decrypt и нативное скачивание без OOM, лимит 2 загрузок, lazy-превью, окна сообщений SQLite по `julianday` и инвертированный список, композер с Ionicons/меню вложений/галереей фото и видео/Mic-заглушкой | готово (проверено на эмуляторе: выбор и отправка фото, пузырь без ошибок расшифровки) | `mod-shared`, `mobile/README.md` |
| Мобильный Unified Push + нативные уведомления: локальный Expo-модуль `modules/fastchat-unified-push` (Gradle-файл в `android/`, autolinking работает), `PushService`, авторегистрация у ntfy/дистрибьютора без Activity, endpoint-кэш и перерегистрация при старте/возврате, прием `?up=1` на бэкенде (нужен сервер ≥v40), `expo-notifications` канал/permission/handler, карточка в профиле (статус сервера отдельно от темы, Install/Open ntfy, Allow/Connect/Retry/Send test/Disconnect/Refresh, красные ошибки 400/таймаут/сеть, Refresh реально синхронизирует), реальный тестовый push `POST /api/push/test` (синхронная доставка по подпискам, карточка показывает ноль подписок/ошибку доставки), остановка SSE в фоне (`applyAppStateToSse`), тап по уведомлению → чат/invite, logout cleanup | готово (проверено на эмуляторах Pixel_4 API 31 и Pixel_7 API 37 с реальным ntfy 1.25.2 в release: тема, подписка, SSE закрывается в фоне (`online:false`), доставка push фоновому живому процессу и убитому процессу, гонка «Home → сообщение сразу», кнопка тестового push доставляет системное уведомление, тап открывает чат, возврат в foreground переподключает SSE, disconnect/reconnect, ошибка v38→Refresh после обновления сервера; реальное устройство и iOS — вручную) | `mod-shared`, `mod-build-deploy`, `mobile/README.md` |
| Настройки TTL сообщений: `/api/admin/settings` (GET/PUT, audit `settings.update`), таблица `server_settings` (миграция `00032`), приоритет БД → `message_edit_ttl`/`message_delete_ttl` → дефолт 300; режимы `>0` секунды / `0` без ограничения / `-1` запрещено; `/api/config` и server/federation edit/delete берут эффективные значения; web-вкладка «Настройки» в `/admin` (отдельный lazy admin-chunk + admin-локали), mobile-админка удалена; mobile скрывает Edit/Delete по `canEdit`/`canDelete` (включая `-1`) | готово (shared 102, frontend 1382, mobile 177; APK 63 926 749 B, SHA-256 `fd50a83cf6d90ec51d12657a1402f1751ee99159198ce9d5fae737d17bdb537f`, `message_id` `e7278d7042d24280949da69809d08603`) | `mod-admin`, `mod-frontend`, `mod-shared`, `mod-store` |

| Зум фото в лайтбоксе (web + mobile): pinch двумя пальцами 1..5×, панорамирование увеличенного изображения, сброс масштаба при смене фото; web дополнительно поддерживает wheel/ctrl+wheel и double-click 1×/2.5×, mobile использует единый responder-слой (pinch/pan/swipe без FlatList) и свайп фото при 1×; тесты `ImageLightbox.test.tsx` | готово (shared 102, frontend 1383, mobile 179; web build проверен; APK 63 931 277 B, SHA-256 `6d20430b114d5cea011efa54fa65556fb70ef736a332e1739151b425121a6889`, `message_id` `8dd43697b18f4791b03d3c5a74aebceb`) | `mod-frontend`, `mod-shared`, `mobile/README.md` |

| Исправление открытия APK-вложений на Android: `FastChatFileIntents` не отбрасывает intent при пустом `queryIntentActivities` (package visibility), грантит URI через `FileProvider` + `ClipData`, для APK есть fallback `ACTION_INSTALL_PACKAGE`; явные `<queries>` для `application/vnd.android.package-archive`; open/share используют текущую Activity; JS сначала открывает через `expo-file-system` preview и только при ошибке идёт в нативный мост, share — native с fallback на RN share | готово (shared 102, frontend 1383, mobile 182; APK 63 931 521 B, SHA-256 `413df6f74527fbcd6444d87cecb7c56b41131d16316c839497c168f74c3082fb`, `message_id` `f1376127950048a4a2a42839e05ea14d`) | `mod-shared`, `mobile/README.md` |

## Что осталось сделать

- Мобильный клиент (`mobile/`): осталось для полного паритета с вебом:
  - Unified Push на реальном Android-устройстве с установленным дистрибьютором
    (ntfy/UnifiedPush) и iOS-APNs путь (Unified Push на iOS не стандарт);
  - вне веб-паритета (задокументировано в `mobile/README.md` и
    `mod-shared`): нативный экран звонилки CallKeep/ConnectionService и
    foreground-service для удержания звонка при заблокированном экране;
    фоновые входящие звонки уже обрабатываются push-уведомлениями с
    Accept/Decline/Join через deep link; прямой 1-1 и
    групповой E2EE звонки реализованы и проверены на эмуляторе (Pixel_7 +
    LiveKit 1.14.1 в Docker: join, E2EE, публикация видео, mute/minimize/
    return/leave), screen sharing Android собран в APK 65 (MediaProjection +
    foreground service; реальный выбор экрана на устройстве не проверялся),
    но соединение двух реальных peer/многопользовательский звонок и iOS ещё не
    проверялись; iOS screen sharing интегрирован через config plugin
    `withIosScreenBroadcast.js` (Broadcast Upload Extension, App Group,
    ReplayKit) — остаётся собрать и проверить на macOS/Xcode с App Group
    capability в provisioning;
  - проверка permissions UI и доставки push на реальном устройстве с
    дистрибьютором;
  - компонентные/рендер-тесты экранов (сейчас 177 тестов в `mobile`: платформа,
    SQLite+shared optimistic writes/reactions, валидация, deep-links, реакции,
    локализация и её полнота, персистентность языка, render-тесты
    Login/Lock/NotificationsCard/InlineKeyboard/MobileAvatar/ProfileScreen,
    back-stack навигации; моки react-native/expo в `mobile/src/test/`);
  - сборка и проверка на реальном Android-устройстве и на iOS (`expo run:ios`,
    Xcode); iOS-часть и реальные устройства — ручной/внешний шаг.
  Остальные экраны и сценарии (чаты, сообщения, треды, вложения-просмотр,
  каналы, группы, профиль/секьюрити/бэкап/ротация, сессии, блокировки, инвайты)
  реализованы. Админка остаётся web-only: мобильные экраны и строки удалены.

### Продуктовые и технические приоритеты (2026-12-25)

Все пункты 1–7 плана выполнены (строки выше): адаптивные inline-кнопки,
информация о чате, зашифрованные алиасы (включая push), @упоминания (включая
редактирование), screen sharing (web + mobile Android/iOS-ветка), репозитории
store под PostgreSQL и федеративные бот-чаты.
Исходный план — в `~/.opencode/plan/fastchat-backlog.md`; для истории:

1. Инлайн-кнопки ботов в web и mobile в стиле Telegram (крупные, адаптивные,
   панель у поля ввода).
2. Окно информации/опций чата по тапу на заголовок, вкладки файлов/видео/
   аудио/геолокаций/ссылок.
3. Личное отображаемое имя собеседника (локально + синхронизация, в идеале
   шифрованное на сервере).
4. @упоминания и уведомления о них.
5. Screen sharing в звонках; запись звонков — отдельным решением.
6. Архитектурный долг SQLite/store: разбиение `Store` на доменные репозитории
   (интерфейсы + SQLite-реализация + контрактные тесты) и FK/`REFERENCES`.
   Интерфейсы сразу проектировать как контракт под будущую PostgreSQL-реализацию
   (без протекания GORM/`*sql.DB`/диалекта), но сам PostgreSQL сейчас не
   добавлять: только как опциональная альтернатива для крупных инстансов, не
   замена SQLite по умолчанию.
7. Федеративные бот-чаты: поддержка inline-клавиатур и геолокации.
- Остальное — по новым задачам и результатам ревью.

## Правила работы

- `AGENTS.md` — обязателен к прочтению: режим только-чтения, запрет коммитов без
  разрешения, порядок исправления замечаний ревью, границы хода.
- Вики обновляется вместе с кодом (`wiki-update`), страница модуля — через
  `wiki-ingest`.
- Миграции: следующая свободная — `00033` (`00025_federation_policy_singleton`,
  `00026_chat_key_rotation`, `00027_message_secret_expiry`, `00028_chat_intents`,
  `00029_account_key_signature`, `00030_push_payload_secret`,
  `00031_restore_messages_chats_schema`, `00032_server_settings` уже заняты;
  следующая — `00033`).
  Нумеруются монотонно, `LatestVersion` в
  `backend/store/migrations/migrations.go` поднимается вместе с файлом.
- Проверки перед коммитом: `make lint`, `make test`, а перед ревью — ещё
  `make frontend:e2e`.

## Грабли окружения

- Go локально может быть старше/младше `go.mod` — команды запускать с
  `GOTOOLCHAIN=auto`, иначе сборка падает на версии.
- `make lint` иногда падает на устаревших `node_modules` (biome в `package-lock`
  новее установленного) → `npm install --no-audit --no-fund` в корне (npm
  workspaces) и в `sdk/typescript/`.
- Frontend-тесты на некоторых версиях Node падают в jsdom без `localStorage`;
  CI гоняет на Node 24.
- Допустимое предупреждение линтера: `react-hooks/set-state-in-effect` —
  осознанно оставлено, задокументировано в `frontend/eslint.config.mjs`.

## Где что лежит

| Что | Где |
|---|---|
| Вики (архитектура, решения, модули) | `.agents/wiki/wiki/pages/`, оглавление — `index.md` |
| Схема вики и правила цитирования | `.agents/wiki/SCHEMA.md` |
| Пользовательская документация | `docs/` (`COMPARISON*`, `DEPLOY.ru.md`, `sdk-conformance.md`) |
| Скриншоты для README | `docs/assets/screenshots/` |
| Правила для агентов | `AGENTS.md` |
| Планка проверок | `Makefile` (`lint`, `test`, `frontend:e2e`) |

Вне git и не восстанавливаются из репозитория: `docs/superpowers/` и
`docs/reviews/` (артефакты агентских скиллов, в `.gitignore`).
