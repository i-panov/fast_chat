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
| `7739b9d` | П4a | `LastMessagesByChats` и дельты сообщений — по индексу |
| `cb3f052` | П4b | Индекс порядка курсора (00010), `INDEXED BY`, тестовые store на реальных миграциях, тесты планов, фоновый `ANALYZE` |
| `e8e97de` | П5 | `SyncFederated` не отдаёт пустую дельту при сбое выборки чатов |
| `8a8e75a` | П6 | Авторизация: два индексированных запроса, `idx_sessions_prev_token_hash` (00011), дроп `idx_sessions_revoked_at` |
| `caeab69` | П7 | Валидация отчётов о чатах, руны в `RenameFederatedGroup`, правки через catch-up (`Edits`, 00012) |
| `633b146` | П8 | DLQ outbox в БД (00013) + replay через admin API + аудит |
| `2b19c70` | П9 | Ключи пиров: fallback на закреплённый ключ, TOFU и в `ProtocolVersion`, границы кэшей |
| `794a1ea` | П10 | Выделяемые шаги воркеров + тесты (cleanup, file GC, reconcile) |
| `d8cca07` | П11 | Удалены дубли тел миграций и избыточные индексы (00014), ретенции ключей звонков и remote-файлов, UTC-нормализация |
| `6d24487` | П12 | Display name при регистрации, маппинг ошибок `DeleteMessage`, реакции и блокировки |
| `29acfe8` | П13 | `remoteGroupCallDomains` → `RelayDomains`, хелпер `chunked` |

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
`(updated_at, id) > (?, ?)`.

**П4b.** Миграция `00010` создаёт `idx_messages_updated ON
messages(updated_at, id, chat_id, thread_id)`; дельта читается через
`Table("messages INDEXED BY idx_messages_updated")` — индекс закреплён, потому
что для `SELECT *` планировщик иначе выбирает по-чатовый индекс. Тестовые store
всех пакетов строятся через `store.InitDB` (реальные миграции), `InitDB` получил
`ctx`. Тесты `TestMessageDeltaReadsThroughTheCursorIndex`,
`TestLastMessagesReadPerChat` (as-bound `EXPLAIN` через GORM-callback, с
`ANALYZE` и без) и `TestInitDBCreatesTheIndexesTheStoreReliesOn` — схема-паритет.
`Store.RunPlannerStatistics` — полный `ANALYZE` (без `analysis_limit`) на старте
и далее раз в час при устаревании (>24 ч) или росте БД в 1,5 раза; подключён в
`server/run.go`.

## Замеры (база 300 тыс. сообщений, 181 чат, 20 тыс. сессий, SQLite 3.54.1, STAT4 включён)

| Запрос | было | стало |
|---|---|---|
| `LastMessagesByChats`, 60 чатов | 420 мс | 0,4 мс |
| `MessagesChangedSince`, тонкая дельта, без статистики | 175 мс | 2,8 мс |
| `ThreadMessagesChangedSince`, без статистики | до 500 мс | 4,8 мс |
| Полная синхронизация истории (281 страница, 140 тыс. строк) | 50 с | **0,9 с** (худшая страница 6 мс) |
| `ReadStatusesChangedSince`, без статистики / с ANALYZE | 26 мс / 0,12 мс | 0,2–0,9 мс / 0,11 мс (ANALYZE фоново) |
| `GetSessionByTokenE`, неизвестный токен, 20 тыс. сессий | 4,5 мс (скан) | **0,08 мс** |
| `ReactionAggregatesChangedSince`, без / с | 20 мс / 2,5 мс | 2,6–3,3 мс (ANALYZE фоново) |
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
4. ~~**Полная синхронизация истории квадратична.**~~ Исправлено в П4b: индекс порядка
   курсора, 281 страница за 0,9 с (было 50 с).
5. **Тесты работали не на той схеме, что прод** (свой `AutoMigrate` без индексов миграций).
   Исправлено в П4b: все тестовые store строятся через `store.InitDB`.

## Остаток плана

Все пункты П1–П13 и открытые решения П14–П19 закрыты.

| Пункт | Решение | Где |
|---|---|---|
| П14 Allowlist пиров | Политика `open`/`allowlist`/`blocklist` в БД, настраивается в админке | `federation_policy`, `Manager.getPublicKey` |
| П15 Ключи пиров в БД | Таблица `peer_keys`, ротация и удаление через админ-API с аудитом | `store/peer_keys.go`, `service/peer_keys.go` |
| П16 `applied_at` реакций | Реакция из catch-up штампуется моментом применения | `service/federation_catchup.go` |
| П17 Ретенция tombstone'ов | 30 дней, вместе с сессиями и tombstone'ами реакций | `cleanupExpiredState` |
| П18 SMTP | `net/smtp` заменён на `github.com/wneessen/go-mail` | `backend/email/smtp.go` |
| П19 Версия Go | Оставлено как есть: образ 1.27.4, `go.mod` 1.26.12 | — |

Отдельно от списка, сделано позже: **каналы** (роли, инвайты, ники,
боты-админы) — см. страницу вики `mod-channels`.

## Handoff

Точка входа для следующей сессии — `docs/SESSION-STATE.md` (раздел «Handoff»)
и страница вики `handoff-2026-12-12` (в оглавлении `.agents/wiki/wiki/index.md`).

## Проверки (2026-12-12, финальные)

- `make backend:lint` — 0 issues; полный `make lint` — 0 ошибок (44 задокументированных
  `react-hooks/set-state-in-effect` warnings, biome/eslint/sdk/ruff/mypy чисто).
- `make backend:test` — `go test -race` по всем пакетам, ok.
- `make sdk:test`, `make hermes:test` — ok.
- `make frontend:e2e` — **25/25 passed** (Chromium против живого бэкенда).
- `frontend:test` (vitest) локально не гонялся: на Node 26.14 в jsdom нет `localStorage`
  (CI — Node 24); к правкам бэкенда отношения не имеет.

## Не сделано и не входит в список

- `frontend:test` локально — см. выше (окружение, не код).
- Вики обновлена (П14); `docs/wiki/` в корне остаётся untracked и не трогался.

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
