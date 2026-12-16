# Состояние работ

Единственный файл о том, где сейчас проект и что делать дальше. Новая сессия
(на любом компьютере) поднимается по нему за один ход: здесь состояние, планы,
точки входа и грабли. Историю сессий и отчёты ревью не храним — они отработаны.

- Обновлено: 2026-12-16.
- Ветка: `master`, **всё запушено** (`origin/master` = HEAD).
- Счётчики сборок: `backend/VERSION` = 36, `frontend/VERSION` = 24.
  Оба файла принадлежат pre-commit хуку — руками не править.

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
| SSE-транспорт, логика звонков и мелкие контроллеры в `@fastchat/shared`: `SseTransportController` за `SseTransportPort`, `PushNotificationController` за `PushPort`, `TypingController`, `PendingFileUrlTracker`/создание вложений, `locationPicker` reducer, загрузка `serverConfig`; call signaling/state/endings/UI/store, group-call keys/key-exchange/policy и `handleCallEvent` в `shared/calls` | готово | `mod-shared`, `mod-frontend` |

## Что осталось сделать

- Скелет React Native и нативные адаптеры: SQLite-репозитории за
  `StoragePort`, JSI libsodium, SecureStore, SSE-транспорт через `SseTransportPort`,
  Unified Push через ntfy (`PushPort`), CallKeep/WebRTC/LiveKit. Веб-часть выноса
  платформенно-нейтральной логики закрыта; в `frontend` остались платформенные
  адаптеры и UI-обвязки.
- Остальное — по новым задачам и результатам ревью.

## Правила работы

- `AGENTS.md` — обязателен к прочтению: режим только-чтения, запрет коммитов без
  разрешения, порядок исправления замечаний ревью, границы хода.
- Вики обновляется вместе с кодом (`wiki-update`), страница модуля — через
  `wiki-ingest`.
- Миграции: следующая свободная — `00023`
  (`00022_channel_handle_reservations` уже занята). Нумеруются монотонно,
  `LatestVersion` в `backend/store/migrations/migrations.go` поднимается вместе
  с файлом.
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
