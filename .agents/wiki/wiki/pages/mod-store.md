---
title: Store (SQLite persistence)
category: Modules
summary: Слой store — SQLite через GORM: DSN-прагмы, пул из 4 соединений, UTC-время, 27 goose-миграций, индексы под дельту и статистика планировщика, durable dead letters и in-memory presence.
tags: [module, store, sqlite, gorm, migrations, presence]
sources: [raw/backend-store-db-2026-11-30.go, raw/backend-store-migrations-2026-11-30.go, raw/backend-store-store-2026-11-30.go, raw/backend-store-group_calls-2026-12-02.go]
created: 2026-11-30
updated: 2026-12-27
---

# Store (SQLite persistence)

## Description

`store` — единственный слой, который знает про базу: SQLite через
`github.com/glebarez/sqlite` (чистый Go) и GORM.[^1] Он же держит в памяти то,
что не имеет смысла хранить в БД: presence по соединениям и короткий кэш
ротаций токена.

## Connection setup

Пул намеренно маленький — 4 соединения, потому что драйвер чистый Go и каждое
соединение тащит собственный кэш стейтментов.[^2] Прагмы задаются в DSN, а не
отдельным `PRAGMA` после открытия: только DSN доходит до каждого соединения,
которое откроет пул; подробности и замеры — на странице решения.[^3]

Время принудительно UTC: `NowFunc` возвращает `time.Now().UTC()`, иначе GORM
заполнит поля локальным временем, а курсор синхронизации сравнивается как
текст.[^4]

## Schema and migrations

Схема версионируется через goose (`backend/store/migrations`, 22 версии,
`goose_db_version`): 00001 — переименование legacy-колонки `users.nick` →
`users.username`, 00002 — baseline (весь AutoMigrate-список ниже + индексы),
далее one-way шаги. `InitDB(ctx, dsn)` делает только `goose.Up` — повторный
прогон no-op, upgrade со старой БД идёт по версиям; контекст позволяет
отменить миграции при остановке.[^6]

Порядок версий:
1. переименование legacy-колонки `users.nick` → `users.username`;
2. baseline: AutoMigrate по моделям (ниже) + индексы;
3. backfill `ChatMember.LastReadAt`;
4. удаление пользователей без e-mail (наследие старой регистрации);
5. one-way миграция `users.token` → `sessions` с удалением колонок;
6. backfill `messages.thread_id` (когда-то id треда лежал в `chat_id`);
7. нормализация всех timestamp-колонок к UTC;
8. починка «замёрзших» `updated_at`;
9. индекс дельты read-status `message_read_statuses(read_at, message_id, user_id)`;
10. индекс порядка курсора дельты сообщений `messages(updated_at, id, chat_id, thread_id)`;
11. индексы авторизации: `sessions(prev_token_hash)`, дроп `sessions(revoked_at)`;
12. partial index правок `messages(edited_at, id, chat_id) WHERE edited_at IS NOT NULL`;
13. durable dead letters: таблица `federation_dead_letters`;
14. дроп избыточных индексов (дубли `chat_id`, `next_attempt_at`, `chat_updated`);
15. роли участников чатов и поля каналов;
16. `chat_invites` (инвайты в каналы и группы);
17. `channel_handles` (уникальные `@handle` каналов);
18. `peer_keys` (TOFU-пины федеративных ключей);
19. `federation_policy` (политика федерации);
20. `channel_keys` (версии ключей E2EE-каналов);
21. `messages.view_count` (просмотры каналов вместо per-reader `readBy`);
22. `channel_handle_reservations` (30-дневный резерв старых ников при переименовании);
23. `contact_aliases` (личные алиасы, `REFERENCES users(id) ON DELETE CASCADE`);
24. `messages.mentions` (JSON-массив id упомянутых участников).

Следующая свободная миграция — `00025`. `Store` разбит на доменные репозитории
(см. ниже): сервис работает только с `repository.Repositories`, а `*store.Store`
остаётся SQLite-адаптером и точкой сборки в `New`/`NewWithRepositories`.
Интерфейсы репозиториев — контракт под две реализации: SQLite (сейчас) и
будущий PostgreSQL для крупных инстансов (позже; PostgreSQL-драйвер/миграции не
добавляются, SQLite остаётся дефолтом). Для `contact_aliases` объявлен
`REFERENCES`; остальная схема пока держит целостность в store/service.

Тела past-миграций — и есть исполняемый код: они заморожены в пакете
`store/migrations` и экспортированы (`MigrateLegacyUserColumns`,
`BackfillMessageThreadID`, `RepairFrozenUpdatedAt`, `NormalizeTimestampsToUTC`),
поэтому тесты гоняют ровно ту логику, что прошла на реальной базе. Старый
`store/migrations.go` с копиями этих тел удалён — копии уже разошлись с
оригиналом. Тестовые store тоже строятся через `InitDB` (реальные миграции и
индексы), а не собственным `AutoMigrate`, иначе схема под тестами отличалась бы
от прод-схемы.[^17]

Модели baseline: пользователи, сессии, чаты и
участники, сообщения, реакции, закрепления, блокировки, устройства, треды,
файлы и связи сообщение-файл, tombstone'ы (`deleted_messages`, `deleted_chats`),
read-status, push-подписки, федеративные операции и курсоры, боты и их чаты,
обновления и callback-запросы, состояние bot-father и audit log админов.[^5]

## Indexes

Baseline-миграция (через `AutoMigrate`) создаёт только индексы первичных ключей, поэтому `createIndexes`
добавляет составные индексы под горячие чтения: `messages(chat_id, created_at,
id)` для пагинации, `messages(thread_id, created_at, id)` для тредов,
`chat_members(user_id)` и `(chat_id)` для списка чатов и его N+1-фикса,
`files(hash)` для дедупликации, уникальный `threads(chat_id,
parent_message_id)` — единственный способ сделать «один тред на сообщение»
безопасным при гонке, а также индексы под delta-синк и федеративный outbox.[^7]

Индекс по хешу файла специально **не** уникальный: одинаковое содержимое можно
загрузить под разными именами, а старый уникальный индекс удаляется перед
пересозданием.[^8]

Групповые звонки добавили две модели (`group_calls`, `group_call_keys`) и
partial unique index `group_calls(chat_id) WHERE status = 'active'`: он
гарантирует один активный звонок на чат под конкурентными join, а завершённые
строки истории не конфликтуют.[^16] Карточка звонка — обычное сообщение с
`kind=group_call`; его `kind` получает default `text` при добавлении колонки, а
unread/last-message фильтруют `group_call` явно.

Дельта сообщений читается по имени: `messages INDEXED BY idx_messages_updated`.
Без подсказки планировщик для `SELECT *` выбирает чат-первый
`idx_messages_chat_updated` и на каждой странице собирает и сортирует все
оставшиеся строки чатов — полная синхронизация истории была квадратичной
(281 страница, 50 с на 140 тыс. строк и 340 мс на страницу без статистики).
С индексом порядка курсора та же прогулка занимает 0,9 с (худшая страница
6 мс), а тонкая дельта — 2–3 мс независимо от статистики. Поэтому
`idx_messages_chat_updated` удалён миграцией 00014, а его обязанности делят
`idx_messages_updated` (дельта) и `idx_messages_chat_created` (пагинация).[^18]

## Настройки сервера (2026-12-29)

Миграция `00032_server_settings` создаёт singleton-таблицу `server_settings` (`id = 1`) с nullable `message_edit_ttl`/`message_delete_ttl`, `updated_at` и `updated_by` (`LatestVersion = 32`). `Store.GetServerSettings` возвращает `nil` для отсутствующей строки (нет override), `Store.SetServerSettings` делает upsert и пишет audit `settings.update` в той же транзакции. Сервис разрешает эффективные значения по цепочке БД → конфиг → дефолт 300 секунд.

Источник: `backend/store/server_settings.go`, `backend/store/migrations/00032_server_settings.go`, `backend/model/types.go` §ServerSettings, `backend/service/server_settings.go`.

## Planner statistics

Некоторым запросам нужны счётчики строк, чтобы выбрать индекс: дельта
read-status без статистики шла 26 мс, со статистикой — 0,12 мс. `ANALYZE`
запускает `Store.RunPlannerStatistics`: первый проход сразу после старта, дальше
раз в час при устаревании (>24 ч) или росте базы в 1,5 раза. Анализ полный:
`PRAGMA analysis_limit` здесь вреден — на скошенном ключе он читает первые N
записей индекса и сообщает «1001 строка на ключ» там, где их 300 000, после чего
дельта снова уходит в полный скан. Полный проход стоит ~0,4 с на 300 тыс. строк
и берёт write-lock на это время, поэтому он не запускается по короткому
таймеру.[^19]

## One-way repairs

Три восстановления стоит помнить, потому что они молча влияют на синхронизацию:

- **Бэкфилл `thread_id`.** Раньше `chat_id` хранил id треда, и такие строки
  выпадали из всех чат-запросов; миграция переносит их в реальный чат и
  проставляет `thread_id`, включая строки удалённых тредов.[^9]
- **Нормализация в UTC.** Все timestamp-колонки, по которым идёт сравнение или
  сортировка в SQL, переписываются к `+00:00`: без этого строка, записанная
  западнее UTC, сравнивалась как текст и выпадала из дельты.[^10]
- **Починка `updated_at`.** Модель когда-то несла `default:0`, из-за чего
  федеративные вставки писали фиксированный инстант, и сообщения не попадали в
  `updated_at >= since`; строки с `updated_at < created_at` переписываются.[^11]

## In-memory state

Store считает соединения по пользователю и по сессии: сессия онлайн, пока у неё
есть хотя бы одно соединение, независимо от других сессий того же
пользователя.[^12] Для звонков хранится не только флаг, но и время потери
последнего соединения (`offlineSince`): короткий разрыв — это сетевой сбой, и
звонок его переживает, а ушедший клиент звонка не держит.[^13]

Боты не имеют SSE-соединения, поэтому их presence ставится напрямую
(`SetPresence`) и возвращает, изменилось ли состояние — чтобы рассылать только
переходы.[^14]

Ещё один кэш — последняя ротация токена сессии: параллельные refresh одного
устройства не должны выпустить два разных токена и убить друг друга.[^15]

Очередь операций, от которых outbox отказался, durable: строки
`federation_dead_letters` живут в базе (ретенция — новейшие 1000, replay через
admin API), а в памяти остаётся только зеркало и счётчик вытесненных записей.[^20]

## Decisions

### Presence остаётся в `store`: в отдельный пакет не выделяем (2026-12-09)

Контекст: предложение вынести presence-часть `backend/store/store.go`
в `backend/store/presence`. Варианты: (а) выделить; (б) оставить.
Факты: разрез почти чистый (6 методов — `AddConnectionForSession`,
`RemoveConnectionForSession`, `IsSessionOnline`, `SetPresence`,
`IsOnline`, `OfflineSince` — плюс 4 поля и 2 мьютекса), но объём
переноса ~140 строк из 215 всего файла, то есть за порогом «тривиально»
(<100 строк). Разрез не идеально чистый: `store/users.go` (SearchUsers)
читает `s.onlineMu`/`s.online` напрямую, а читателей публичного API —
11 файлов в трёх местах: `transport/` (`auth.go` — Add,
`transport.go` — Remove, `users.go` — IsOnline), `service/` (7 файлов:
`users.go`, `chat_views.go`, `sync.go`, `messages.go`, `push.go`,
`bot_presence.go`, `bot_father.go`) и `server/run.go`
(`OfflineSince` → `calls.NewManager`).
Выигрыш — ужатие файла 215 → ~70 строк — не окупает churn и риск
рассинхрона прямых чтений карты. Покрытие уже есть
(`store_presence_test.go`, `TestAddConnectionForSession`).
Решение: не выделяем; пересмотр — если `store.go` вырастет
за ~500 строк или появится второй потребитель presence помимо `Store`.

### GORM hot paths: sqlc не внедряем, точечных оптимизаций не требуется (2026-12-09)

Контекст: предложение переписать 2–3 самых горячих запроса на sqlc.
Варианты: (а) точечная оптимизация с тестом; (б) не трогать.
Факты по трём горячим путям: список чатов `GetUserChatsE` — N+1 уже
убран (один батч-запрос memberships на все чаты + комментарий в коде),
индексы `idx_chat_members_user`/`idx_chat_members_chat` есть; дельта
синка (`MessagesChangedSince`, tombstones, лимит 500/страница) —
индексы `idx_messages_chat_updated`, `idx_deleted_messages_chat_time`,
`idx_deleted_chats_user_time` есть; пагинация сообщений
(`message_query.go`, `ORDER BY created_at DESC, id DESC`) — композитный
индекс `idx_messages_chat_created` есть. На уровне сервиса N+1 тоже
закрыты батч-геттерами (`GetUsersFullByIDs`, `GetBotsByUserIDs`,
`GetFilesByIDs`, `GetPinnedMessageIDsByChats`, `LastSeenByUserIDs`),
а `IsOnline` в циклах — in-memory чтение под RLock, не запрос.
EXPLAIN без БД не гонялся сознательно: код и индексы уже сходятся.
Решение: «не подтверждено — не трогаем», полслоя не переписываем;
пересмотр — только по данным профайлинга/медленных запросов
с прода, а не по подозрениям.

Пересмотр (2026-12-12): профайлинг на базе 300 тыс. сообщений/20 тыс. сессий
состоялся, и индексы «есть» не значит «выбираются». Список чатов читал всю
историю `ROW_NUMBER()`-окном (420 мс → 0,4 мс после перехода на спуск по
`idx_messages_chat_created`); дельта без статистики планировщика уходила в
`idx_messages_thread_created` (175 мс → 2,8 мс); неизвестный токен авторизации
сканировал сессии (4,5 мс → 0,08 мс после разделения `OR` на два индексированных
запроса). Вывод прежний — sqlc не нужен, — но точечные правки запросов и
индексов по данным профайлинга оказались оправданы. Замеры и история правок
жили в удалённом плане ревью; сами индексы и их обоснование — в
`backend/store/migrations/` и в `store/sync.go`.

## Доменные репозитории и будущий PostgreSQL (2026-12-25)

Пакет `backend/store/repository` описывает контракты хранения без GORM и
`*sql.DB`: `Users`, `Auth`, `Presence`, `Admin`, `Chats`, `Invites`,
`ChannelKeys`, `Messages`, `Threads`, `Reads`, `Reactions`, `Pins`, `Files`,
`Bots`, `Push`, `Blocks`, `GroupCalls`, `Federation`, `Aliases`. Текущая
SQLite-реализация — тонкий адаптер `Store.Repositories()` (embedding `*Store`),
который заполняет все домены. `Service` больше не хранит `*store.Store`: все
доменные пути работают через `s.repos.<Domain>`, а `NewWithRepositories` умеет
принимать любую реализацию контрактов. Контрактный тест
`backend/store/repository/contract_test.go` вынесен в функцию
`runRepositoryContract`, которую позже можно запустить против PostgreSQL через
`TEST_POSTGRES_DSN` без переписывания сценариев. Миграции `00023_contact_aliases`
(таблица с `REFERENCES users(id) ON DELETE CASCADE`) и
`00024_message_mentions` (`messages.mentions` JSON для mention-id) учитывают
включённый `foreign_keys(1)`.

## Appearances in Sources

- `raw/backend-store-db-2026-11-30.go` L24-192 — пул, прагмы, `InitDB`.
- `raw/backend-store-migrations-2026-11-30.go` L74-419 — индексы и починки.
- `raw/backend-store-store-2026-11-30.go` L12-219 — presence и кэш ротаций.

## Related Concepts

- [[dec-sqlite-pragmas](pages/dec-sqlite-pragmas.md)] — почему прагмы заданы именно так и с какими замерами.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — как эти индексы используются дельтой.
- [[mod-reactions](pages/mod-reactions.md)] — таблицы реакций и их tombstone'ы.
- [[mod-read-status](pages/mod-read-status.md)] — таблица статусов и bulk-upsert.
- [[flow-message-send](pages/flow-message-send.md)] — путь записи сообщения и его tombstone.
- [[mod-backend](pages/mod-backend.md)] — место `store` среди слоёв.
- [[mod-group-calls](pages/mod-group-calls.md)] — таблицы звонков, карточки и ключей, partial unique index активного звонка.

[^1]: raw/backend-store-db-2026-11-30.go §Package L1 — "Package store provides data persistence using SQLite via GORM."
[^2]: raw/backend-store-db-2026-11-30.go §maxOpenConns L24-27 — "maxOpenConns bounds the SQLite connection pool." ... "const maxOpenConns = 4"
[^3]: raw/backend-store-db-2026-11-30.go §withPragmas L29-30 — "withPragmas puts the driver's per-connection settings into the DSN, which is" ... "the only place that reaches every connection the pool opens."
[^4]: raw/backend-store-db-2026-11-30.go §InitDB L103-108 — "GORM defaults to time.Now().Local() for fields it fills in itself" ... "NowFunc: func() time.Time { return time.Now().UTC() },"
[^5]: raw/backend-store-db-2026-11-30.go §InitDB [synthesis] L118-146 — вызов `AutoMigrate` перечисляет 25 моделей схемы
[^6]: raw/backend-store-db-2026-11-30.go §InitDB [synthesis] L114-182 — порядок шагов: имя колонки, AutoMigrate, индексы, чистка пользователей, `users.token`, `thread_id`, UTC, `updated_at`
[^7]: raw/backend-store-migrations-2026-11-30.go §createIndexes [synthesis] L90-149 — список индексов и комментарии, зачем каждый нужен
[^8]: raw/backend-store-migrations-2026-11-30.go §createIndexes L82-85 — "Files can share a hash" ... "drop it so the CREATE INDEX below rebuilds a plain index."
[^9]: raw/backend-store-migrations-2026-11-30.go §backfillMessageThreadID L163-167 — "chat_id used to hold the thread id for thread messages" ... "thread_id = the old chat_id value"
[^10]: raw/backend-store-migrations-2026-11-30.go §utcTimestampColumns L245-253 — "Timestamps are stored as text carrying a numeric UTC offset" ... "force a scan."
[^11]: raw/backend-store-migrations-2026-11-30.go §repairFrozenUpdatedAt L225-239 — "repairFrozenUpdatedAt fixes messages poisoned by the" ... "WHERE unixepoch(updated_at) < unixepoch(created_at)"
[^12]: raw/backend-store-store-2026-11-30.go §Store L17-19 — "sessionConns counts the open connections of each session." ... "other sessions of the same user."
[^13]: raw/backend-store-store-2026-11-30.go §Store L24-26 — "offlineSince is when a user lost the last connection." ... "the call domain needs the time and not only"
[^14]: raw/backend-store-store-2026-11-30.go §SetPresence L163-165 — "SetPresence marks a bot online or offline." ... "so the caller only broadcasts a"
[^15]: raw/backend-store-store-2026-11-30.go §Store L30-32 — "refreshMu guards lastRotations" ... "mint two different tokens and kill each other."
[^16]: raw/backend-store-group_calls-2026-12-02.go §CreateGroupCall L32-70 — транзакция звонка и карточки; partial index — `backend/store/migrations.go`.

[^17]: backend/store/migrations/migrations.go §LatestVersion — "const LatestVersion = 24" (следующая свободная — `00025`); backend/store/db.go §InitDB — сигнатура `InitDB(ctx, dsn)` и только `goose.Up`; тесты — backend/store/store_test.go §newTestStore.
[^18]: backend/store/sync.go §messagesChangedSince L70-100 — "The index is named on purpose." ... "340ms for one page and a quadratic full-history sync"; backend/store/migrations/00010_messages_cursor_index.go.
[^19]: backend/store/planner.go §RunPlannerStatistics/refreshPlannerStatistics L27-100 — условия прохода и "PRAGMA analysis_limit must not be used here".
[^20]: backend/store/federation.go §AddFederationDeadLetter/ListFederationDeadLetters L97-160 — ретенция "newest 1000"; backend/federation/outbox.go §DeadLetterStore; backend/transport/admin.go §admin-replay-federation-dead-letter.

[^21]: backend/store/repository/repositories.go + domain-файлы — 19 доменных интерфейсов; backend/service/service.go §New/NewWithRepositories — сервис получает только `repository.Repositories`; backend/store/repositories.go §Store.Repositories — SQLite-адаптер и compile-time assertions; backend/store/repository/contract_test.go §runRepositoryContract — общий контрактный сценарий; backend/store/migrations/00023_contact_aliases.go — FK на users; backend/store/migrations/00024_message_mentions.go — колонка mentions.

[^22]: backend/store/store.go §AddConnectionForSession/RemoveConnectionForSession — счётчик соединений и онлайн-флаг меняются под одной блокировкой (устранена гонка reconnect); backend/store/messages.go §ExpireSecretMessages — durable-редактирование истёкших одноразовых токенов; backend/store/sessions.go §DeleteOldSessions — батчевая чистка старых сессий; backend/store/migrations/migrations.go §LatestVersion = 27.


## Ревью-2026-12-26 (добор Low): ошибки чтения, удаление чата, push-секрет

- Геттеры store различили «нет строки» и сбой БД: `GetPeerKeyE`, `GetUserByIDE`, `GetUserByUsernameE`, `GetChatE`, `GetBotE`/`GetBotByTokenHashE`/`GetBotChat*E`/`GetBotCallbackQueryE`/`GetBotFatherStateE`, `GetInviteE`, `LatestChannelKeyE`, `LatestGroupCallKeyE`, `GetKeyBackupE`, `FindFileByHash*E`/`FileExistsByHashE`, `GetThreadByParentMessageE`, `GetChatBotIDE`, `GetSessionByIDE`; все сервисные и транспортные вызовы перечисленных bool-геттеров переведены на `...E` (ошибка БД идёт как 5xx, отсутствие строки — как 404/403/ошибка домена), внутренние вызовы store (удаление/члены/группы) тоже используют `GetChatE`.
- `DeleteChat` двухфазный: короткая транзакция пишет tombstones и удаляет строку чата, затем сообщения удаляются батчами по `deleteBatchRows` отдельными транзакциями (с tombstones, reactions/read receipts/files), финальная транзакция чистит пины/треды/участников/звонки/бот-чаты; 34k-сообщений тест проходит без долгой write-блокировки.[^review26-store]
- Миграция `00030_push_payload_secret` добавляет `payload_secret` подписки (HMAC push-payload), `LatestVersion = 30`.

[^review26-store]: backend/store/{chat_delete,users,chats,bots,chat_invites,channel_keys,group_calls,files,threads,bot_users}.go; backend/store/error_getters_test.go; backend/service/calls_federated.go, backend/service/bots_messages.go, backend/service/channel_invites.go, backend/service/files.go; backend/transport/federated*.go.
