# План исправлений по ревью бэкенда — состояние и остаток

Источник правды о работе по списку исправлений бэкенда (ревью от 2026-12-12).
Самодостаточен: новая сессия поднимается по этому файлу без истории чата.

- Обновлено: 2026-12-12.
- Ветка `master`. Пользователь разрешил коммитить по фазам самостоятельно;
  **push не разрешён**.
- Правила — `AGENTS.md` (после пункта: `make backend:lint`, `make backend:test`;
  в конце — полный `make lint`/`make test`, `make frontend:e2e`, вики через `wiki-update`).
- Порядок работ — раздел «Остаток плана». Каждый пункт заканчивается коммитом.

## Сделано (закоммичено)

| Коммит | Пункт | Суть |
|---|---|---|
| `4cf316b` | П1 | Валидация клиентских id + единый хелпер пути |
| `ca62660` | П2 | Outbox: 404 после 5 попыток, невалидный URL — permanent |
| `18e7d61` | П3 | `updated_at` восстановленных catch-up строк = момент применения |
| см. `git log` | П4a | `LastMessagesByChats` и дельты сообщений — по индексу |

Детали по пунктам.

**П1.** `internal/ids.ValidOpaqueID` (`[A-Za-z0-9._-]`, ≤128, не `.`/`..`) — на
входе для id сообщений (user API и Bot API) и для id, которые присылает пир
(чат, сообщение, тред); catch-up пропускает отравленную строку навсегда
(`ErrFederatedIDInvalid` входит в `isPermanentFederationApplyError`).
`federation.Path` / `ChatMessagesPath` / `MessagePath` экранируют каждый сегмент;
тест `TestNoHandBuiltPaths` (AST) запрещает ручную конкатенацию литералов
`"/api/federated/"`. `service.RelayDomains` / `RelayHolders` заменили циклы сбора
доменов (в transport тоже, `federatedMutationTargets` удалён). `RemoteServerFromIDFor`
проверяет форму всего user id.

**П2.** 404 из outbox: `outboxMissingAttempts = 5` (сумма задержек 75 c — больше двух
раундов catch-up пира в 30 c), потом dead letter; остальные сбои — прежние 50 попыток.
`errInvalidURL` — permanent.

**П3.** `store.AddRawMessageOnce`: пустой `updated_at` = текущее время, а не
`created_at` источника. Строки, восстановленные до этого изменения, не тронуты.

**П4a.** `LastMessagesByChats` — спуск по `idx_messages_chat_created` на каждый чат.
Дельты сообщений (`messagesChangedSince`): фильтр треда — функция столбца
(`ifnull(thread_id, '') = ''` / `<> ''`), курсор — одно row-value
`(updated_at, id) > (?, ?)`. Оба запроса больше не зависят от статистики планировщика.

## Замеры (база 300 тыс. сообщений, 181 чат, 20 тыс. сессий, SQLite 3.54.1, STAT4 включён)

| Запрос | было | стало |
|---|---|---|
| `LastMessagesByChats`, 60 чатов | 420 мс | 0,4 мс |
| `MessagesChangedSince`, тонкая дельта, без статистики | 175 мс | 2,8 мс |
| `ThreadMessagesChangedSince`, без статистики | до 500 мс | 4,8 мс |
| Полная синхронизация истории (281 страница, 140 тыс. строк) | 50 с | **не исправлено** (0,3 с с индексом порядка курсора — П4b) |
| `ReadStatusesChangedSince`, без статистики / с ANALYZE | 26 мс / 0,12 мс | зависит от ANALYZE (П4b) |
| `ReactionAggregatesChangedSince`, без / с | 20 мс / 2,5 мс | зависит от ANALYZE (П4b) |
| `ANALYZE` полный / с `analysis_limit=1000` | 380 мс / 37 мс | полный (см. ниже) |

Стенд — временный, вне репозитория: `/tmp/fastchat-review/probe` (отдельный Go-модуль с
`replace fast_chat => backend`; подкоманды `scale` — генератор базы, `last`, `analyze3`
… `analyze15`). `/tmp` может быть вычищен — тогда воспроизвести: 60 чатов, по ~5000
сообщений на чат, `created_at` по секунде на строку, плюс 30 тыс. тредовых.

## Ключевые находки (не выводятся из кода)

1. **`PRAGMA analysis_limit` здесь вредит.** Сэмпл первых N записей индекса на скошенном
   ключе даёт ложное среднее: `idx_messages_thread_created` → «1001 строка на ключ» вместо
   300 000 (почти все сообщения — чат-уровня). Планировщик берёт этот индекс для
   `thread_id = ''`, и дельта стоит 170 мс вместо 0,4 мс. Нужен только **полный** `ANALYZE`.
2. **Планировщик для `SELECT *` выбирает по-чатовый `idx_messages_chat_updated`**, для узкой
   проекции — покрывающий индекс порядка курсора. Поэтому индекс надо закреплять явно.
3. **Кэш подготовленных выражений вводит в заблуждение при замерах.** После `DROP TABLE
   sqlite_stat*` соединение продолжает выполнять прежний план, а `EXPLAIN QUERY PLAN`
   показывает новый. Каждый режим статистики мерить в отдельном процессе.
4. **Полная синхронизация истории квадратична** (каждая страница собирает и сортирует всё
   оставшееся). Линейно её делает покрывающий индекс `(updated_at, id, chat_id, thread_id)`:
   281 страница за 0,3 с, худшая — 2 мс. Происходит на каждом новом устройстве/логине.
5. **Тесты работают не на той схеме, что прод.** Прод-схема создаётся один раз миграцией
   `00002` (AutoMigrate + явные индексы), тесты — своим `AutoMigrate` без этих индексов
   (79 индексов против десятков). Любой `INDEXED BY` в прод-запросе требует, чтобы тесты
   строились через `store.InitDB`.

## Остаток плана (по порядку)

### П4b — закончить производительность

1. Миграция `00010`: `CREATE INDEX IF NOT EXISTS idx_messages_updated ON
   messages(updated_at, id, chat_id, thread_id)`; `LatestVersion = 10`; down — `DROP INDEX`.
2. `messagesChangedSince`: закрепить индекс (`FROM messages INDEXED BY idx_messages_updated`,
   raw SQL + `Scan(&msgs)`), иначе полная история остаётся квадратичной.
3. Перевести тестовые store на реальные миграции: `store.InitDB(":memory:")` вместо
   `gorm.Open(":memory:") + AutoMigrate` (для конкурентных тестов — файл). Места:
   `store/store_test.go` (`newTestStore`), `store/read_statuses_test.go`, `store/timestamps_test.go`,
   `service/files_test.go`, `service/federation_test.go` (`newFedTestService`), `service/push_test.go`,
   `transport/test_helpers.go`, `transport/transport_test.go`, `server/run_test.go` (3 места),
   `server/middleware_test.go`. Без этого `INDEXED BY` падает с «no such index».
4. Тесты планов (as-bound `EXPLAIN`, как `planOf` стенда: GORM-callback + те же Vars):
   страница дельты идёт по `idx_messages_updated`, `LastMessagesByChats` — по
   `idx_messages_chat_created` — и без статистики, и с ней.
5. `ANALYZE` — полный, в `InitDB` после миграций + `Store.RunPlannerStatistics(ctx)`:
   проверка раз в час, перезапуск при росте `PRAGMA page_count` в ≥1,5 раза или раз в 24 ч
   (полный ANALYZE держит write-lock ~0,4 c на 300 тыс. строк — поэтому не по короткому таймеру).
   Подключить в `server/run.go` (`startWorkers` нужен `st`).

### П5 — SyncFederated

Ошибка вместо пустой дельты при сбое `GetFederatedChatIDs` (`service/federation.go`,
~стр. 741): сейчас сбой читается как «изменений нет» и курсор пира уезжает вперёд.

### П6 — авторизация

`GetSessionByTokenE`: `token_hash = ? OR prev_token_hash = …` + сортировка. Без статистики
план идёт по `idx_sessions_revoked_at`; неизвестный токен — 4,5 мс на 20 тыс. сессий и со
статистикой. Разбить на два индексированных запроса, добавить индекс по `prev_token_hash`
(миграция 00011), убрать неиспользуемый индекс по `revoked_at`, если он никому не нужен.

### П7 — федерация, приём данных

- Валидация catch-up DTO в `ensureRemoteChatAt` (тип, владелец, участники): сейчас поддельная
  дельта создаёт чат с `type="self"`, владельцем-локальным пользователем и участниками-призраками.
- `RenameFederatedGroup`: `len(name) > groupNameMaxLen` считает байты — 35 кириллических букв
  отклоняются репликой; считать руны, как локальный путь.
- Применение правок в catch-up (сейчас правки не чинятся); `updated_at` = момент применения.

### П8 — постоянные DLQ outbox

Dead letters хранятся в памяти (`federation/outbox.go`, лимит 1000, теряются при рестарте).
Перенести в БД через интерфейс `Outbox`, добавить replay через admin API
(сейчас только чтение `GET /api/admin/federation/dead-letters`).

### П9 — ключи пиров

Fallback на закреплённый ключ при сбое `.well-known`; очистка `negCache`; границы кэшей.

### П10 — тесты

Реальные миграции в transport/service (совпадает с П4b п.3), тесты планов (П4b п.4),
schema parity (тест, сравнивающий схему тестовой БД и прод: список индексов), выделимые
шаги воркеров.

### П11 — схема

Дедуп индексов: `idx_federation_ops_next_attempt` / `idx_federation_ops_next_attempt_at`,
`idx_threads_chat` / `idx_threads_chat_id`, избыточные `idx_federation_ops_remote_server`,
`idx_messages_chat_id`; после П4b проверить, нужен ли ещё `idx_messages_chat_updated`.
Ретенции: `group_call_keys`, remote files. Нормализация времени в store.
Удалить `store/migrations.go` (дубли тел миграций `00006`–`00008`; сначала проверить
использование), поправить заголовок `store/migrations/migrations.go` («00001…00008»).

### П12 — мелкие баги

Display name при регистрации (`service/auth.go` `CompleteRegistration`), маппинг ошибок
`DeleteMessage`, реакции и блокировки.

### П13 — дубли

`remoteGroupCallDomains` (`service/group_calls_federated.go`, ~стр. 470) → `RelayDomains`;
хелпер чанкования; мёртвый код; устаревшие комментарии.

### П14 — документация

Вики (`wiki-update`): `mod-store.md` (пересмотреть решение от 2026-12-09 о GORM hot paths —
есть данные профилирования), `api-federation-protocol.md` (Delivery: 404 — 5 попыток,
остальные — 50; правила id), `dec-sync-page-cursor.md`, новая страница про `federation.Path`
и `internal/ids`. Обновить `docs/SESSION-STATE.md`, `docs/REVIEW-BACKLOG.md`, закрыть этот файл.

### [решение] — спросить пользователя пакетом

Allowlist пиров; закрепление ключей пиров в БД + ротация; `applied_at` для реакций
(реакция, восстановленная catch-up, хранит время источника и невидима клиенту,
синхронизировавшемуся позже — тот же класс, что П3); ретенция tombstone'ов; версия Go в
Dockerfile; SMTP-библиотека.

## Не сделано и не входит в список

- `make frontend:e2e` в этой сессии не запускался.
- Вики не обновлялась (П14).

## Грабли окружения

- Go: локальный 1.26.11 < go.mod 1.26.12 — все go-команды с `GOTOOLCHAIN=auto`.
- Хуки: в клоне не был задан `core.hooksPath` (первый коммит прошёл без гейтов и без
  подъёма `backend/VERSION`). Исправлено: выполнен `make setup`; коммит П1 пересоздан
  как `4cf316b`. После свежего клона — `make setup` сначала.
- `make lint` падал на frontend/sdk из-за устаревших `node_modules` (biome 2.4.5 против
  2.6.10 в lock). Исправлено: `npm install --no-audit --no-fund` в `frontend/` и `sdk/typescript/`.
- Фронтовые vitest локально падают на Node 26.14.0 (`localStorage` без
  `--localstorage-file` не определён в jsdom); CI гоняет их на Node 24. К правкам бэкенда
  отношения не имеет; полный `make test` локально красный только из-за фронта
  (backend, sdk, hermes — зелёные).
- `git add -A` нельзя: в репозитории есть untracked `docs/wiki/` (не наш — не трогать).
  Индексировать явные пути.
- Линтер: `paralleltest` в тестах отключён, `err113` — нет (в тестах нельзя `errors.New` inline);
  `gocritic importShadow` ловит локальные переменные `ids` в файлах, импортирующих `internal/ids`.
