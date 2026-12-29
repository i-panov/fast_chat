---
title: Frontend (React SPA)
category: Modules
summary: React 19 SPA на Mantine/TanStack Router: PWA с офлайн-очередью, IndexedDB на аккаунт, локализация ru/en, клиентская расшифровка, поиск пользователей и каналов.
tags: [module, frontend, react, pwa, indexeddb]
sources: [raw/readme-2026-11-30.md, raw/frontend-useAuth-2026-12-03.tsx, raw/backend-transport-users-2026-12-02.go, raw/backend-service-admin-2026-12-02.go, raw/frontend-useSseEvents-2026-12-02.ts, raw/frontend-useSessionRefresh-2026-12-03.ts, raw/frontend-inline-keyboard-2026-12-04.tsx, raw/frontend-recovery-modal-2026-12-05.tsx, raw/frontend-identity-change-banner-2026-12-06.tsx, raw/frontend-thread-view-2026-12-06.tsx, raw/frontend-identity-fingerprint-2026-12-06.tsx, frontend/src/platform/cryptoOffload.ts, frontend/src/platform/cryptoWorker.ts, frontend/src/hooks/chatPageAssembly.ts, packages/shared/src/chat/forward.ts]
created: 2026-11-30
updated: 2026-12-29
---

# Frontend (React SPA)

## Description

Фронтенд — SPA на React 19 с Mantine v9, file-based TanStack Router, Tailwind v4
и react-i18next.[^1] Интерфейс двуязычный (русский/английский): язык по умолчанию
берётся из системы, переключается в меню аккаунта и на странице входа, выбор
хранится в браузере; новый язык добавляется JSON-файлом в `frontend/src/locales`
и записью в `RESOURCES` в `frontend/src/i18n.ts`.[^2]

Клиент — PWA: Service Worker (injectManifest + workbox) кэширует API-запросы
через `NetworkOnly` (ключ кэша — URL без `Authorization`, иначе один аккаунт
прочитал бы байты другого) и файлы через `CacheFirst`; в production SW
регистрируется автоматически, в dev отключён (`devOptions.enabled: false`).[^3] Сообщения, файлы и треды
хранятся в IndexedDB — одна база на аккаунт.[^4]

Значительная часть логики продуктовых фич живёт на клиенте: расшифровка E2EE,
клиентский поиск по локально загруженной истории, кэш вложений, запись голосовых,
локальная защита ключей.[^5] Сервер поискового индекса не получает.[^6]

## Product surface

- **Сессии/устройства:** список устройств в меню аккаунта, отзыв чужой сессии,
  выход на всех устройствах. Сессия обновляется при открытии вкладки, если до
  истечения осталось меньше трёх дней, и по SSE за пять минут до конца; TTL в
  деплое — 168h, поэтому устройства переживают рестарт сервера.[^7][^24]
- **Медиа и сообщения:** реакции (эмодзи с агрегатом), голосовые до 5 минут через
  `MediaRecorder`, закреплённые сообщения в шапке чата.[^8]
- **Отображение сообщений:** пузырь сжимается по содержимому и занимает до 85%
  ширины на мобильных и до 75% (лимит 720 px) на десктопе; длинные слова
  переносятся, текст занимает всю ширину, время/статус идут отдельной строкой
  внизу справа. Код-блок прокручивается горизонтально внутри пузыря (справа —
  градиент-подсказка), кнопка копирования находится внутри блока.[^15]
- **Профиль и имена:** отображаемое имя (1..64 руны) меняется в профиле;
  изменение приходит другим через SSE `user_updated` и обновляет участников
  чатов. Username неизменяем. В группах подпись автора берётся из display name
  участников, в чатах 1-1 подписи нет. Имя выводится без `@`; управляющие и
  bidi-символы отклоняются, лимит на клиенте — 64 code points.[^17]
  Роль администратора и `isBot` обновляются на старте через
  `GET /api/users/me` и живьём по SSE `user_role_updated`: клиент перезаписывает
  только authorization-поля закэшированного аккаунта, поэтому выданная или
  снятая в админке роль появляется без перелогина, а `/admin` ждёт первый запрос
  и не показывает ложный запрет.[^21][^22]
- **Шапка чата:** заголовок — display name (fallback: username, затем nick, то
  есть member id для неразрешённого федеративного участника) без `@`;
  у ботов — бейдж `BOT` и иконка замка (закрытый для E2EE, открытый для
  серверного режима), а полный текст предупреждения и `@username` — в popover
  по клику на имя. Вторая строка — статус: «онлайн»/грубая давность для личного
  чата, «N участников» для группы; у бота вторая строка — бейдж `BOT` и замок.
  «Печатает…» заменяет статус: в личном чате без имени, в группе — с именем.
  `chatTitle` с display name работает и в списке, пересылке и поиске, а ссылки
  по-прежнему строятся из username. Для канала заголовок — его собственное
  `name` (fallback «Канал»), маршрут — `/channel/<id>`; канал больше не
  трактуется как личный чат с его владельцем, а кнопки звонка в его шапке
  нет.[^23][^31][^34]
- **Приватность:** блокировка пользователя скрывает его из поиска и запрещает
  новые личные чаты, сообщения и звонки; список блокировок — в меню аккаунта.[^9]
- **Список чатов:** две строки — имя и превью последнего сообщения (`Вы:`/автор,
  медиа, расшифрованный текст E2EE); справа время и badge непрочитанных.
  Закреплённые — сверху по дате закрепления (лимит 5), затем все по времени
  последнего сообщения. На телефоне строка 80 px, аватар 44, точка presence —
  на аватаре; на десктопе компактнее. Время локализовано (Intl): сегодня, вчера,
  день недели, дата. После прочтения badge сбрасывается локально и синком, а SSE
  `chat_*` не затирает `unreadCount`/`pinnedAt`. Каналы показываются под своим
  именем с иконкой и аватаром канала, без online-точки и доменного суффикса;
  удалить канал в меню может только владелец.[^20][^31]
- **Боты в каналах:** в настройках канала администратор может найти бота по
  нику и добавить его как админа канала (`ChannelBotAdminsSection`); поиск
  фильтрует только `isBot` и уже добавленных участников. После добавления
  ключ E2EE-канала ротируется через общий `handleAddGroupMember`.[^35]
- **Маршруты чата и создание ключа:** все чат-страницы (`/chat`,
  `/chat/<ref>`, `/group/<id>`, `/channel/<id>`, `/favorite`) рендерятся через
  общий pathless layout `routes/_chat.tsx` с `ChatPage`, поэтому переключение
  чата не размонтирует страницу, не перезапускает SSE/E2EE-bootstrap и не
  теряет локальное состояние. После подтверждения создания первого ключа
  `MultiDeviceKeyModal` закрывается без перезагрузки страницы; `BackupSetupGate`
  открывается по событию изменения ключевого материала, не соревнуясь с reload.[^36]
- **Поиск пользователей и каналов:** `SearchBox` показывает рядом с найденными
  пользователями секцию публичных каналов (локальных, подписанных и с известных
  федеративных пиров), с `@handle` и бейджами федеративности/подписки. Клик по
  каналу подписывает (если ещё не подписан), кладёт чат в кэш и открывает
  `/channel/<id>`; `↑/↓` + `Enter` работают по объединённому списку.[^32]
- **Пересылка:** текст и вложения расшифровываются на клиенте и заново шифруются
  для целевого чата.[^10]
- **Большие файлы и крипто-воркер:** хеширование/шифрование/расшифровка вложений
  вынесены в module Worker `platform/cryptoWorker.ts` через
  `platform/cryptoOffload.ts`; если `Worker` недоступен (CSP, старый браузер,
  тесты), операции откатываются на тот же локальный streaming-код. Лимит
  `maxFileBytes` из `/api/config` (default 2 GiB) проверяется при выборе файлов и
  в `forward.ts` до fetch/decrypt и после расшифровки; слишком большие вложения
  не пересылаются и показывают `error.fileTooLarge`.[^40]
- **Восстановление ключей:** окно `RecoveryModal` на мобильном открывается
  `fullScreen` с кнопками в колонке, на десктопе — компактной модалкой, где
  кнопки переносятся на новую строку вместо обрезки подписей.[^26]
- **Смена ключа подписи собеседника:** если контакт пересоздал identity без
  подписанной ротации, сообщения помечаются «ожидает подтверждения», а над
  списком — и в основном чате, и в треде — появляется баннер по отправителю с
  отпечатками и кнопкой. Одно подтверждение принимает все накопленные ключи
  отправителя и открывает все его сообщения; баннер можно свернуть, но не
  закрыть.[^27] Свой отпечаток для сверки показывается с копированием в
  настройках резервной копии.[^28] После подтверждения (и при подписанной
  ротации) в хронологии чата/треда остаётся системная плашка «Ключ подписи
  {{nick}} изменён» со временем первого сообщения с новым ключом.[^37]
- **Меню аккаунтов:** `AccountSwitcher` — Drawer во всю высоту экрана: шапка и
  нижние действия зафиксированы, список аккаунтов занимает остаток высоты и при
  большом количестве скроллится только он (вся страница не прокручивается).
  В основном виде снизу остаются компактные разделы «Профиль», «Безопасность»,
  «Настройки» и «Аккаунт»; действия сгруппированы в подменю внутри того же
  Drawer с кнопкой «Назад» (безопасность — резервная копия, устройства,
  блокировки; настройки — язык, кэш, админка; аккаунт — добавить, выйти,
  очистить данные). Ники в списке показываются без `@`, домен сервера —
  отдельной строкой; разделители идут только между соседними строками и перед
  футером, без двойной линии под последним аккаунтом. Версия клиента/сервера
  показывается только в `VersionFooter` внизу списка чатов.[^38]
- **Inline-кнопки ботов:** `url` и `callback_data` рисуются одинаковыми кнопками,
  а не ссылкой и кнопкой; кнопки адаптивные — flex-вес зависит от длины подписи
  (Telegram-подобная панель активной клавиатуры последнего сообщения над
  композером: `activeInlineKeyboard` из shared, `InlineKeyboard variant="panel"`,
  пузырь этого сообщения клавиатуру не дублирует; у остальных сообщений
  кнопки остаются адаптивными в пузыре), строки переносятся, минимальная
  высота 40 px, длинные подписи переносятся по словам. Пока callback не
  завершился, вся клавиатура disabled; технического toast «Callback sent» нет —
  ответ бота приходит отдельным SSE-уведомлением.[^25][^39]
- **Файловый кэш:** до 200 записей и 200 МБ, LRU по последнему доступу; файлы
  крупнее 50 МБ не кэшируются автоматически, для видео есть «Сохранить офлайн».[^11]
- **Офлайн-отправка:** outbox с возможностью отменить отправку (cancel-send) и
  авто-повтором при реконнекте.[^12]
- **Версия клиента и обновление без Ctrl+R:** подвал сайдбара всегда показывает
  `клиент vN (коммит) · сервер vM`; серверный номер приходит с `/api/config`
  и обновляется при возврате на вкладку.
  Клиент, у которого своей версии нет (старый бандл, собранный до появления
  счётчика, отдаёт `dev`), не сравнивается: честных чисел для «у вас v4,
  на сервере v4» нет, поэтому баннер по версии у него молчит, а обновление
  ловит путь через service worker.
  Когда сервер рекламирует более новый frontend-билд (или SW находит
  обновление), появляется фиксированный баннер с кнопкой «Обновить» —
  это перезагрузка: воркер активируется сразу при
  установке (`skipWaiting` + `clients.claim`), поэтому waiting-воркера не
  бывает и рукопожатие не нужно. Формулировка зависит от причины: если билды
  сравнимы, баннер называет обе версии, а для обновления, найденного воркером,
  говорит просто «новая версия загружена» без чисел. Отказ запоминается до
  следующего билда
  (для SW-only случая — отдельный маркер `sw`, который снимается реальным
  бампом версии). Рядом в меню аккаунта — «Обновить кэш»: удаляет только
  изменчивые кэши (`file-cache`/`api-cache`), просит воркер проверить
  обновление и перезагружает страницу; precache офлайн-шелла и языковые
  prefs не трогаются, сессия и ключи сохраняются — в отличие от полного
  вайпа. Нижние кнопки меню аккаунта, включая «Обновить кэш» и «Выйти»,
  лежат в одном `Stack gap="sm"`, поэтому отступы не зависят от условных
  кнопок вроде админской.[^29][^30][^33]

## Web-only админка и настройки TTL (2026-12-29)

- `/admin` (и любые будущие пути под `/admin`) остаётся единственной админкой: мобильные экраны удалены, а веб-компоненты и admin-only локали вынесены в отдельный lazy-чанк, подгружаемый при переходе на маршрут (`routes/admin.tsx`, `locales/admin-en.json`, `locales/admin-ru.json`). В основном бандле остаётся только ключ `admin.open` для пункта меню.
- Вкладка «Настройки» (`components/admin/SettingsTab.tsx`) управляет окнами edit/delete через `/api/admin/settings`: режимы «Ограничение» (положительное число секунд), «Без ограничения» (`0`) и «Запрещено» (`-1`). Сохранение пишет audit `settings.update`; сервер применяет значения сразу.
- Web `MessageBubble` уже различает `0` и `<0`; mobile `SelectedMessageActions` теперь тоже показывает Edit/Delete только при `isWithinTTL` и передаёт `canEdit`/`canDelete` в `MessageActionSheet` (раньше пункты оставались видимыми, но не работали).
Источник: `frontend/src/routes/admin.tsx`, `frontend/src/components/admin/SettingsTab.tsx`, `frontend/src/pages/AdminPage.tsx`, `mobile/src/screens/chat/SelectedMessageActions.tsx`, `mobile/src/screens/chat/MessageActionSheet.tsx`, `backend/service/server_settings.go`.

## Зум фото в лайтбоксе (2026-12-29)

Веб-лайтбокс (`components/chat/ImageLightbox.tsx` → `ZoomableImage.tsx`) понимает pinch двумя пальцами через Pointer Events (1..5×), панорамирование увеличенного кадра, wheel/ctrl+wheel (включая трекпадный pinch) и double-click для переключения 1×/2.5×. Масштаб и сдвиг считаются относительно центра stage по формуле `anchoredZoom`, чтобы точка под пальцами/курсором оставалась на месте; при смене изображения компонент перемонтируется по `key` и сбрасывает зум. Тесты `ImageLightbox.test.tsx` проверяют pinch и double-click.

Источник: `frontend/src/components/chat/ZoomableImage.tsx`, `frontend/src/components/chat/ImageLightbox.tsx`, `frontend/src/components/chat/ImageLightbox.test.tsx`.

## Визуальный слой и UX (дизайн-пасс)

- `frontend/src/styles.css` вводит семантические CSS-переменные (`--fc-surface*`,
  `--fc-border*`, `--fc-accent`, `--fc-motion-*`, `--fc-ease-out`) поверх
  Mantine dark-палитры, общий `:focus-visible`-контур, `prefers-reduced-motion`
  (обнуляет анимации/переходы и smooth-scroll) и переиспользуемые классы
  `.fc-empty`, `.fc-empty-icon`, `.fc-skeleton`, `.fc-context-menu`.
- Контекстное меню сообщения (`MessageContextMenu.tsx`) группирует безопасные
  действия и destructive-блок (`Block`/`Delete`, красные, за разделителем),
  получает класс `.fc-context-menu`, transition `pop` с длительностью 0 при
  reduced motion, автофокус первого доступного пункта и возврат фокуса на
  opener при закрытии; `ReactionBar` и `AttachToolbar` используют тот же
  reduced-motion transition.
- Пустые состояния списка чатов и сообщений получили иконку в тонированном
  контейнере (`.fc-empty`); первичная загрузка чатов показывает skeleton-строки
  (`ChatListSkeleton`, `role="status"`) вместо одинокого спиннера.
- `AppHeader` показывает текстовую подпись статуса синхронизации рядом с
  индикатором (online/offline/error/syncing), а не только цветную точку с
  tooltip; `MessageForm` и `VoiceRecorderButton` используют токены и пульсацию
  индикатора записи, отключаемую reduced motion.
- `frontend/src/hooks/useReducedMotion.ts` читает `prefers-reduced-motion` и
  подписывается на изменения; покрыт тестом вместе с input/voice/context-menu
  сценариями.

## Build & tooling

Сборка, линт и тесты идут через `make`: `make build`, `make lint`, `make test`,
`make frontend:e2e` (Playwright, два настоящих браузера), `make frontend:size`
(size-limit по бандлу), плюс `shared:lint`/`shared:typecheck`/`shared:test` для
`@fastchat/shared`. Зависимости ставятся из корня репозитория (npm workspaces);
браузерные адаптеры shared-крипты и портов лежат в `frontend/src/platform/`.[^13][^39]

## Decisions

### Freeze на Mantine 9.x + запрет новых Mantine-зависимостей (2026-12-09)

Контекст: `frontend/package.json` — `@mantine/core`, `@mantine/hooks`,
`@mantine/notifications` на `^9.8.3`, рядом `react`/`react-dom` `^19.3.1`.
Варианты: (а) апгрейд на следующий мажор Mantine; (б) freeze на 9.x.
Факты: установленный `@mantine/core@9.8.3` в своих peerDependencies
заявляет `react ^19.2.0` — конфликта с React 19 нет, связка официально
поддержана. Использование широкое, но поверхностное: 134 файла импортируют
`@mantine/core` (лидеры — `MantineProvider` в `routes/__root.tsx`,
`Text`, `Group`, `ActionIcon`, `Stack`, `Button`, `Modal` в 8 местах),
а из `@mantine/hooks` используется ровно один хук — `useMediaQuery`
(11 файлов); `TextInput` — 9 файлов, `Select`/`NumberInput` — по одному.
То есть глубоких breaking-поверхностей (кастомные хуки, `use-form`,
`Spotlight`, даты) в коде нет, но и выигрыша от мажорного апгрейда нет:
он затронет `MantineProvider`, `styles.css` и `postcss-preset-mantine`
во всех 134 местах ради нулевых продуктовых изменений.
Решение: freeze на 9.x, новых пакетов `@mantine/*` не добавляем;
пересмотр — только если понадобится компонент, которого нет в 9.x,
или security-фикс, не покрытый патчем 9.x.

### Freeze на workbox 7: новых стратегий не добавляем (2026-12-09)

Контекст: `frontend/src/sw.ts` на `workbox-core`/`workbox-routing`/
`workbox-strategies` `^7.3.0`; workbox 7 находится в maintenance-режиме
(только фиксы, без новых фич). Варианты: (а) держать как есть;
(б) расширять стратегии кэширования. Факты: используется минимальный
набор — `setCacheNameDetails`/`cacheNames`/`registerRoute` плюс ровно две
стратегии: `NetworkOnly` для API (комментарий в коде: ключ кэша — URL
без Authorization, иначе один аккаунт прочитает байты другого) и
`CacheFirst` для прекэша; навигация — кастомный хендлер `handleNavigation`
с fallback на кэшированный shell. Этого достаточно для офлайн-shell,
пушей и фонового outbox; новых кейсов кэширования в бэклоге нет.
Решение: freeze на workbox 7, новых стратегий и workbox-модулей
не добавляем; изменения в `sw.ts` — только багфиксы.

## Appearances in Sources

- `raw/readme-2026-11-30.md` §Стек L18-20 — фреймворки и локализация.
- `raw/readme-2026-11-30.md` §PWA / Offline-first L359-383 — Service Worker, IndexedDB, outbox.
- `raw/readme-2026-11-30.md` §Сессии L107-115 — список устройств и продуктовые фичи.

## Related Concepts

- [[mod-client-storage](pages/mod-client-storage.md)] — состав локального хранилища и правила очистки.
- [[mod-backend](pages/mod-backend.md)] — сервер, который отдаёт SPA и API.
- [[mod-e2ee](pages/mod-e2ee.md)] — вся криптография выполняется в клиенте.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — как клиент догоняет состояние после офлайна.
- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — восстановление ключей и подтверждение смены identity.
- [[mod-admin](pages/mod-admin.md)] — `/admin` UI и распространение `is_admin`.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — контракт SSE-событий, из которых собирается шапка чата.
- [[mod-build-deploy](pages/mod-build-deploy.md)] — сборка, линт и e2e этого клиента.
- [[mod-shared](pages/mod-shared.md)] — платформенно-нейтральная библиотека `@fastchat/shared` и порты для мобильного клиента.


### Инфо чата, алиасы, упоминания и screen share (2026-12-25)

- `ChatInfoModal` открывается по тапу на заголовок (`ChatHeader`/`ChatHeaderSlot`)
  и показывает вкладки Файлы/Видео/Аудио/Геолокации/Ссылки + участники/профиль
  (данные из локально загруженных сообщений; `collectChatInfo`).
- `useContactAliases` кэширует зашифрованные алиасы через shared `contactAliases`,
  расшифровывает их мастер-ключом, показывает личное имя в списке чатов, шапке,
  сообщениях и даёт редактировать его в профиле/информации о чате. Service
  worker в push-событии читает `backgroundSession` и расшифрованный кэш алиасов
  (`readCachedContactAliasesFor` + `pushTitleWithAlias`), поэтому push тоже
  показывает личное имя (сервер отдаёт `data.fromId` только для не-каналов).
- Упоминания подсвечиваются в `MessageBody` (`@handle`), серверный
  `mentionCount` показывает `@`-бейдж в списке чатов; при редактировании
  сообщения клиент заново парсит `@` и отправляет `mentions` (включая `[]` для
  очистки) через `editMessage`/outbox.
- В групповом звонке `CallControls`/`CallOverlay` добавлена кнопка Screen Share
  (`GroupCallManager.setScreenShareEnabled`, LiveKit `Track.Source.ScreenShare`,
  E2EE); при audio-only шаринг останавливается. В direct 1-1 кнопки нет.

[^1]: raw/readme-2026-11-30.md §Стек L18 — "**Фронтенд:** React 19 + Mantine v9 + TanStack Router (file-based) + Tailwind v4 + react-i18next."
[^2]: raw/readme-2026-11-30.md §Стек L20 — "Новый язык добавляется JSON-файлом в `frontend/src/locales` и записью в `RESOURCES` в `frontend/src/i18n.ts`."
[^3]: frontend/src/sw.ts L110-114 — `registerRoute(matchesKind("api"), new NetworkOnly())` и `new CacheFirst({ cacheName: runtimeCacheName })`; raw/readme-2026-11-30.md §PWA L361 описывает более ранний вариант (NetworkFirst).
[^4]: raw/readme-2026-11-30.md §PWA L364 — "Сообщения, файлы и треды сохраняются в IndexedDB (одна база на аккаунт)."
[^5]: raw/readme-2026-11-30.md §Сессии [synthesis] L108-115 — аватар, реакции, голосовые, закреплённые, блокировки, пересылка, поиск и кэш описаны как клиентские механики
[^6]: raw/readme-2026-11-30.md §Сессии L114 — "Поиск по сообщениям — клиентский, по локально загруженной и расшифрованной истории; сервер не получает поисковый индекс."
[^7]: raw/readme-2026-11-30.md §Сессии L107 — "В интерфейсе список устройств открывается из меню аккаунта («Устройства»); там же можно отозвать чужую сессию или выйти на всех устройствах."
[^8]: raw/readme-2026-11-30.md §Сессии L109-111 — "Реакции на сообщения — эмодзи с агрегатом по сообщению", "Голосовые сообщения записываются через `MediaRecorder` (до 5 минут)", "Закреплённые сообщения хранятся отдельно от истории"
[^9]: raw/readme-2026-11-30.md §Сессии L112 — "Блокировка пользователя скрывает его из поиска и запрещает новые личные чаты, сообщения и звонки"
[^10]: raw/readme-2026-11-30.md §Сессии L113 — "Пересылка сообщения расшифровывает текст и вложения на клиенте и заново шифрует их для целевого чата."
[^11]: raw/readme-2026-11-30.md §Сессии L115 — "Файловый кэш: до 200 записей и 200 МБ, LRU по последнему доступу"
[^12]: raw/readme-2026-11-30.md §PWA L365-367 — "Отправка через outbox", "Можно отменить отправку (cancel-send)", "Авто-повтор неудачных отправок при реконнекте."
[^13]: raw/readme-2026-11-30.md §Сборка и линт [synthesis] L505-514 — блок команд перечисляет цели `make build`/`lint`/`test`/`frontend:e2e`/`frontend:e2e:federated`/`coverage`/`dead-code`/`frontend:size`
[^14]: raw/frontend-message-bubble-2026-12-01.md §Bubble layout L9-27 — "max-width: min(75%, 720px)" и `@media (max-width: 600px) { max-width: 85% }`; §Why code blocks used to clip the whole message L29-45 — "<pre> does not wrap… stretched the flex item… the Paper's overflow: hidden clipped every line"
[^15]: raw/frontend-message-bubble-2026-12-01b.md §Bubble width L11-25 — "width: fit-content… max-width: min(75%, 720px)… 85%"; §Time and status L27-33 — "the meta on its own line below, aligned right"; §Code blocks L35-45 — "the copy button sits inside the block in the top-right corner… a right-edge gradient appears while the block can still be scrolled"
[^16]: raw/bots-profile-2026-12-01.md §Frontend L45-53 — "Group author labels use `authorNames` built from chat members (`displayName ?? nick`)… 1-1 chats show no author"; §Bot profile and display name L11-24 — "`PATCH /api/users/me` … publishes the SSE event `user_updated`"
[^17]: raw/bots-profile-2026-12-01b.md §Display name L24-34 — "`MessageAuthor` renders it without `@`… rejects control characters … 64 code points on the client"; §Soft-deleted bot L11-22 — "read-only"
[^18]: raw/frontend-chat-list-2026-12-02c.md §Row L7-18 — "Phone … avatar 44 … Desktop avatar 40 … Presence is a dot on the avatar's bottom-right corner … no 'N members' line"; §Recovery modal L20-23 — "the action buttons stack … `fullScreen`"
[^19]: raw/backend-chat-list-2026-12-02.md §Read marker L9-16 — "`chat_members.last_read_at`… `backfillChatLastReadAt`"; §View fields L18-32 — "`lastMessage`… `unreadCount`… `pinnedAt`"; §Pins L34-44 — "`pinned_chats`… `MaxPinnedChats = 5`… `PUT/DELETE /api/chats/{id}/pin`"; raw/frontend-chat-list-2026-12-02c.md §Row L7-18 — "Pinned chats show a pin icon… sort first by `pinnedAt`… unread badge"
[^20]: raw/chat-list-review-fixes-2026-12-02.md §Read marker and unread L8-24 — "a successful read calls `chatsRepo.setUnread(chatId, 0)` and `scheduleSync()`… `useMarkLoadedAsRead`… `mergeServerChat`"
[^21]: raw/frontend-useAuth-2026-12-03.tsx §useProfileRefresh L281-338 — "Refresh only the authorization-relevant fields on load" … "updateAccountUser({ id: userId, isAdmin: …, isBot: … })"; raw/backend-transport-users-2026-12-02.go §get-me L39-80 — "Get the caller's profile" … "pub.IsAdmin = auth.User.IsAdmin"
[^22]: raw/backend-service-admin-2026-12-02.go §AdminSetUserAdmin L208-250 — "eventUserRoleUpdated = \"user_role_updated\"" … "s.sendEvent(targetID, …)"; raw/frontend-useSseEvents-2026-12-02.ts §applyUserEvent L235-260 — "if (event === \"user_role_updated\") … updateAccountUser({ id, isAdmin: … })"
[^23]: raw/chat-header-2026-12-02.md §Header layout L9-24 — "display name (`displayName` when it is non-empty, then the username, then `nick`…", "A bot chat carries a compact `BOT` badge…", "The username is not printed in the header"; §Display names elsewhere L44-49 — "`chatTitle()` now prefers the display name"

[^24]: raw/frontend-useSessionRefresh-2026-12-03.ts L1-50 — `refreshDue` и `useSessionRefresh`: окно 3 дня, проверка при монтировании, `visibilitychange` и `focus`; ошибки refresh не удаляют токен.
[^25]: raw/frontend-inline-keyboard-2026-12-04.tsx §InlineKeyboard L41-89 — `aria-busy`, `component="a"` для URL с `href=undefined` во время busy, `disabled` на всей клавиатуре и `loading` только на нажатой кнопке; общего `callbackSent`-toast в компоненте нет.
[^26]: raw/frontend-recovery-modal-2026-12-05.tsx §RecoveryModal L239-274 — `Flex` с `direction={isMobile ? "column-reverse" : "row"}`, `wrap="wrap"`, `fullWidth={isMobile}` и три recovery-действия.
[^27]: raw/frontend-identity-change-banner-2026-12-06.tsx §collectIdentityChanges L36-66 — группировка по `fromId` и дедупликация нескольких ключей; §IdentityConfirmModal L79-198 — диалог со всеми новыми ключами, guard по scope и `trustSenderIdentity`; §IdentityChangeBanner L202-329 — баннер над списком, сворачивание без закрытия; raw/frontend-thread-view-2026-12-06.tsx §ThreadView L53, L130 — тот же сбор изменений и баннер в треде.
[^28]: raw/frontend-identity-fingerprint-2026-12-06.tsx §IdentityFingerprint L12-76 — отпечаток собственной identity с копированием в настройках бэкапа; raw/frontend-e2ee-crypto-2026-12-06.ts §identityFingerprint L114-128 — 128-битный BLAKE2b-отпечаток.
[^29]: frontend/src/hooks/useAppUpdate.ts, frontend/src/components/ServiceWorkerUpdateBanner.tsx — сравнение запечённого `__APP_VERSION__` с `webClientVersion` из `/api/config` + `updatefound` service worker; отказ запоминается в localStorage до следующего билда.
[^30]: frontend/src/refreshAppShell.ts, frontend/src/components/VersionFooter.tsx — мягкая очистка кэшей без разлогина и всегда видимая версия в подвале сайдбара.
[^31]: frontend/src/utils/chat.ts §chatTitle, §chatPath, §chatFromPath; frontend/src/routes/_chat/channel.$channelId.tsx; frontend/src/hooks/useChatPageState.ts §navigateToChat; frontend/src/components/chat/ChatList.tsx; frontend/src/components/chat/ChatHeaderSlot.tsx; frontend/src/components/chat/ForwardModal.tsx; frontend/src/routes/join.$token.tsx — имя, маршрут и отображение канала.
[^32]: frontend/src/hooks/useMessageSearch.ts; frontend/src/hooks/useChatPageState.ts §selectChannelResult; frontend/src/components/chat/SearchBox.tsx; backend/service/channel_search.go; frontend/src/api/chats.ts §searchChannels, §subscribeChannelByHandle — поиск и подписка на каналы.
[^33]: frontend/src/AccountSwitcher.tsx §Stack — единый `gap="sm"` для нижних действий меню аккаунта.
[^34]: frontend/src/components/chat/ChatHeaderSlot.tsx §callButton; frontend/src/calls/groupCallAvailability.ts — для канала кнопка звонка не рендерится, групповые звонки недоступны.
[^35]: frontend/src/components/chat/ChannelBotAdminsSection.tsx; frontend/src/components/chat/ChannelSettingsModal.tsx; frontend/src/hooks/useGroupSettings.ts §handleAddGroupMember — поиск и добавление бота-админа в канале.
[^36]: frontend/src/routes/_chat.tsx; frontend/src/routes/_chat/chat.tsx; frontend/src/routes/_chat/chat.$chatRef.tsx; frontend/src/routes/_chat/group.$groupId.tsx; frontend/src/routes/_chat/channel.$channelId.tsx; frontend/src/routes/_chat/favorite.tsx; frontend/src/components/chat/MultiDeviceKeyModal.tsx; frontend/src/components/chat/BackupSetupGate.tsx — общий layout чат-маршрутов и закрытие key modal без reload.
[^37]: packages/shared/src/e2ee/message.ts §senderIdentityKey; frontend/src/utils/identityTimeline.ts §collectIdentityChangeEvents; frontend/src/components/chat/MessageList.tsx; frontend/src/components/chat/IdentityChangeNotice.tsx — маркер смены ключа подписи в хронологии.
[^39]: frontend/src/components/chat/bubble/InlineKeyboard.tsx — адаптивные flex-кнопки (`minHeight: 40`, `minWidth: 96`, `whiteSpace: normal`, `overflowWrap: anywhere`, вес из `inlineKeyboardButtonWeight`); packages/shared/src/utils/inlineKeyboard.ts — общие `inlineKeyboardRows`/`inlineKeyboardButtonKind`/`inlineKeyboardButtonWeight`; frontend/src/components/chat/InlineKeyboard.test.tsx — тесты весов и переноса.
[^38]: frontend/src/AccountSwitcher.tsx §Drawer, §AccountList, §AccountRow, §MenuRow — полноэкранный Drawer, внутренний скролл списка, подменю разделов, одиночные разделители и ник без `@`; frontend/src/components/VersionFooter.tsx — единственное место показа версии.
[^39]: package.json §workspaces; packages/shared/package.json; frontend/src/platform/runtime.ts; Makefile §shared:lint, §shared:test, §shared:typecheck — корневой workspace и адаптеры `@fastchat/shared`.

[^40]: frontend/src/platform/cryptoOffload.ts; frontend/src/platform/cryptoWorker.ts; frontend/src/platform/cryptoOffload.test.ts; frontend/src/platform/cryptoOffload.worker.test.ts; frontend/src/hooks/chatPageAssembly.ts; frontend/src/hooks/useChatInteraction.ts; packages/shared/src/chat/forward.ts — worker-offload файловой криптографии с fallback и проверка maxFileBytes при выборе/пересылке вложений.

[^41]: frontend/src/styles.css, frontend/src/hooks/useReducedMotion.ts, frontend/src/hooks/useReducedMotion.test.tsx, frontend/src/components/chat/bubble/MessageContextMenu.tsx, frontend/src/components/chat/ChatListSkeleton.tsx, frontend/src/components/chat/AppHeader.tsx, frontend/src/components/chat/input/MessageForm.tsx — токены, focus-visible, reduced motion, группировка меню, skeleton/empty состояния и статус синхронизации.

## Ревью-2026-12-26 (веб/мобильный клиент)

- Локальное хранилище сообщений/тредов переведено на составные ключи `[chatId,id]`/`[threadId,id]` (IndexedDB v5, SQLite миграция mobile);
- окно refresh токена — 1 час (меньше 24ч TTL), group-call teardown привязан к `userId`, а не к токену;
- опасные действия (удаление/выход/бан/роли/сессии/PIN/бэкап/участники) требуют подтверждения; пароль бэкапа ≥12 символов;
- расшифрованные вложения очищаются при удалении чата/сообщений/лока, на мобильном — ограниченный кэш в `cache/fastchat-attachments`;
- deep-link действия звонка требуют native nonce и подтверждения в приложении; push-payload валидируется; SQLite/ключи исключены из ОС-бэкапов.

Источник: `frontend/src/db/{schema,init,messagesRepo,chatsRepo}.ts`, `mobile/src/platform/{sqliteStorage,attachmentStore}.ts`, `mobile/src/app/useNotificationDeepLinks.ts`.

## Паритет mobile ↔ web (2026-12-28)

- Ключевой цикл mobile: `BackupSetupGate` и `RecipientKeyChangeModal` на уровне `MobileApp`, backup-пароль через `evaluateBackupPassword`, PIN только при наличии server backup, inactivity/background-таймеры в `useMobileLocalLock` (включая проверку истёкшей неактивности при возврате из фона), recovery с проверкой `checkIdentityForDiscard`.
- Звонки: `useMobileGroupCall` поднят в `useMobileClient`/`MobileApp`, групповой экран и бар живут глобально, добавлены переключение звонков через shared `callSwitch`, `GroupCallCard` в таймлайне, список участников, подсветка активного говорящего и адаптивный layout 1/2/3+ (full stage, local PiP, focus filmstrip); тесты покрывают token rotation/account switch и выбор фокуса.
- Чаты: общие `canPinChat`/`canDeleteChat` в `@fastchat/shared/chat/permissions`, удаление чата из `ChatListActionSheet`, presence/bot-индикаторы в заголовке и списке, active inline keyboard panel, `channelAuthorUnverified`, identity/location в тредах, черновики `chatDrafts`, приватная загрузка карты и кэш геолокации, app-level аудиоплеер (`AudioPlayerProvider`/`AudioPlaybackBar`: переживает уход из чата, останавливается при смене аккаунта и локе). `KeyboardScreen` на Android edge-to-edge паддит контент по высоте IME из `keyboardDidShow` (вместо сломанного расчёта `KeyboardAvoidingView`), поэтому композер чата и поле ввода не перекрываются клавиатурой. Многострочный композер явно задаёт `submitBehavior="newline"`/`blurOnSubmit={false}` и нормализует CRLF→LF при отправке/редактировании, а `MessageMarkdown` рендерит строки абзаца отдельными `Text`, сохраняя переносы. Явные скачивания файлов на Android держат foreground service `FastChatDownloadService` (`dataSync`, wake lock до 60 мин) и делают до трёх попыток при обрыве сокета; ошибки пользователю локализованы.
- Логин/профиль/админка: resend code, displayName и компактная иконка выбора языка на экранах входа/адреса сервера (нижний sheet `English` / `Русский`); отдельной web-only кнопки «Обновить кэш» и «Очистить данные» нет — выход из аккаунта отзывает сессию и удаляет локальные ключи, историю, SQLite-базу и файловый кэш, а «Выйти из всех аккаунтов» делает это для всех аккаунтов на устройстве; обновление роли администратора из `/me`, rotate peer key, пагинация пользователей/чатов/сообщений и refresh/поля audit в админке; покрыты backup gate (включая continue-without), recipient-key cancel/stale, inactivity/background-lock, call switch, owner-only групповые настройки, фильтрация ботов, logout/logout-all и админские экраны.
- Осознанные платформенные отличия (passkey/biometric, обновление APK, iOS APNs) зафиксированы в `mobile/README.md`.

Источник: `mobile/App.tsx`, `mobile/src/components/AudioPlayerProvider.tsx`, `mobile/src/app/MobileSession.ts`, `mobile/src/app/settings/MobileSession.test.ts`, `mobile/src/app/settings/{BackupSetupGate,RecipientKeyChangeModal}.tsx`, `mobile/src/app/hooks/useMobileLocalLock.ts`, `mobile/src/screens/common/{AuthLanguageButton,KeyboardScreen}.tsx`, `mobile/src/screens/{LoginScreen,ServerAddressScreen}.tsx`, `mobile/src/screens/chat/{ChatScreen,ThreadScreen}.tsx`, `mobile/src/app/hooks/media/mobileAttachmentManager.ts`, `mobile/modules/fastchat-unified-push/android/src/main/java/com/fastchat/unifiedpush/{FastChatDownloadsModule,FastChatDownloadNotice,FastChatDownloadService}.kt`, `mobile/src/screens/call/{GroupCallScreen,GroupCallParticipantTile}.tsx`, `packages/shared/src/chat/permissions.ts`, `packages/shared/src/calls/callSwitch.test.ts`, `mobile/README.md`.


## Разделители дат и кнопка «к последним сообщениям»

- Веб: `frontend/src/components/chat/MessageList.tsx` — дата-разделители по дням (`formatDateLabel`), плюс плавающая кнопка `chat.scrollToLatest` (Mantine `ActionIcon` с `ArrowDown`), появляющаяся когда Virtuoso `atBottomStateChange` сообщает, что пользователь прокрутил вверх; нажатие скроллит к последней записи.
- Mobile: `mobile/src/screens/chat/parts/ChatTimeline.tsx` — общий `buildDatedTimeline` (один разделитель на день, реверс для inverted `FlatList`), `ChatDateSeparator` и `ScrollToLatestButton`; используется в `ChatMessageList` и `ThreadScreen`. Кнопка появляется при прокрутке вверх (`contentOffset.y > 80`) и возвращает список к offset 0; в переводах добавлен `chat.scrollToLatest`.
- Тесты: `mobile/.../ChatTimeline.test.ts`, `mobile/.../ChatMessageList.test.tsx`, `frontend/.../MessageListInteractions.test.tsx`.
