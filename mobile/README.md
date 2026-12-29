# Fast Chat Mobile (Expo)

Нативный React Native клиент поверх `@fastchat/shared`. Пакет подключён как
npm workspace `mobile`.

## Запуск

```sh
npm install
# нативный dev build (нужны Android SDK / Xcode):
cd mobile && npx expo run:android
cd mobile && npx expo run:ios
# Metro для уже собранного dev build:
npm run start -w @fastchat/mobile
```

Адрес сервера в APK не зашит: при первом запуске (нет сохранённого адреса
в SecureStore) приложение показывает экран ввода адреса сервера, проверяет
`/api/config` и сохраняет адрес локально. Сменить адрес можно в профиле
(карточка Server). Для локальной разработки на эмуляторе введите
`http://10.0.2.2:8080` вручную.
Postinstall `react-native-libsodium` (распаковка libsodium перед нативной
сборкой) разрешён через `allowScripts` в корневом `package.json`.

## Что уже реализовано

- каркас Expo dev builds (`app.json`, `App.tsx`, `index.ts`);
- `StoragePort` на SQLite (`src/platform/sqliteStorage.ts`, `expoSqlite.ts`) с
  контрактными тестами на `node:sqlite`;
- `AuthStoragePort` на `expo-secure-store` с синхронным in-memory зеркалом;
- `CryptoPort` на JSI `react-native-libsodium` + `react-native-quick-crypto` +
  `expo-crypto`;
- порты files/object URL registry, file cache/lifecycle, events, locks,
  notifications, translator, network (`@react-native-community/netinfo`);
- `SseTransportPort` поверх fetch-стрима с SSE-парсером;
- `PushPort` — нативный Unified Push мост: локальный Expo-модуль
  `modules/fastchat-unified-push` (Android, коннектор
  `org.unifiedpush.android:connector:3.3.5`) с `FastChatUnifiedPushService`
  (`PUSH_EVENT`), сохранением endpoint в SharedPreferences, каналом
  `fastchat_messages` и отрисовкой push-payload системным уведомлением даже при
  убитом процессе. `build.gradle` модуля лежит в `android/build.gradle` —
  иначе Expo autolinking молча исключает локальный модуль из сборки.
  Приложение само находит установленный дистрибьютор (приоритет ntfy
  `io.heckel.ntfy`), вызывает connector `register` без требования foreground
  Activity, получает тему вида `https://ntfy.sh/<topic>?up=1` и отправляет её
  на бэкенд (`/api/push/subscribe`). Регистрация повторяется при старте и
  возврате из фона, поэтому после открытия/переустановки ntfy тема
  пересоздаётся и переподписывается автоматически. Бэкенд принимает endpoint
  под `push.ntfy_url` (по умолчанию `https://ntfy.sh`, query `?up=1` сохраняется
  при отправке) и шлёт payload HTTP POST-ом с заголовком `X-UnifiedPush: 1`
  (raw body для дистрибьютора, без ntfy JSON-envelope). HTTP-база ntfy
  отклоняется при валидации конфига. При уходе приложения в фон SSE-транспорт
  останавливается (`applyAppStateToSse`): иначе сервер видел сессию онлайн и
  вообще не отправлял Unified Push; при возврате в foreground SSE
  переподключается и запускает `scheduleSync` (входящий пуш в фоне тоже будит
  sync). Кнопка «Send test notification» отправляет реальный тестовый push
  через `POST /api/push/test` (сервер синхронно передаёт payload в каждую
  подписку и возвращает число подписок/ошибки доставки) и показывает ноль
  подписок или ошибку красным, а принятый push — зелёным. Ротация endpoint при работающем приложении перерегистрируется на
  бэкенде из `useMobilePushNotifications`; тап по уведомлению открывает
  чат/тред или invite через `fastchat://chat/<id>` / join-link;
- медиа-вложения: `AudioAttachment` (`expo-audio`: play/pause, время, waveform
  из 28 реальных RMS-пиков через нативный Android MediaCodec-декодер
  `FastChatWaveform.kt` с fallback-иконкой, голосовые «Voice message · Ns» с
  перемоткой после окончания), `VideoAttachment`
  (`expo-video`: `useVideoPlayer` + `VideoView` с нативными контролами в
  модальном плеере; в пузыре `VideoPreview` с постером-кадром
  `generateThumbnailsAsync` через `expo-image`),
  камера `CameraCaptureModal` (`expo-camera`: фото `takePictureAsync`, видео
  `recordAsync`, переключение камеры и режима Photo/Video, пункт Camera в меню
  вложения), запись голосовых `useVoiceRecorder` (`expo-audio`,
  `RecordingPresets.HIGH_QUALITY`, лимит 300 с, таймер + Cancel/Send в
  композере, файл `voice-<N>s.m4a`). Плагины `expo-video`, `expo-audio`,
  `expo-camera` в `app.json`, разрешения CAMERA/RECORD_AUDIO в манифесте;
- звонки 1-1 (`src/calls/callManager.ts` поверх shared `callSignaling`/
  `callEndings` и `@livekit/react-native-webrtc`, `useMobileCall` +
  SSE-события `call_incoming/accepted/ended/ice`, сверка
  `GET /api/calls/current`, вибрация при входящем, `CallScreen`:
  Accept/Decline, Cancel, активный экран с `RTCView` remote/local и
  контролами mute/camera/switch camera/hangup, ended-сообщения; кнопка
  звонка в заголовке private-чата);
- групповые E2EE звонки (`src/calls/groupCallManager.ts` на
  `@livekit/react-native` + `@livekit/react-native-webrtc`: `RNKeyProvider` +
  `RNE2EEManager` вместо Web Worker, `AudioSession`, shared key
  exchange/`joinGroupCall`, `useMobileGroupCall` через `GroupCallBus` из SSE,
  `GroupCallBanner` над композером и `GroupCallScreen` с `VideoTrack` камеры и
  `Track.Source.ScreenShare`, mic/camera/screen share/switch/audio-only/leave и
  сворачиванием; `registerGlobals()` в `index.ts` и `LiveKitReactNative.setup` в
  `MainApplication.kt`);
- фоновые звонки: при заблокированном/свёрнутом приложении сервер присылает
  call-push через Unified Push (`callId`/`callKind`/`chatId`), нативный
  `FastChatNotice` показывает системное уведомление с действиями:
  - direct: **Accept** / **Decline** (`fastchat://call/<id>?action=accept|decline`);
  - group: **Join** (`fastchat://call/<id>?action=join`).
  Действия обрабатываются `links.ts`/`useNotificationDeepLinks`: direct-звонок
  поднимается сверкой `GET /api/calls/current` (`useMobileCall.handleAction`),
  групповой открывает чат и автоматически вызывает `groupCall.join()`;
  нажатие на само уведомление открывает чат/экран звонка. Нативный экран
  звонилки (CallKeep/ConnectionService) и foreground-service для звонка —
  мобильная платформенная возможность вне веб-паритета (в вебе её нет);
  при открытом приложении звонок показывается полноэкранным `CallScreen`.
- алиасы контактов в push: расшифрованная карта зеркалится в нативный
  `FastChatUnifiedPush` (`setContactAliases`), `FastChatNotice` подменяет
  `title` отправителя по `data.fromId` даже при убитом приложении;
- локальные уведомления (`src/platform/localNotifications.ts`, `expo-notifications`):
  handler, Android-канал `fastchat_messages`, разрешение `POST_NOTIFICATIONS`,
  представление shared-событий локальным уведомлением с fallback в `Alert`;
  карточка «Notifications» в профиле показывает permission, дистрибьютора,
  тему/endpoint и отдельно статус подписки на сервере (проверяется повторным
  идемпотентным POST `/api/push/subscribe`; пока сервер не подтвердил — не
  пишет «connected»); кнопки зависят от состояния (Allow notifications только
  без permission, Connect/Retry, Send test notification через реальный серверный
  push `/api/push/test` без повторной подписки, Disconnect, Refresh), «Refresh»
  реально перепроверяет permission,
  переподписывает endpoint на сервере или запускает регистрацию у ntfy;
  ошибки показываются красным с причиной (400 от старого сервера/чужой
  `push.ntfy_url`, таймаут ntfy, нет сети, нет дистрибьютора), успех — зелёным;
  call-push приходит в отдельный канал `fastchat_calls` с действиями
  Accept/Decline (`fastchat://call/<id>?action=...`, обрабатываются
  `useNotificationDeepLinks` + `useMobileCall.handleAction`);
  карточка предлагает установить ntfy (F-Droid), открыть установленный
  дистрибьютор (чтобы Android перестал держать его в stopped state) и
  обновляется автоматически при появлении endpoint/возврате в приложение;
- `BackgroundSyncPort` — `expo-background-task` + `expo-task-manager`:
  задача `fastchat-outbox` поднимает платформу и вызывает shared
  `runBackgroundOutbox`;
- общий `createMobilePlatform()` в `src/platform/runtime.ts`, который
  настраивает `configureApi`/`configureShared`;
- `MobileSessionController` + `useMobileClient`: вход по email/коду/нику,
  хранение сессии, SSE-процессор, `syncEngine`, refresh/unauthorized-политика;
- экраны чатов и настроек (`src/screens/chat`, `chats`, `settings`, `admin`):
  - чат: сообщения с пагинацией, ответы, редактирование (включая удаление
    существующих вложений/локации), удаление, реакции, inline-клавиатура
    ботов (callback/URL-кнопки), счётчик просмотров каналов, GFM-рендер
    (код-блоки всегда видны, прокручиваются по горизонтали внутри пузыря и по
    вертикали вместе со списком сообщений, с копированием; заголовки/списки/
    цитаты/таблицы/выделение/ссылки/картинки с загрузкой по тапу), Copy
    (`expo-clipboard`) и Block user в меню
    сообщения, мультивыбор и массовое удаление своих сообщений, TTL для
    edit/delete, pinch-zoom фото в полноэкранном лайтбоксе (1..5× и
    панорамирование), подтверждение смены identity ключа и
    notice в таймлайне, закреплённые сообщения (кнопка 📌 и модалка),
    пересылка, read-receipts, typing-индикатор, отправка геолокации, вложения с
    превью/расшифровкой, «Сохранить офлайн», галерея фото с пейджингом,
    треды с ответами и пагинацией, создание треда из меню, read-only composer
    для подписчиков канала; поиск по сообщениям открывает чат, догружает и
    подсвечивает найденное сообщение;
  - список чатов: сортировка `compareChats`, закрепление, расшифрованные
    локальные превью последних сообщений, создание приватных чатов/групп/каналов
    (публичный и E2EE);
  - поиск: локальный поиск сообщений и поиск/подписка на каналы;
  - группы и каналы: настройки, участники/роли, инвайты (создание/шаринг/отзыв),
    удаление/выход, ключи каналов через shared `channelKeys`;
  - профиль: display name, аккаунты, добавление/переключение/удаление, logout
    all, «Security & backup», «Devices & sessions», «Blocked users», админ-панель
    для админов (пользователи, чаты/сообщения, боты, федерация, audit);
  - безопасность: fingerprint, локальный 6-значный PIN (enable/disable/lock,
    авто-lock при уходе в фон по настройке), серверный key backup (save/delete),
    key rotation (encryption/signing), восстановление из backup/start fresh;
  - сессии: список устройств, завершение сессии, logout all;
  - deep links `fastchat://join/<token>` и `.../join/<token>` ведут на экран
    принятия инвайта;
- `useMobilePushNotifications` прокидывает токен в shared
  `PushNotificationController` (подписочный цикл активируется после подключения
  нативного моста дистрибьютора);
- композер в стиле веба: Ionicons, кнопка-скрепка с меню File/Photo/Video/Audio/
  Location, поле ввода 1–6 строк, синяя Send/Check при `canSend`, неактивная
  Mic-заглушка (`chat-mic`) при пустом поле, баннеры reply/edit, чипы вложений
  с превью/иконкой, именем, размером и удалением;
- вложения: «Фото»/«Видео» открывают системную галерею (`expo-image-picker`),
  «Файл»/«Аудио» — `expo-file-system` picker; React Native не умеет `new Blob`
  из `ArrayBuffer`, поэтому `MobileFileBlob` (`platform/mobileFile.ts`) оборачивает
  файл на диске (uri-backed) и отдаётся в FormData как `{ uri, name, type }`.
  Hash/шифрование/расшифровка вложений идут потоково чанками по диску
  (`platform/crypto.ts`, `platform/streamingFileCrypto.ts`), скачивание — нативно
  через `File.downloadFileAsync` с Authorization, лимит 2 параллельных загрузки,
  автозагрузка только картинок ≤20 МБ, остальные — по кнопке «Load preview»;
  явные скачивания (`notify: true`) держат Android foreground service `dataSync`
  с progress-уведомлением и до 3 попыток при обрыве сокета, а ошибка показывается
  локализованной; полноэкранный просмотр фото, `Open`/`Share` для файлов;
  аватары профиля, групп и каналов через тот же выбор изображений;
- локальные уведомления/ошибки из shared `NotificationsPort` показываются
  системным `Alert` (до подключения нативного модуля уведомлений);
- расшифрованные локальные превью последних сообщений в списке чатов;
- локализация ru/en: словари shared-ключей + мобильного UI, выбор языка в
  профиле (`English` / `Русский`) и компактная кнопка-иконка на экранах входа и
  адреса сервера, переключение через динамический `TranslatorPort` без
  перезапуска и сохранение выбора в SecureStore.

## Сборка и запуск Android

Нужны Android SDK (`ANDROID_HOME`), эмулятор/устройство и JDK 17 (Gradle
плагин React Native требует toolchain 17; JDK 21 недостаточно):

```sh
cd mobile
npx expo prebuild --platform android --no-install
cd android
./gradlew :app:assembleDebug -PreactNativeArchitectures=x86_64
adb reverse tcp:8081 tcp:8081
adb install -r app/build/outputs/apk/debug/app-debug.apk
cd .. && npx expo start --dev-client --port 8081 --localhost
```

Адрес API задаётся пользователем на экране первого запуска (для эмулятора
это обычно `http://10.0.2.2:8080`).
Версии Expo-модулей синхронизированы с Expo SDK 58 (`react-native@0.88.2`,
`react@19.3.0`, `react-native-safe-area-context`).

## Maestro smoke (Android)

`make e2e:maestro:android` (или `scripts/maestro-android-e2e.sh`) поднимает
одноразовый backend на 8080 с debug-кодом, стартует Metro на 8081, ставит
`app-debug.apk` на уже запущенный эмулятор/устройство и прогоняет
`mobile/maestro/android/smoke.yaml`: регистрация, подтверждение создания
ключа E2EE, открытие «Избранного», отправка и проверка сообщения. Перед
запуском нужен собранный debug APK; путь можно переопределить через
`MAESTRO_MOBILE_APK`, устройство — через `MAESTRO_UDID`. Логи упавшего прогона
остаются в `mobile/maestro/.artifacts/`.

Render-тесты экранов живут рядом с компонентами (`.test.tsx`) и рендерятся
через `test-renderer` на моках `react-native`/`expo` из `src/test/` — так
vitest в Node не тянет Flow-исходники RN и нативные модули Expo.

## Проверки

```sh
npm run typecheck -w @fastchat/mobile
npm run lint -w @fastchat/mobile
npm run test -w @fastchat/mobile
```

## Screen sharing

- **Android (работает в сборке):** `GroupCallManager.setScreenShareEnabled`
  вызывает LiveKit `setScreenShareEnabled`, который через
  `@livekit/react-native-webrtc` `getDisplayMedia` открывает системный диалог
  `MediaProjection` и публикует `Track.Source.ScreenShare` под тем же
  E2EE-провайдером (`RNKeyProvider`). Библиотека сама запускает foreground
  service типа `mediaProjection`; в `AndroidManifest.xml` (и `app.json` для
  `expo prebuild`) объявлены `FOREGROUND_SERVICE` и
  `FOREGROUND_SERVICE_MEDIA_PROJECTION`. В `GroupCallScreen` есть кнопка
  `group-call-screen-share` (on/off, при audio-only шаринг останавливается и
  кнопка неактивна), а `ParticipantTile` показывает экранный трек любого
  участника (`contain`, на всю ширину ряда).
- **iOS (интеграция в репозитории, сборка — на macOS/Xcode):** Expo config
  plugin `plugins/withIosScreenBroadcast.js` при `expo prebuild --platform ios`
  создаёт и встраивает в Xcode-проект Broadcast Upload Extension
  `FastChatBroadcast` (`com.fastchat.mobile.broadcast`): Swift-файлы
  `SampleHandler`/`SampleUploader`/`SocketConnection`/`Atomic` из
  `plugins/ios-screen-broadcast/`, `FastChatBroadcast-Info.plist` с
  `NSExtensionPointIdentifier=com.apple.broadcast-services-upload`, App Group
  entitlement `group.com.fastchat.mobile`, `RTCAppGroupIdentifier` и
  `RTCScreenSharingExtension` в `Info.plist` основного приложения, embed
  `.appex` в Copy Files. Расширение поднимает Unix-сокет `<AppGroup>/rtc_SSFD`
  и шлёт ReplayKit-кадры в `LKRNScreenCapturer` из
  `@livekit/react-native-webrtc`; кнопка в `GroupCallScreen` показывает
  `ScreenCapturePickerView` и вызывает
  `LKRNScreenCapturePickerViewManager.show` перед
  `setScreenShareEnabled(true)`. Для подписи нужен App Group capability в
  Apple Developer/Expo credentials; в Linux-окружении iOS-цель не собирается
  (проверка — `expo run:ios` на macOS).
- **Direct 1-1 звонки:** screen share не добавлялся (только групповые).

## Безопасность локальных данных (mobile)

- Android: `android:allowBackup="false"` и собственные `fastchat_backup_rules.xml`/`fastchat_data_extraction_rules.xml` (исключают Auto Backup и device-to-device transfer целиком); правила также накатываются config plugin `plugins/withFastChatBackupPolicy.js` при `expo prebuild`.
- iOS: тот же plugin добавляет в `AppDelegate` исключение `Documents`, `Library/SQLite` и `Library/Application Support` из iCloud/iTunes backup (`isExcludedFromBackup`). На Linux-окружении iOS-цель не собирается — проверить на macOS/Xcode.
- SQLite-базы (`fastchat_*.db`, `fastchat_background.db`) не шифруются SQLCipher'ом; приватные ключи E2EE защищаются PIN-обёрткой (когда локальный PIN включён), а токен фоновой сессии хранится в SecureStore (в SQLite остаётся только `account_key`). Базы и каталог `cache/fastchat-attachments/` исключены из бэкапов ОС.
- Расшифрованные вложения лежат на диске в `cache/fastchat-attachments/` в открытом виде: шифрование файлового кэша на диске пока не реализовано, поэтому кэш ограничен по размеру/числу (200 МБ / 80 файлов) и очищается при удалении сообщения/чата, локе, выходе и удалении аккаунта. `FileProvider` отдаёт наружу только этот каталог.
- Push-payload считается недоверенным: id проверяются по `[A-Za-z0-9_-]{1,128}`, действия звонка из уведомления привязаны к одноразовому nonce в SharedPreferences; внешние deep links `fastchat://call/...?action=...` не принимают/не подключают звонок, а `accept`/`join` требуют подтверждения в приложении.

## Осознанные отличия от веб-клиента

- **Passkey/биометрия:** веб использует WebAuthn/passkey для локального lock и серверного backup; в mobile этого UI пока нет (общий `PasskeyPort` мобильного рантайма поддерживает только проверку наличия lock-метаданных). Это отдельное нативное решение, а не забытая кнопка.
- **Обновление приложения:** веб показывает service-worker баннер новой версии; Android-приложение обновляется установкой нового APK (в профиле отображаются только версии клиента и сервера).
- **Refresh cache:** кнопка «Обновить кэш» — web-only: она удаляет Cache Storage и перезагружает оболочку через service worker. В mobile service worker'а и перезагружаемой веб-оболочки нет, поэтому кнопки нет; синхронизация запускается автоматически, а локальный кэш вложений очищается при локе/выходе/удалении аккаунта.
- **Очистка данных:** отдельной красной кнопки «Очистить данные» нет. Выход из аккаунта отзывает сессию и удаляет локальные ключи, историю, SQLite-базу и кэш вложений этого аккаунта; «Выйти из всех аккаунтов» (при нескольких аккаунтах) делает то же для всех аккаунтов на устройстве.
- **iOS push:** Unified Push/ntfy работает на Android; для iOS нужен отдельный APNs-путь.
