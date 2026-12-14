# SESSION-STATE.md

Живое состояние работ по fast_chat. Нужен, чтобы состояние проекта не жило только
в истории чата: новая сессия поднимается за один ход по этому файлу.

- Обновлено: 2026-12-14 (каналы + закрытые решения handoff П14–П19).
- **Главный документ по работе — этот раздел.** Детальный план с замерами и
  находками — `docs/REVIEW-FIX-PLAN.md`. Правила — `AGENTS.md`, проверки —
  `make lint`, `make test`, `make frontend:e2e`.
- База: `master`, **всё запушено** (`origin/master` = HEAD). Более ранняя
  ветка `review-followup-phase1` (worktree `.worktrees/review-phase1`) — Фазы 1–5
  закоммичены.
- Обновлять при изменении состава остатка, а не после каждого шага.

## Текущая сессия: каналы (2026-12-14) — закоммичено

Появился новый тип чата **канал**: пишут только владелец и админы, остальные
подписчики читают. Описание модуля — страница вики `mod-channels`, кратко ниже.

Что сделано:

- роли `ChatMember.Role` (`owner`/`admin`/`member`/`subscriber`) + миграция
  `00015` с бэкфиллом владельцев; хелперы `RoleOf`/`CanPost`/`CanManage`/
  `CanManageAdmins`;
- запрет записи подписчику на сервере (`ErrChannelReadOnly` → 403), а не только
  скрытый композер;
- `Chat.Description`/`EncryptionMode`/`Username`; публичный канал — plaintext,
  приватный — существующая pairwise-E2EE с лимитом 500 подписчиков;
- ники каналов в общем пространстве с никами людей (миграция `00017`,
  частичный уникальный индекс) + resolve `GET /api/chats/by-username/{handle}`;
- инвайты `ChatInvite` (миграция `00016`): create/list/revoke/preview/join,
  атомарный `max_uses`, счётчик не тратится на уже-участника и полный канал;
- боты как админы канала: добавление только владельцем, гейт режима
  шифрования, рассылка поста всем подписчикам, edit/delete, Bot API
  `getMyChannels`/`getChannelDeviceKeys`, методы в Python- и TS-SDK;
- UI: создание канала из сайдбара, настройки (имя/описание/ник, админы с
  повышением и понижением, инвайт-ссылки с копированием), скрытый композер у
  подписчика, автор виден только админам, маршрут `/join/<token>`;
- админка: политика федерации (`open`/`allowlist`/`blocklist`) и таблица
  закреплённых ключей пиров с ротацией — П14/П15 из handoff.

Что осталось по каналам (осознанно отложено):

- вариант B — настоящая анонимность автора через ключ канала
  (`mod-channels-deferred-anonymity`);
- федерация каналов, счётчик просмотров вместо `readBy`, резервирование ников;
- тесты инвайтов, гонки `max_uses`, бота-админа и уникальности ников —
  покрыты только роли и запрет записи.

## Закрытые решения handoff (2026-12-14)

П14–П19 из `docs/REVIEW-FIX-PLAN.md` больше не открыты: политика федерации,
ключи пиров в БД, штамп реакций моментом применения, ретенция tombstone'ов
30 дней и замена `net/smtp` на `go-mail` реализованы; вопрос про версию Go
снят. Открытых решений за пользователем нет.

## Handoff: исправления по ревью бэкенда (2026-12-12) — работа закрыта

Ревью бэкенда (архитектура, БД, федерация, тесты) дало список из 14 пунктов.
**П1–П19 выполнены и запушены**; раздел «Решения handoff» ниже фиксирует, как
именно закрыт каждый пункт.

### Коммиты (все в `master`, push не делался)

| Коммит | Пункт | Что изменено |
|---|---|---|
| `4cf316b` | П1 | `internal/ids.ValidOpaqueID`/`ValidUserID`; `federation.Path`/`ChatMessagesPath`/`MessagePath`; `service.RelayDomains`/`RelayHolders`; id проверяются на входе (user API, Bot API, id от пира); `ErrFederatedIDInvalid` permanent для catch-up |
| `ca62660` | П2 | outbox: 404 — 5 попыток (`outboxMissingAttempts`), невалидный URL — permanent; общий `drop()` |
| `18e7d61` | П3 | `AddRawMessageOnce`: пустой `updated_at` = момент применения (не `created_at` источника) |
| `7739b9d` | П4a | `LastMessagesByChats` — спуск по `idx_messages_chat_created` на чат; дельта: `ifnull(thread_id,'')`, row-value курсор |
| `cb3f052` | П4b | миграция 00010 `idx_messages_updated`; дельта `INDEXED BY`; тестовые store на `InitDB(ctx, dsn)`; тесты планов; `Store.RunPlannerStatistics` (полный `ANALYZE`, не `analysis_limit`) |
| `e8e97de` | П5 | `GetFederatedChatIDs` возвращает ошибку; `SyncFederated` не отдаёт пустую дельту |
| `8a8e75a` | П6 | авторизация: два индексированных запроса; миграция 00011 (`idx_sessions_prev_token_hash`, дроп `idx_sessions_revoked_at`); `Find` вместо `First` |
| `caeab69` | П7 | `validFederatedChatReport` (тип/владелец/участники при создании реплики); руны в `RenameFederatedGroup`; `Edits` в фед. дельте + миграция 00012 + применение на приёмнике |
| `633b146` | П8 | `federation_dead_letters` (00013) + reтенция 1000 + `POST …/dead-letters/{id}/replay` + аудит |
| `2b19c70` | П9 | fallback на закреплённый ключ при сбое `.well-known`; TOFU и в `ProtocolVersion`; границы кэшей `maxCachedPeers` |
| `794a1ea` | П10 | `cleanupExpiredState` + шаговые тесты cleanup/file-GC/reconcile |
| `d8cca07` | П11 | удалён `store/migrations.go` (тела экспортированы из `store/migrations`); 00014 дроп 5 дублей индексов; ретенции ключей звонков и remote-файлов; UTC-нормализация в store |
| `6d24487` | П12 | display name при регистрации (общий валидатор, маппинг 400); маппинг ошибок `DeleteMessage`; реакции проверяют блокировку |
| `29acfe8` | П13 | `remoteGroupCallDomains` → `RelayDomains`; хелпер `store.chunked` на все IN-списки; `callChatTypePrivate = chatTypePrivate` |
| `4eaa8ac` | П14 | вики: mod-store, api-federation-protocol, dec-sync-page-cursor, mod-admin, mod-reactions, flow-request-auth |
| `bfcc948`, `8b5178e`, `1949185` | П14 | REVIEW-BACKLOG, итоги гейтов, открытые вопросы с рекомендациями |

### Состояние по областям (что уже сделано — не переделывать)

- **Идентификаторы:** `internal/ids` — единственное место правил; `MaxIDLen = 128`,
  charset `[A-Za-z0-9._-]`, `.`/`..` запрещены. `service.MaxMessageIDLen = ids.MaxIDLen`.
  `ErrFederatedIDInvalid` входит в `isPermanentFederationApplyError`.
- **Пути федерации:** только `federation.Path`/`ChatMessagesPath`/`MessagePath`;
  `federation/path_test.go:TestNoHandBuiltPaths` (AST) запрещает литерал
  `"/api/federated/"` в конкатенации.
- **Релеи:** `service/federation_relay.go` — `RelayDomains`, `RelayHolders`,
  `canRelayFrom`; transport использует `svc.RelayHolders` (свой
  `federatedMutationTargets` удалён).
- **Outbox:** `federation/outbox.go`; 404 — 5 попыток; прочие 4xx — сразу;
  5xx/сеть/401 — 50; DLQ пишется в БД через `DeadLetterStore` (assert на outbox);
  `EnqueueRaw` — replay.
- **Дельта синка:** `store/sync.go`: `messagesChangedSince` с `INDEXED BY
  idx_messages_updated`; `EditedMessagesSince` — `INDEXED BY idx_messages_edited`
  (partial). Любой новый список дельты обязан называть свой индекс, тесты планов —
  в `store/query_plan_test.go`.
- **Тесты и схема:** все тестовые store строятся `store.InitDB(t.Context(), …)`
  (реальные миграции); `TestInitDBCreatesTheIndexesTheStoreReliesOn` фиксирует и
  наличие нужных индексов, и отсутствие удалённых. `LatestVersion = 14`.
  Добавляя миграцию — поднять `LatestVersion` (тест сверяет число файлов).
- **ANALYZE:** `store/planner.go`, воркер в `server/run.go`; полный, без
  `analysis_limit`; условия — нет статистики / >24 ч / рост ×1,5.
- **Федеративный приём:** `validFederatedChatReport` (форма только при создании
  реплики); правки — `applyFederatedEdit` (source `edited_at` для порядка,
  `updated_at` = момент применения; устаревший replay отбрасывается).
- **Ключи пиров:** `federation/federation.go`: пин в памяти + fallback при сбое
  `.well-known`; `ProtocolVersion` рефрешит через `getPublicKey` (TOFU не обходится).
- **Авторизация:** `store/sessions.go`: `token_hash`, затем `prev_token_hash`
  в grace-окне; `activeSessionBy` на `Find` (без лога not-found).

### Замеры (база 300 тыс. сообщений / 20 тыс. сессий, SQLite 3.54.1)

- `LastMessagesByChats`, 60 чатов: 420 мс → 0,4 мс.
- Дельта сообщений, тонкая, без статистики: 175 мс → 2,8 мс; тредовая 500 → 4,8 мс.
- Полная синхронизация истории (281 страница, 140 тыс. строк): 50 с → 0,9 с.
- Авторизация, неизвестный токен: 4,5 мс → 0,08 мс.
- `ANALYZE` полный: ~0,38 с на 300 тыс. строк; `analysis_limit` использовать нельзя
  (даёт ложное среднее 1001 вместо 300 000 и возвращает медленный план).

### Проверки (2026-12-12, финальные)

- `make backend:lint` — 0 issues; полный `make lint` — 0 ошибок (44 задокументированных
  `react-hooks/set-state-in-effect` warnings; biome/eslint/sdk/ruff/mypy чисто).
- `make backend:test` (`go test -race`, все пакеты) — ok; `make sdk:test`,
  `make hermes:test` — ok.
- `make frontend:e2e` — 25/25 passed.
- `frontend:test` (vitest) локально не гонялся: Node 26.14 без `localStorage` в jsdom,
  CI на Node 24; к бэкенду отношения не имеет.

### Решения handoff: закрыты 2026-12-14

Все пункты ниже реализованы (или сняты), детали — в `docs/REVIEW-FIX-PLAN.md`.

1. **Политика пиров** — не конфиг, а админка: `FederationPolicy`
   (`open`/`allowlist`/`blocklist`) в БД, проверка в `Manager.getPublicKey`.
2. **Ключи пиров в БД** — таблица `peer_keys`, пин переживает рестарт,
   ротация и «забыть» через админ-API с аудитом.
3. **Реакции из catch-up** штампуются моментом применения, а не временем
   источника (без отдельной колонки: меняется только `created_at`/`removed_at`
   записи, время источника по-прежнему уходит в live-relay).
4. **Ретенция `deleted_messages`** — 30 дней в `cleanupExpiredState`.
5. **SMTP** — `net/smtp` заменён на `github.com/wneessen/go-mail`.
6. **Версия Go** — оставлено как есть (образ 1.27.4, `go.mod` 1.26.12).

### Окружение и грабли (важно для следующей сессии)

- Go: локальный 1.26.11 < go.mod 1.26.12 → все go-команды с `GOTOOLCHAIN=auto`.
- Хуки: `make setup` (задаёт `core.hooksPath=.agents/wiki/bin/hooks`). В этом клоне
  уже выполнен. Pre-commit гоняет wiki-гейты и бампает `backend/VERSION`.
  `backend/VERSION` руками не править.
- `make lint` может упасть на frontend/sdk из-за устаревших `node_modules` (biome
  2.4.5 vs 2.6.10) → `npm install --no-audit --no-fund` в `frontend/` и
  `sdk/typescript/`. Уже сделано в этой копии.
- Вики переехала в `.agents/wiki/`; `docs/superpowers/` и `docs/reviews/` —
  локальные артефакты агентских скиллов, лежат в `.gitignore` (файлы на диске,
  в индексе нет). `git add -A` теперь безопасен.
- Фронтовые vitest на текущем окружении зелёные (1319 тестов, 160 файлов).
- Стенд замеров был в `/tmp/fastchat-review/probe` (может быть вычищен): отдельный
  Go-модуль с `replace fast_chat => backend`; подкоманды `scale`, `last`, `analyze*`.
  Профилирование повторять только по реальным данным/жалобам.

### Как проверять и продолжать

- Проверки: `make backend:lint backend:test`, полный `make lint`, `make frontend:e2e`.
- Следующая свободная миграция — `00020`. Открытых решений за пользователем нет:
  новые пункты получать из `docs/REVIEW-FIX-PLAN.md` или ставить задачей.
- Если появилась новая задача — сначала вики (`.agents/wiki/wiki/index.md`,
  после `python3 .agents/wiki/bin/generate-index.py`), затем `docs/REVIEW-FIX-PLAN.md`.
- Push делать только по явной команде (в этой сессии standing-разрешение получено).

## Предыдущая сессия: статический анализ — depguard + SARIF + fuzz (не закоммичено)

depguard закрепляет слои (store ↛ net/http/service/transport, service ↛ transport,
log/io/ioutil запрещены), SARIF из golangci уходит в code scanning (UTC-ветка,
upload continue-on-error без GHAS), fuzz-таргеты на парсеры недоверенного входа:
IsInsideUploads, IsHexDigest, ContentDisposition, ValidateEncryptedPayload.

## Текущая сессия: Фаза 5 (тестовые пробелы + аудиты) — закоммичена пятой

5A тесты: transport/sync_test.go, crypto.vectors (XChaCha20-Poly1305 KAT), admin e2e (грант при регистрации если email ∈ FASTCHAT_ADMINS) + playwright env, backup-restore e2e, rekey-409 на hook-уровне (SFU нужен живой — e2e недетерминирован), распил InputBar + ChatList. 5B: service/bots.go → 5 файлов, config.go → 10 файлов, hermes adapter.py → 7 модулей, SDK conformance (матрица + node:test), ADR: Mantine-freeze, workbox-freeze, presence/GORM — не трогать (обоснование в mod-store). E2e 19/19, ruff чист (починены моки после сплита + восстановлены noqa).

## Текущая сессия: Фаза 4 (backend-Important батч) — закоммичена четвёртой

BB1 TrimSessions одной транзакцией (bulk-паттерн revokeAllSessionsTx, keepID через ORDER BY EXCEPT). BB2 SSE drop counter + resync-маркер в том же канале + фронт-слушатель → scheduleSync. BB3 единый IsInsideUploads в filestage + guard в federated serve (404). BB4 bearerTokenValue + IsHexDigest (делегирующий alias). BB5 CORS Max-Age/Expose-Headers + cors снаружи rateLimit. BB6 Permissions-Policy (self-формы). BB7 untrack backend/.env + CI-gate. BB8 push ctx с WithoutCancel-спауном. BB9 hashToken-док + fallback-warn. BB10 eviction metric. BB11 GET /api/admin/federation/dead-letters. BB12 доки trust-boundary (I3/I4/L2) + busy_timeout pragma + webhook-замыкание + caption-тест. Вики: mod-sse-hub (resync), mod-admin (DLQ).

## Текущая сессия: Фаза 3 (распилы god-objects) — готова, коммитится третьей

3A бэкенд (чистые перемещения, ноль поведения): service/chat+messages (+threads/read/reactions),
store/chats+messages (+members/delete/pins/query), transport/bots → 5 файлов,
main.go 1189 → 48 строк + internal/server/* (тесты переехали вместе с кодом),
backend-монстры все ≤800 (макс. 797, множества тестов сверены с HEAD).

3B фронтенд-механика (barrel, ноль churn'а импортёров): keys.ts 1998 → 5 модулей
(76/76 имён, циклов нет), api.ts 934 → 8 модулей (85 экспортов, хеш тел совпал),
ChatPage 1352 → 299 + 5 компонентов + useChatPageState (26/26 тестов).

3C поведение+UI (с pin-тестами): useCallMediaControls (стабильные колбэки,
group-only), единый Outbox-класс (старые тесты нетронуты + pin-кейсы),
useAuth 665 → auth/session+refresh + сборка 83, UI-батч 11 шт (toast id,
filmstrip, snooze, contain, keepMounted-коммент, EndedCallNotice, MessageList
без setState-в-рендере, ChatPage search в роутер, preload 30s, InlineKeyboard
i18n, единый toUiPhase). Гейты: make test 🟢 (1249 vitest), e2e 🟢 15/15,
lint 🟢 кроме отсутствующего uvx (Python-файлов в диффе 0).

Удалён мёртвый код: frontend/src/components/chat/GroupCallOverlay*.tsx
(ничего не импортировало) и idx_diff.txt (артефакт).

## Текущая сессия: Фаза 2 (библиотеки и общие ядра) — закоммичена (e8baca9)

Ветка `review-followup-phase1`, worktree `.worktrees/review-phase1`.

- P2.1 chi RequestID — DROPPED с доказательствами: chi принимает любой
  inbound ID без валидации, не ставит response-header, хранит свой ключ
  контекста, генерирует ID с hostname. Свой middleware оставлен.
- P2.2 goose v3.30.2: `backend/store/migrations` (8 версий, Tx-based —
  NoTx давал deadlock при MaxOpenConns(1)), `InitDB` → только `goose.Up`.
  По пути пойман реальный дефект порядка (baseline перед rename ломал
  `ADD COLUMN username NOT NULL` на nick-эре) — исправлен свопом 00001↔00002.
  Побочка `go mod tidy`: modernc sqlite 1.23→1.62 (+otel/moby/x-exp) — тесты
  зелёные. Вики `mod-store.md` обновлена.
- P2.3 единый `mediaBusy` (`backend/service/call_busy.go`): CurrentCall
  non-ended + userInGroupCallExcept; StartCall caller/callee и
  HandleFederatedInvite мигрированы, коды сохранены; Accept-сайты сознательно
  на group-only (self-match). Вики `mod-call-registry.md` обновлена.
- P2.4 единый маппер `mapFederatedGroupCallError(err, bool)` (19→21 кейс),
  хелпер `doSignedGroupCall` (nil-guard+URL+Request, 4 сайта), passthrough
  локального NotFederated (регрессию поймал существующий тест).
  calls_federated.go и event fan-out не тронуты (другая семантика).
- Гейты на финальном дереве: `make test` 🟢 (backend race + 1214 vitest +
  SDK 14 + python 21 + hermes 19), `make frontend:e2e` 🟢 15/15,
  `make lint` 🟢 backend/frontend/sdk (python-часть — нет uvx в окружении,
  Python-файлов в диффе 0).
- Осталось `[manual]`: коммит/пуш по команде (НЕ `git add -A` — подтянет
  симлинк `frontend/node_modules`; явный список путей).

## Текущая сессия: Фаза 1 (ревью-баги) — закоммичена (25c9c88)

В той же ветке `review-followup-phase1` (ниже — история; см. spec
`docs/superpowers/specs/2026-12-07-review-followup-design.md` и план
`docs/superpowers/plans/2026-12-07-review-followup-phase1.md`).

B1 closeAll (все 11 лимитеров + Closed-probe), B4 ended-репорт в outbox,
B5 квота под fileMu (+dedup-hit), B6 generation-guard flush, B7 откат
switchCamera без мутации ctx, B8 очистка group-call (fallback: transient =
конец звонка), B9 CSP-пин + call.error.csp, B10 батчинг decrypt (~3×),
fail-closed CORS */static TURN, fileKeys-тест (утечки нет), B2 in-memory
by design. Гейты Фазы 1: lint/test/e2e зелёные (те же оговорки про uvx).

## Текущая сессия: единый UI звонков 1-1 и групп

`ActiveCallOverlay` и `GroupCallOverlay` заменены общим `CallOverlay` +
`CallStage`; данные нормализуются в `CallParticipant` (direct — MediaStream,
группа — LiveKit). Раскладка: 1 участник — весь экран; 2 — собеседник весь
экран, своё видео в PiP с обменом по тапу; 3+ — выбранный участник весь экран
и горизонтальная лента карточек (локальная первая, выбранная подсвечена,
тап меняет фокус, автоскролл). Управление — иконками; смена камеры в нижней
панели, всегда доступна при >1 камере. 1-1 тоже сворачивается в `CallBar`;
звук direct-звонка идёт через отдельный `<audio>`, поэтому не пропадает в
audio-only и при minimize. На десктопе центральное видео `contain`, на
телефоне `cover`. Восстановлены aria-live активного говорящего, подсветка,
Escape-подсказка и имя Modal.

Review-фиксы: caller резолвит peer из чата (`peerId` у звонящего пуст),
remote audio больше не зависит от video track, e2e direct/federated переведены
на `local-video`/`remote-video`, добавлен `livekit.connect_src` для CSP
федеративных SFU, сохранение фокуса при minimize, камера не включается
переключателем, track не течёт при ошибке, refresh capability защищён
generation. Тесты: `make lint`, frontend **1191**, backend `go test ./...`.

Второй раунд ревью (read-only субагент) закрыт: `switchLocalCamera` защищён
generation и останавливает replacement при hangup; завершение группового звонка
по `participant_left` больше не срабатывает на запоздавшее событие прошлой
комнаты; фокус переходит на первого remote при 1→2; диалог получает доступное
имя через скрытый title; `loaded`/`config` в `useServerConfig` привязаны к
токену; список участников закрывается при minimize/leave; невалидный
`livekit.connect_src` логируется; комментарий direct-аудио приведён к коду.
Добавлены тесты: camera switch (включая hangup), `groupParticipants`,
`GroupCallAudio`, `CallSurfaces`, доступное имя диалога, смена токена, stale
webhook. Тесты: `make lint`, frontend **1203**, backend `go test ./...`.

Закоммичено и запушено: `a013477`. Задеплоено на оба хоста: прод
`fastchat.ithub24.ru` (Docker, `master (a013477)`, LiveKit включён) и тестовый
`fc-test.ithub24.ru` (systemd `fastchat-test`, версия `a013477`); на тестовом
хосте в `config/fc-test.yaml` добавлен `livekit.connect_src` с origin'ами
`livekit.ithub24.ru` для федеративных групповых звонков.

## Текущая сессия: YAML-оверрайды и hardening деплоя

`.env` больше не используется: локальные значения живут в
`docker-compose.override.yml` (root) и
`deploy/coturn/docker-compose.override.yml`, секреты приложения — в
`config/docker.prod.yaml`. Все три файла с правами `600` и в `.gitignore`;
примеры — `docker-compose.override.example.yml` и
`deploy/coturn/docker-compose.override.example.yml`, старые `.env.example`
удалены.

- Compose: `no-new-privileges`, `cap_drop: ALL`; fastchat `512m`/2 CPU,
  livekit `1g`/3 CPU, coturn `256m`/2 CPU. Память на этом Pi не ограничивается:
  в cgroup v2 нет memory-контроллера. coturn получает
  `cap_add: NET_BIND_SERVICE` — иначе file capability образа не даёт запустить
  `turnserver`.
- Пример override больше не содержит рабочего секрета: LiveKit-ключи
  закомментированы и fail-closed. URL и имя ключа живут в
  `config/docker.prod.yaml`, override задаёт только секрет.
- В `docs/DEPLOY.ru.md` добавлен раздел миграции существующего `.env`,
  `chown 1000:1000 config/docker.prod.yaml` и требование Compose 2.24.4+
  для `ports: !override`. `.dockerignore` и `.gitignore` закрывают все
  варианты override-файлов.
- coturn: квоты по умолчанию `user-quota=8`, `total-quota=40`,
  `max-bps=1000000`, `stale-nonce=600`; переопределяются в override, общий
  `turnserver.conf` не меняется. STUN оставлен включённым.
- Caddy: для fastchat добавлен только `Permissions-Policy` (HSTS, CSP,
  `X-Content-Type-Options` и `Referrer-Policy` уже отдаёт backend), для
  livekit — HSTS/`X-Content-Type-Options`/`Referrer-Policy`/`Permissions-Policy`.
- Живой `.env` и `deploy/coturn/.env` удалены; бэкап —
  `/home/ilya/fastchat-env-backup-20261206` (600).
- Проверки: контейнеры healthy, сайт и LiveKit отвечают 200, ключи LiveKit
  совпадают, квоты coturn в конфиге, TURN allocation проходит; `make lint`,
  frontend-тесты и backend `go test` — зелёные.

## Текущая сессия: подтверждение смены identity собеседника

Симптом: после «Начать заново» на новом устройстве старые сообщения не читаются
(ожидаемо), но новые не читаются у собеседника. Причина не в доставке: конверт
открывался, а TOFU-пин получателя отвергал неподписанную смену identity и
превращал это в общее «не удалось расшифровать».

Сделано: `e2ee/identityTrust.ts` вынес пины и добавил `SenderIdentityChangedError`
и однократный `trustSenderIdentity` (старая identity остаётся доверенной);
`decryptMessage` различает `identity-changed` и `own-identity-changed`;
`IdentityChangeBanner` с отпечатками и сворачиванием стоит над списком и в
основном чате, и в треде; одно подтверждение принимает все накопленные ключи
отправителя. Пин пишется под ключевым локом и не откатывается на уже доверенный
ключ; при смене аккаунта подтверждение отбрасывается. Свой отпечаток с
копированием добавлен в настройки бэкапа. `useMessages`/`ChatList`/`useThreads`
перечитывают сообщения по `e2ee:identity-trusted`. Исторические identity
остаются доверенными и для новых сообщений — задокументированный компромисс до
появления подписанной версии identity в протоколе.

Проверки: `make lint`, `make test` (140 файлов, 1193 теста),
`make frontend:e2e` (15/15) — зелёные. Коммита нет.

## Текущая сессия: вёрстка RecoveryModal

На desktop в окне «Восстановить сообщения» три кнопки не помещались в ряд:
подписи обрезались. Контейнер переведён с ручного `div` на Mantine `Flex` с
`wrap="wrap"`; на мобильном сохраняется `column-reverse` и `fullWidth`.
Проверено скриншотами 1280×900 и 500×844. Тесты: `make lint`, `make test`
(1179), `make frontend:e2e` (15/15). Коммита нет.

## Текущая сессия: федеративные групповые звонки

Цель: разрешить групповой E2EE-звонок в чате, часть участников которого живёт на
других серверах, не отдавая медиа и ключи чужому серверу.

Решения:

- **Owner-hosted.** Комнату LiveKit, JWT и историю конвертов ключа держит сервер,
  который владеет групповым чатом (`Chat.RemoteServer == ""`). Сервер участника
  SFU не запускает и токен не минтит: он проверяет busy и проксирует join/read к
  владельцу, а своим клиентам раздаёт события и версии ключа.
- **DB-реплика.** На сервере участника звонок — строка `group_calls` с
  `OwnerServer` и сохранённым снимком `ParticipantIDs`. Она переживает рестарт,
  приходит из catch-up (`FederatedChatDTO.activeGroupCall`, только для
  owned-групп) и лениво дочитывается у владельца при первом открытии чата.
  Чтение, webhook, reconcile, `CloseRoom`, `RemoveParticipant` и admin-delete для
  реплики не трогают локальный SFU; отсутствие звонка в catch-up и
  четырёхчасовой предел дают `replica_stale`.
- **Protocol v3.** `CurrentProtocolVersion = 3`; v2-пир получает
  `ErrNoCommonProtocol`, клиент — `group-call-not-federated`. Новые маршруты:
  `POST /api/federated/groups/{chatId}/call/join`,
  `GET .../call?userId=`, `POST .../call/events`,
  `POST /api/federated/group-calls/{callId}/key-event`,
  `GET|PUT /api/federated/group-calls/{callId}/key`.
- **Ключи через прокси.** Реплика не хранит ключи: `PutGroupCallKey` идёт
  `PUT .../key` владельцу, `LatestGroupCallKey` — `GET .../key`; принятую версию
  владелец рассылает репликам `key-event`, те — локальным участникам как
  `group_call_key`.
- **Busy по снимку.** `userInGroupCall` для owned-звонка спрашивает SFU, для
  реплики читает `ParticipantIDs` и проверяет членство; `JoinGroupCall`
  исключает текущий чат. Прямой и групповой звонок по-прежнему
  взаимоисключающие, с точностью до события или 30-секундного catch-up.
- **События.** `started` (с карточкой и `startedByName`) и `ended` идут
  durable-outbox на каждый сервер с участником; `updated` — эфемерно (таймаут
  5 с, семафор 8), потеря исправляется webhook/catch-up. `started` старше двух
  минут рассылается как `group_call_updated`, а не как новое уведомление.
- **Ошибки и UI.** `group-call-not-local` заменён на `group-call-has-bot` и
  `group-call-not-federated`; добавлены `not-participant`,
  `group-call-key-not-found`, `invalid-group-call-event`. Клиент считает
  доступность по `hostedRemotely` или `livekitEnabled`, бот блокирует кнопку;
  удалённому стартеру имя берётся из события, аватар не проксируется (инициалы).

Изменённые области:

- backend: `backend/federation/federation.go`, `backend/model/group_calls.go`,
  `backend/store/group_calls.go`, `backend/service/group_calls.go`,
  `backend/service/group_calls_webhook.go`, `backend/service/federation.go`,
  `backend/service/federation_catchup.go`, `backend/service/sync.go`,
  `backend/service/chat.go`, `backend/service/admin.go`,
  `backend/transport/errors.go`, новые `backend/service/group_calls_federated.go`
  и `backend/transport/federated_group_calls.go`; тесты — `*_test.go` рядом.
- frontend: `src/types/api.ts`, `src/calls/groupCallAvailability.ts`,
  `src/calls/callUi.ts`, `src/calls/groupCallSession.ts`,
  `src/hooks/useSseEvents.ts`, `src/pages/ChatPage.tsx`,
  `src/components/call/CallSurfaces.tsx`, `src/locales/{ru,en}.json`,
  `e2e/group-calls.e2e.ts`.
- docs: `.agents/wiki/wiki/pages/mod-group-calls.md`,
  `api-federation-protocol.md`, `flow-call-setup.md`, `mod-call-registry.md`,
  `overview.md`; `README.md` и `README.ru.md` (заметка о деплое).

Проверки: `make lint` — 0 ошибок (40 задокументированных warnings
`react-hooks/set-state-in-effect`); `make test` — backend `go test -race ./...`
все пакеты ok, frontend 1175 тестов, TS SDK 14, Python SDK 21, Hermes 7;
`make frontend:e2e` — 15 passed; `cd frontend && npx tsc --noEmit` — 0.
Opt-in group e2e с LiveKit не запускался — см. `[manual]` ниже.

Осталось `[manual]`: поднять два федеративных сервера и включить LiveKit только
у владельца; начать звонок из группы A пользователем сервера B, проверить видео,
звук и E2EE badge у обоих; закрыть вкладку A — badge у B обновляется, комната
завершается; перезапустить B во время звонка — плашка восстанавливается за
catch-up (≤ 30 с); busy: участник федеративной группы получает отказ на прямой
звонок; сервер без LiveKit входит в чужой звонок, а старт локальной группы без
LiveKit даёт `livekitDown`; opt-in group e2e с LiveKit
(`e2e/group-calls.compose.yml`). Коммит и пуш — по команде пользователя.

## Текущая сессия: inline-кнопки и exec approvals Hermes

Сделано в отдельном worktree `hermes-fastchat-approval-buttons`:

- `InlineKeyboard`: URL-действия рендерятся той же кнопкой, что и callback;
  технический toast «Callback sent» убран; на время callback вся клавиатура
  disabled, `aria-busy` на контейнере. Ответ бота по-прежнему приходит через
  `bot_callback_answer` и показывается уведомлением.
- Hermes Fast Chat adapter: `_send_exec_approval_prompt` отправляет
  `once/session/always/deny` inline-кнопками; `_poll_loop` обрабатывает
  `callback_query`; callback проверяет чат/сообщение и пользователя, вызывает
  `resolve_gateway_approval_card`, отвечает на callback и редактирует карточку,
  убирая клавиатуру. Срок задаёт `approvals.timeout` Hermes; локальный pending
  ограничен 64 записями.
- Тесты: `InlineKeyboard` (callback без toast, URL-кнопка, disabled-состояние);
  Hermes adapter (отправка клавиатуры, resolve, чужой чат, неизвестный callback).
- Документация плагина и версия 0.3.0; вики `mod-frontend`/`mod-bots`.

Проверки: `make lint`, `make test` (1165), `make frontend:e2e` (15/15),
`make hermes:test` (19), `make deslop` — зелёные. Коммита нет.

## Текущая сессия: унификация звонков (1-1 и групповые)

Сделано:

- UI-примитивы: `calls/callUi.ts` (`CallUiState`, `CallSession`, `callErrorKey`),
  `components/call/` (`CallControls`, `VideoSurface`, `useAttachedTrack`,
  `CallBar`, `CallStatusBadge`). `ActiveCallOverlay`, `GroupCallOverlay` и
  `GroupCallBanner` переведены на них; группа выходит по «Выйти», 1-1 показывает
  `DTLS-SRTP` вместо ложного E2EE.
- Взаимоисключение: сервер (`StartCall`, `AcceptCall`, `JoinGroupCall`) и клиент
  (`callBusy`/`groupBusy`, guard в `useGroupCall.join`) не дают держать прямой и
  групповой звонок одновременно. Входящий 1-1 во время группы отклоняется с
  `busy`.
- Глобальная плашка группового звонка вне его чата; бот-группы больше не
  предлагают звонок; snooze входящего получил «Отклонить».
- Переключение звонков осознанное: Join при уже идущем звонке открывает
  подтверждение «Выйти и присоединиться» (и для активного 1-1 тоже).
- `EndedCallNotice` привязан к чату звонка и не показывает пустое имя;
  активный говорящий объявляется скринридеру; Escape сворачивает групповой
  overlay, у minimize есть tooltip, фокус остаётся в Modal.
- Композиция call-слоя вынесена из `ChatPage` в `components/call/CallSurfaces.tsx`
  (`DirectCallPanel` + `CallOverlays`), константы панелей — в
  `callPanelStyles.ts`.
- После независимого ревью: единый `requestJoinGroupCall` для шапки, плашки и
  карточки; подтверждение работает в обе стороны (группа ↔ прямой); федеративные
  звонки участвуют во взаимоисключении; лимитер сигналинга получил per-IP
  бюджет поверх per-token; `call_ended`/`CallInfo` несут `chatId`; push
  локализуется по выбранному языку и называет групповой чат; active speaker
  объявляется с именем; `livekitEnabled` fail-closed; один дедлайн на весь
  busy-check; Escape и вложенный список участников не конфликтуют.
- Контракты: единый push (`callId`, `callKind`, `fromId`), локализация тела и
  fallback заголовка в service worker, display name в `nickOf` (неизвестный
  пользователь больше не даёт сырой ID в push), `livekitEnabled` в `/api/config`,
  общий cap 16, отдельный `CallSignal` лимитер (по токену) для 1-1 сигналинга,
  таймаут admin-вызовов SFU, код `group-call-not-group` в ответе.
- Вики: `mod-call-registry`, `mod-group-calls`, `flow-call-setup`.

Проверки: `make lint` и `make test` зелёные, `make frontend:e2e` — 15/15.
Opt-in group e2e не запускался: нужен `e2e/group-calls.compose.yml` с LiveKit.
Осталось: ручная проверка на реальных устройствах/деплое; opt-in group e2e;
коммит/пуш.

## Текущая сессия: архитектурный линт deslop-please

`deslop-please 0.2.0` прогнан по workspace'ам (`backend`, `frontend`, SDK и
интеграции). Реальные архитектурные находки исправлены:

- разорваны три frontend-цикла: `types` больше не зависит от `calls`/`hooks`/
  `e2ee` (`CallView`/`CallPhase` → `types/call.ts`, `UseGroupCallResult`/
  `MediaWarning` → `types/groupCall.ts`, `FileKey` → `types/api.ts`);
- `CallContext` перенесён в `calls/callTypes.ts`;
- `useAuth.tsx` и `useSse.ts` переехали в `hooks/`, фоновая сессия и геокэш — в
  `db/`, файловый кэш — в `e2ee/`, `clearAllData` — в корень `src/`, загрузки —
  в `files/`;
- backend: `Store.Codes()` заменён методами `Store`, `Service.CallManager()` —
  узкими `FederatedCallOwner`/`CallParticipants`;
- попутно закрыта гонка prompt'а нового ключа при ротации токена (событие несёт
  scope аккаунта, а не только токен) и добавлен `FASTCHAT_TOKEN_EXPIRY` для e2e.

Осталось осознанно в `.deslop-please.allow`: `wide-directory` для крупных Go-
пакетов и frontend-директорий и `field-leak` для DI-конструкторов/сеттеров
(`Client::outbox`, `Service::events/fed/livekit/push`). Это layout/DI-долг, а не
функциональные ошибки; новые находки вне allow-файла по-прежнему валят
`make deslop`.

Проверки: `make lint`, `make test` (vitest 1122), default e2e 15/15, opt-in
group e2e 3/3, `make deslop` — зелёные.

Прошёл `unslop-ui` по всему фронтенду: убраны декоративные иконки в плашке и
карточке звонка, локальная точка в плитке, edge-stripe у цитаты, дубль
длительности в карточке; ботовые статусы без `·`; три русских em dash заменены;
в логине появились видимые labels вместо placeholder-only. `chat.botStatus`,
`sessions.hint`, `profile.displayNamePlaceholder`, `login.subtitle` удалены.

Пост-ревью незакоммиченных изменений исправлены все валидные замечания:
pending prompt нового ключа и замены identity теперь несёт scope, очищается при
закрытии диалога, logout и появлении ключа/identity; добавлены регрессионные
тесты replay, фильтра ротации токена и очистки. `FASTCHAT_TOKEN_EXPIRY`
trim'ится, ошибка называет переменную, покрыты `0s`/`-1h`; исправлен doc-
комментарий `applyEnvOverrides`; удалены мёртвые реэкспорты `CallPhase` и
`UseGroupCallResult`; обновлён raw-снимок `useAuth` после переноса в `hooks/`.
Коммита пока нет.

## Текущая сессия: прод переведён на Docker Compose + LiveKit

Хост с прод-инстансом переведён с systemd на Docker Compose по
`docs/DEPLOY.ru.md`; тестовый `fc-test` остался на systemd.

Сделано:

- `fastchat.service` остановлен и отключён; unit остался как symlink на
  `config/fastchat.service` для отката, wants-симлинка нет, на boot не стартует.
- `docker compose up -d fastchat` — образ `ghcr.io/i-panov/fast_chat:latest`
  (commit `93ae0de`), контейнер `healthy`. Из-за CrowdSec на `127.0.0.1:8080`
  добавлен локальный `docker-compose.override.yml`: публикация
  `127.0.0.1:8085:8080`, поэтому Caddy для `fastchat.ithub24.ru` не менялся.
- Данные скопированы из `backend/data` в `./data` (`base.db`, `uploads`,
  `federation`, `vapid`, `backups`; `fc-test` исключён), старые данные не
  удалялись. VAPID/federation-ключи подхватились, `readyz` — 200.
- `config/docker.prod.yaml` (локальный, 600): `public_domain`, CORS, TURN,
  SMTP, `/data`-пути, `livekit.enabled: true`; SMTP/TURN секреты переехали сюда.
  `docker-compose.override.yml` (локальный, 600): порт, `FASTCHAT_LIVEKIT_*`
  и `LIVEKIT_KEYS`.
- LiveKit запущен профилем `livekit` (v1.13.11): signaling `7880` только
  loopback, `7881/TCP` и `7882–7885/UDP` опубликованы; внешний IP
  `188.243.220.79` определён через STUN. Webhook
  `http://fastchat:8080/api/livekit/webhook` доступен из сети compose.
- Caddy: добавлен сайт `livekit.ithub24.ru` → `127.0.0.1:7880`, TLS выпущен.
  `https://fastchat.ithub24.ru` и `https://livekit.ithub24.ru` отвечают 200,
  `.well-known/fast-chat` и `fc-test` — ok.
- `data/` и `docker-compose.override.yml` добавлены в `.gitignore`.

Осталось `[manual]`: проброс на роутере `3480/TCP+UDP`,
`49300–49340/UDP`, `7881/TCP`, `7882–7885/UDP`; проверить 1-1 звонок через
coturn и групповой звонок через LiveKit с мобильного интернета; при желании —
сертификат и `turns:` на `5350`.

## Текущая сессия: сессии переживают рестарт (7 дней + refresh)

Причина массового разлогина после рестарта — не потеря сессий, а TTL 24h:
строки `sessions` лежат в SQLite и переживают reboot, но продлевались только
SSE-событием `token_expiring` за 5 минут до истечения. Закрытая или замороженная
вкладка не продлевала токен, через сутки сессия истекала, и клиент по 401
удалял аккаунт из localStorage.

Сделано:

- `auth.token_expiry: 168h` (7 дней) в локальных `config/docker.prod.yaml` и
  `config/prod.yaml`; `token_expiry_warning` остался `5m`.
- Новый хук `frontend/src/hooks/useSessionRefresh.ts`: при монтировании,
  `visibilitychange` и `focus` обновляет токен, если до истечения меньше трёх
  дней. Использует существующие `withRefreshLock`/`registerTokenReplacement`,
  ошибки refresh не удаляют токен.
- Подключён в `AuthProvider` (`useAuth`), поэтому работает на всех маршрутах;
  тесты хука — 8, frontend — **1115**.
- Образ пересобран, контейнер пересоздан; в контейнере
  `token_expiry: 168h`. Активные сессии с оставшимся TTL меньше трёх дней
  продлятся при следующем открытии; уже истёкшие требуют одного входа.

Осталось `[manual]`: после входа проверить `expiresAt` в localStorage (+7 дней)
и пережить один рестарт контейнера без разлогина.

## Worktree group-calls: E2EE групповые звонки на LiveKit

Ветка/worktree `group-calls`. Базовая фича закоммичена (`90b2ef0`), review-фиксы
после неё — **не закоммичены**.

Сделано: backend (config/deploy, модели `group_calls`/`group_call_keys`,
карточка-сообщение, store, join/JWT, key envelopes, webhook, reconcile, SSE/push,
ChatView/Sync active call, CloseRoom на finish/delete/admin, фильтрация
участников по членству, 503 при недоступном SFU, rate limit join/key), frontend
(типы/API, карточка, chat-list badge, SSE, `useGroupCall`, key manager,
GroupCallManager, полноэкранный overlay и плашка), deploy (`deploy/livekit`,
compose profile), спека/план, вики `mod-group-calls`.

Review-фиксы: identity-подпись конвертов и пиннинг по `senderId` (плюс проверка
членства), аудио remote-участников вне video-плиток, фильтрация SSE по `call.id`,
cleanup при смене аккаунта, generation-токен join и 409-adoption ключа, rekey по
составу чата, restore из minimize, E2EE badge по фактическому состоянию,
blocking screen для unsupported-браузера, subscription cap 9/4/1 с реальными
подписками и слоями simulcast, audio-only, active speaker, participant list,
permission fallback, second-device notice, reconnect после сетевого обрыва
и один повтор signaling-connect при транспортной ошибке SFU.
`videoParticipantIds` обновляется на каждое изменение топологии.

Тесты: `make test` (backend race + vitest 1107 + SDK), `make lint`,
default e2e 15/15 и opt-in group e2e 3/3 — зелёные. Group e2e проверяет
`videoWidth > 0` и `data-encrypted="true"` для local/remote видео
(`docs/superpowers/notes/2026-12-02-group-calls-e2e.md`).

Деплой: LiveKit переведён на UDP-mux `7882-7885` вместо диапазона
`50000-60000` (один порт на ядро, Docker больше не поднимает 10 000
`docker-proxy`); добавлена пошаговая инструкция `docs/DEPLOY.ru.md` для
Docker + Caddy + coturn + LiveKit, с портами, проверкой и диагностикой.
`deploy/livekit/README.md` и README обновлены.

Осталось: ручная проверка desktop/mobile/Safari/16 участников/NAT-TURN и
reload/network drop; проверка деплоя по `docs/DEPLOY.ru.md` на реальном
хосте; коммит/пуш (нужно явное разрешение).

## Текущая сессия: критический фикс live-сообщений

Симптом: в открытом чате на другом устройстве не появляется новое сообщение,
пока чат не закрыть/открыть (тогда срабатывает sync).

Причина: локальный `new_message` слал `{message: msg}`, а клиент читал
`data as Message`. `messagesRepo.upsert` получал объект без `id`/`chatId`,
IndexedDB `put` падал на keyPath, а `eventChain` глотал reject. Федерация и боты
слали плоский `msg`, поэтому баг проявлялся только на локальной доставке.

Сделано (локально, не закоммичено):

- Backend `notifyMessageSent`: `new_message` теперь несёт само сообщение;
  `thread_message_new` сохраняет обёртку `{threadId, message}`.
- Frontend `messageFromEvent`: принимает `{message}` и плоский вариант для
  `new_message`/`message_updated`, а payload без `id`/`chatId` отбрасывает с
  предупреждением вместо записи битой строки.
- Тесты: unit на обёрнутый/плоский/битый payload, backend-тест формы события,
  e2e `multi-device.e2e.ts` — два аккаунта, открытый чат, сообщение через API
  появляется без перезагрузки (15/15).
- Живая проверка на dev: сообщение из второго аккаунта появилось в открытом
  чате сразу, без reload.
- Проверки: backend `go test -race` — ok; frontend **1075 тестов**; lint —
  0 errors; e2e — **15/15**.
- Вики: `mod-sse-hub`, raw `sse-new-message-payload-2026-12-02.md`.

Осталось: коммит/пуш (нужно явное разрешение).

## Текущая сессия: шапка чата, display name и «был(а) недавно»

Цель: убрать длинное предупреждение о боте из шапки, показывать display name
вместо `@username` и добавить статус собеседника.

Сделано (локально, не закоммичено):

- `ChatHeader` вынесен в `frontend/src/components/chat/ChatHeader.tsx`: заголовок
  — display name (fallback: username, затем nick/member id), без `@`; у ботов —
  бейдж `BOT` и замок (закрытый для E2EE, открытый для серверного режима).
  Полный текст предупреждения и `@username` — в popover по клику на имя; warning
  остаётся в `aria-label` как safety-информация. Вторая строка — «онлайн»/грубая
  давность или «N участников»; у бота — бейдж `BOT` и замок. Typing заменяет
  статус: в личном чате — «печатает...», в группе — «Имя печатает...».
  Last-seen подпись обновляется раз в минуту, пока видна.
- `chatTitle()` переведён на display name: шапка, список чатов, пересылка,
  локальный поиск и подтверждение удаления показывают имя. Ссылки не изменились:
  `privateChatRef()` по-прежнему строит URL из username.
- Last seen: `MemberView.LastSeenAt` (только private-чаты) из
  `MAX(sessions.last_seen_at)`; боты и self-чаты поле не получают. Блок обнуляет
  `Online`/`LastSeenAt` и в `ChatViewFor`, и в sync; blocked-set загружается один
  раз. Offline-событие `user_status_changed` несёт durable `lastSeenAt` только
  получателям личного чата (group-only — без поля), а `GetChatsE` грузит trail
  одним батчем, без N+1. Клиент пишет `lastSeenAt` только в private-чаты и рисует
  корзины «недавно/сегодня/вчера/на днях/давно». Миграция не нужна.
- Независимое ревью (backend + frontend): 3 Important и ~9 Minor; все валидные
  исправлены — sync-маскировка блока, боты без last seen, батч в `GetChatsE`,
  отсутствие записи в группы, границы «после полуночи», тикер статуса, лишний
  `notify()`, fallback-имя, trim в поиске, phrasing content в кнопке, доки.
- Проверки: backend `go test -race` — ok; frontend **1072 теста**; lint —
  0 errors (полный `make lint` упирается в отсутствующий `uvx` для Python —
  окружение); e2e — **14/14**.
- Живая проверка на dev: `root_bot` — `Root Bot`, бейдж `BOT`, открытый замок,
  popover с `@root_bot` и предупреждением; `bobshot` — имя без `@`,
  «был(а) сегодня» по-русски.
- Вики: `mod-frontend`, `mod-chat-domain`, `mod-sse-hub`; raw-снимок
  `chat-header-2026-12-02.md`.

Осталось: коммит/пуш (нужно явное разрешение).

## Текущая сессия: статический анализ всех модулей

Цель: статический анализ не только backend/frontend, но и SDK, плагинов и
Python-модулей.

Сделано (локально, не закоммичено):

- **CodeQL**: в матрицу добавлен `python` (sdk/python, integrations/hermes-fastchat,
  .agents/wiki/bin); для Go/JS/Python вендорены `AlertSuppression.ql`, чтобы inline
  `codeql[...]` работал на GitHub; action обновлён до `v4`. Локальные скрипты:
  JS теперь сканирует все JS/TS-модули, добавлен `scripts/codeql-python.sh`,
  `make codeql` покрывает три языка.
- **Go**: `govulncheck` нашёл GO-2026-6859 в stdlib Go 1.26.10 → toolchain,
  `go.mod`, CI, CodeQL и Dockerfile подняты до **1.26.11**; `make backend:vuln`
  добавлен в CI. Сейчас — `No vulnerabilities found`.
- **Python**: `ruff.toml` (F/B/BLE/S/SIM/RUF), `make python:lint`; `mypy` для
  sdk/python; исправлены находки (включая проверку `base_url` на http(s),
  `contextlib.suppress`, `# noqa` с обоснованием). Hermes-плагин исключён из
  mypy (внешние `gateway.*`), но проходит ruff.
- **TypeScript SDK**: `biome.json` + `biome lint`, `npm audit --omit=dev` в CI.
- **Инфраструктура**: job `static` — actionlint (с shellcheck), shellcheck по
  `scripts/*.sh`, hadolint по `Dockerfile`; Dockerfile переведён на `WORKDIR`.
- **Dependabot**: добавлены `uv` (sdk/python), `docker`, `github-actions`;
  политика — monthly, minor/patch группой, major вручную (security-обновления
  отдельно и сразу). Текущие мажорные PR (#24/#25/#27/#28/#29/#30/#31/#34)
  закрыты, чтобы не копился шум.
- Проверки: `make lint` — 0; backend `go test` без `-race` — все пакеты ok;
  frontend 1004 теста; Python 18; SDK TS 14; `go build`; Docker build и
  `-version`; actionlint, shellcheck, hadolint; wiki lint — зелёные.
- Локальные ограничения: `go test -race` падает на этой arm64-машине
  (`ThreadSanitizer: unsupported VMA range`), а e2e не стартует, потому что
  порты 8081/8082/8083 заняты чужими сервисами (llama.cpp, synapse-admin,
  element-web). В CI оба набора идут на ubuntu x86_64.
- Вики: `mod-build-deploy`, `mod-sdk`; новые raw-снапшоты `*-2026-12-01`.

Осталось: коммит/пуш (нужно явное разрешение), затем прогнать CodeQL/CI на
GitHub и проверить, что Python-алертов нет.

## Текущая сессия: сравнение с мессенджерами

Цель: публичное позиционирование Fast Chat относительно Telegram, Slack,
Matrix/Element и Discord без рекламных «процентов паритета».

Сделано (не закоммичено):

- `docs/COMPARISON.md` и `docs/COMPARISON.ru.md`: дисклеймер с датой, легенда,
  таблицы «кратко», «хостинг и доверие», «сообщения и совместная работа»,
  «клиент и экосистема», раздел «масштаб и хранение» (Go, SQLite, WAL,
  federation, возможный Postgres без обещаний), UI-детали (обсуждения,
  GFM/Markdown, код-блоки, пересылка), design references, отличия, пробелы,
  планы, FAQ и источники.
- README.md / README.ru.md: короткая таблица на 8 строк + ссылка на полную
  версию; в «Why Fast Chat?» добавлен пункт про обсуждения, Markdown и
  код-блоки; в roadmap — групповые звонки/SFU, нативные приложения, каналы и
  нагрузочное тестирование; раздел «Who it is for» / «Для кого» — личное,
  небольшой командой и корпоративное self-hosted использование с оговоркой про
  SSO/SCIM/комплаенс.
- CONTRIBUTING.md: правило обновлять сравнение при user-visible изменениях.
- Честные ограничения: групповые звонки/SFU, нативные приложения и каналы —
  `Planned`, не shipped; SQLite single-writer и отсутствие нагрузочных тестов
  вынесены отдельно; федерация не шардирует одну «горячую» группу.

Проверки: таблицы — одинаковая ширина колонок, локальные ссылки существуют,
`git diff --check` чист. Осталось: коммит/пуш (нужно явное разрешение).

## Текущая сессия: роль администратора без перелогина

Цель: выданная в админке роль должна доходить до уже залогиненного браузера,
без logout/login.

Сделано (не закоммичено):

- `GET /api/users/me` (bearer, только свой профиль) возвращает `isAdmin`,
  `isBot`, `online`; `PATCH /api/users/me` теперь отдаёт те же поля, чтобы
  контракт GET/PATCH совпадал. Для GET — `Cache-Control: no-store`; запись
  берётся из `authUser.User`, загруженного middleware, без второго чтения.
- Клиентский `useProfileRefresh` на старте обновляет только `isAdmin`/`isBot`
  закэшированного аккаунта (не nick/avatar, чтобы не откатить чужой rename);
  ключ — локальный id аккаунта. Роль также приходит живьём по SSE
  `user_role_updated` (только целевому аккаунту). Пока идёт первый запрос,
  `/admin` для некэшированного админа показывает loader, а не ложный «нужна
  роль администратора»; кэшированный админ рендерится сразу. Ошибка сети или
  таймаут (8 с) оставляет кэш как есть.
- Тесты: backend GET/PATCH/401; frontend grant, revoke, failure path, токен;
  моки `api.ts` обновлены, `PhotoAttachment` изолирован от profile-refresh.
- Вики: `mod-frontend` и `api-rest-conventions`.

Проверки: backend `go test ./...` — ok; frontend 1043 теста — ok; `tsc` — 0;
`make lint` — 0; `make backend:vuln` — no vulnerabilities. Осталось: коммит/пуш.

## Текущая сессия: E2EE для Hermes-бота

Цель: убрать server-mode plaintext из Hermes-плагина.

Сделано (не закоммичено):

- `BotClient.enable_e2ee` принимает заранее сгенерированные ключи; адаптер
  генерирует их сам, сохраняет приватные половины в `fastchat/keys/` внутри
  Hermes home (`~/.hermes` по умолчанию, 0600/0700) **до** запроса к серверу,
  затем вызывает `enable_e2ee`. Запись идёт через fsync + hard link, поэтому
  второй процесс не перезаписывает уже активированную identity.
- `FASTCHAT_BOT_E2EE` (env/extra, default `true`): server-mode бот мигрирует в
  E2EE на первом коннекте; `false` оставляет plaintext, в том числе при YAML
  boolean `false`. E2EE обратно не откатывается.
- Если бот уже E2EE, а ключа нет — фатал `e2ee_key_missing` без генерации новой
  identity; конфликт ключей (409) — фатал `e2ee_key_conflict`. Это теряет
  историю конкретного чата, но не память Hermes: можно создать нового бота и
  продолжить в новом чате.
- Входящие зашифрованные сообщения больше не дропаются по флагу `encrypted`:
  SDK их уже расшифровал; файлы расшифровываются через `file_keys` (hash или
  id) перед передачей Hermes. Исходящие файлы/изображения идут через
  `client.send`, который сам шифрует в E2EE-режиме.
- `fastchat_send_location` теперь переиспользует E2EE-ключи и recipient id;
  раньше он строил plaintext-клиент и падал на E2EE-боте.
- README плагина, `plugin.yaml` и `pyproject.toml` (0.2.0) обновлены; SDK
  README описывает persist-before-PUT.

Проверки: SDK Python 21 тест, Hermes adapter 7 тестов (`make hermes:test`),
ruff/mypy; key-store и encrypted-dispatch теперь автоматические. Задеплоено:
`hermes-gateway` перезапущен, `hermes_bot` в `e2ee`, ключи созданы. Осталось:
коммит/пуш.

## Текущая сессия: TURN для звонков Fast Chat

Цель: подключить отдельный Fast Chat coturn, не трогая Matrix coturn.

Сделано (локально, не закоммичено):

- `deploy/coturn` запущен отдельным compose на порту **3480** (host network),
  relay `49300-49340`; TLS-порт `5350` закреплён в конфиге, но выключен до
  появления сертификата. Секрет, публичный `external-ip` и `relay-ip` берутся
  из `deploy/coturn/docker-compose.override.yml`; `entrypoint.sh` дописывает
  секрет в приватную копию конфига,
  поэтому его нет в `/proc/<pid>/cmdline` (`ps` проверен). Приватная часть
  `external-ip` намеренно не используется: coturn вносит её в whitelist и это
  обходит `denied-peer-ip`. Слушатель ограничен loopback + адресом
  `TURN_LISTEN_IP` (по умолчанию `relay-ip`), в конфиге есть `denied-peer-ip`
  для loopback, link-local, Docker-сетей, RFC1918 и зарезервированных
  диапазонов (проверено: запрос к приватному адресу получает `Forbidden IP`,
  включая собственный LAN-адрес relay).
- В `config/prod.yaml` добавлена секция `ice` с
  `<turn-host>:3480` и тем же TURN REST secret; Fast Chat
  перезапущен, startup-warning про отсутствие TURN исчез.
- Локальная проверка: STUN на loopback и на LAN-адресе отвечает, TURN
  allocation + relay с REST-секретом проходят без потерь, `/api/ice` без
  токена отдаёт 401, контейнер `healthy`.
- Matrix coturn (`/etc/turnserver.conf`, 3478/5349) не изменялся.

Осталось `[manual]`: проброс на роутере `3480/tcp+udp` и `49300-49340/udp` на
LAN-адрес сервера; внешняя проверка `turnutils_stunclient -p 3480
<turn-host>` пока таймаутит (возможен hairpin NAT). После проброса
проверить звонок с мобильного интернета.

## Текущая сессия: тестовый инстанс fc-test

Цель: второй инстанс на том же сервере для проверки федерации.

Сделано:

- `config/fc-test.yaml` (локальный, gitignored): `<test-domain>`,
  backend на loopback-порту, отдельные `backend/data/fc-test/{base.db,uploads,
  federation,vapid}`, CORS `https://<test-domain>`, SMTP как у прода,
  `debug_mode: false`, тот же TURN.
- `fastchat-test.service` — тот же бинарник, отдельный конфиг; сервис
  `active`, `/healthz` — ok.
- Caddy: отдельный сайт `<test-domain>` → локальный backend, отдельный
  JSON-лог; Caddy reload успешен, TLS выпущен.
- `https://<test-domain>/.well-known/fast-chat` отвечает
  `serverDomain=<test-domain>`; публичный домен резолвится, hairpin 443
  работает, `allow_private_addresses` не нужен.
- Основной `fastchat` и Matrix не менялись.

Осталось `[manual]`: зарегистрировать тестовый аккаунт (код придёт на
разрешённый email) и проверить федеративный чат/сообщения/вложения/звонки с
основным инстансом.

## Вики проекта (`.agents/wiki`)

Инициализирована 2026-11-30 скиллом `wiki-init` для документации кодовой базы:
категории `Modules | APIs | Decisions | Flows`, `link_style: markdown`
(`[[slug](pages/slug.md)]`). Страниц пока нет; точка входа — `.agents/wiki/SCHEMA.md`,
наполнение — скиллом `wiki-ingest` (сначала README и `docs/`).

- `core.hooksPath` репозитория → `.agents/wiki/bin/hooks`: pre-commit блокирует
  страницу с `contradiction-check: failed`, битой ссылкой или коллизией слагов.
  После свежего клона: `git config core.hooksPath .agents/wiki/bin/hooks`.
- `.agents/wiki/bin/*.py` — только stdlib, запуск через `python3`;
  `.agents/wiki/wiki/index.md` генерируется и в git не попадает
  (`python3 .agents/wiki/bin/generate-index.py`).
- `raw/` — датированные снапшоты источников, маппинг в
  `.agents/wiki/config/raw-sources.json`. После правки кода:
  `python3 .agents/wiki/bin/check-raw-freshness.py` покажет устаревшие снапшоты
  (отчёт, не блокирует коммиты). Меняешь файл — новый снапшот с новой датой,
  старый не редактируется.
- Хук и два скрипта локально адаптированы под вложенный корень (`--relative`,
  `git show :./<path>`, без `uv`); детали — в `.agents/wiki/SCHEMA.md`,
  раздел Pre-commit Gate. При повторном копировании из скилла эти правки
  нужно вернуть.

## Текущая сессия: отображение сообщений на мобильных

Цель: убрать обрезку текста в пузырях на Android Chrome и расширить пузырь.

Причина обрезки: `CodeBlock` рендерил `<pre>` без ограничения ширины; `<pre>` не
переносится и растягивал flex-item в `MessageBody` (`min-width: auto`), а `Paper`
с `overflow: hidden` резал весь текст — включая абзацы выше код-блока.

Сделано:

- `MessageBody`: flex-item и `Group` получили `minWidth: 0`, `maxWidth: 100%`,
  `flex: 1 1 auto`.
- `CodeBlock`: обёртка — `maxWidth: 100%`, `minWidth: 0`; `<pre>` — `maxWidth: 100%`,
  `overflowX: auto` (длинная строка скроллится внутри блока).
- `styles.css`: `overflow-wrap: anywhere` / `word-break: break-word` для пузырей;
  ширина 85% на мобильных (`max-width: 600px`) и 75% на десктопе (лимит 720 px),
  отступы строки 8 px на мобильных.
- `.bubble-wrap` — `width: fit-content`: пузырь сжимается по содержимому
  (короткое «Ок» — 80 px), а не занимает всю доступную ширину; текстовая
  колонка не растягивается, поэтому время не резервирует пустую полосу справа.
- Время/статус вынесены из flex-строки текста: текст занимает всю ширину
  пузыря, мета идёт отдельной строкой внизу справа.
- `CodeBlock`: кнопка копирования перенесена внутрь блока (правый верхний угол
  поверх кода, копирует весь блок), у прокручиваемого блока справа появляется
  градиент-подсказка; горизонтальный свайп остаётся.
- Замеры: мобильный 390 px — `clientWidth = scrollWidth = 318`; десктоп — `720/720`.
- Проверки: `tsc` — 0, frontend lint — 0 errors, 987 тестов, e2e 12/12.
- Вики: `mod-frontend` + `raw/frontend-message-bubble-2026-12-01.md`.

Осталось: `[manual]` проверка на реальном Android.

## Текущая сессия: список чатов на телефоне

Цель: сделать строки списка чатов удобными для смартфона и увести статус
online/offline к правому краю.

Сделано:

- `ChatList`: на телефоне строка 80 px, вертикальные отступы 12, аватар 44,
  имя `md` (16), превью `sm` (14); на десктопе аватар 40 и компактные отступы.
- Список — Telegram-вид: `lastMessage` (текст/тип, E2EE — локальная
  расшифровка), `unreadCount` и `pinnedAt` в `ChatView`/`SyncChatDTO`;
  `chat_members.last_read_at` (миграция заполняет NULL), батч-запросы без N+1;
  `pinned_chats` + `PUT/DELETE /api/chats/{id}/pin` (лимит 5). Сортировка:
  закреплённые по дате закрепления, затем по последнему сообщению; время
  локализовано; badge непрочитанных.
- Присутствие — точка на аватаре (зелёная только для online); отдельной точки
  у правого края и строки «N members» больше нет.
- `RecoveryModal`: на телефоне кнопки столбиком и `fullScreen`, тексты не
  обрезаются.
- E2E `mobile.e2e.ts` проверяет высоту строки > 70 px и точку presence на
  аватаре.
- Открытый чат помечает загруженную страницу прочитанной (fallback, если
  Virtuoso не прислал первый диапазон); после mark-read badge сбрасывается
  локально и синк двигает серверную отметку.

Проверки: `tsc` 0, 1040 тестов, lint 0 errors, e2e 14/14.

## Текущая сессия: боты и профиль

Цель: убрать дублирующий UI ботов, сделать root-бота единственным интерфейсом
управления, добавить display name и soft delete.

Сделано:

- Раздел «Боты» в меню аккаунта удалён (`BotsModal`, API-обёртки `createBot`/
  `listBots`/`rotateBotToken`, ключи `bots.*`). Management API `/api/bots`
  остаётся (create/list/rotate/delete) с лимитом 10/мин и тестом ownership.
- Root-бот: `/mybots` — список кнопками; карточка бота — `New token`, `Delete bot`,
  `Back`; карточки редактируются на месте. Owner-facing enable/disable убран
  (`SetBotEnabled`, `/revoke`, `/disable`, `/enable`); админский `SetBotActive`
  и бан владельца остались.
- Токен: новый отзывает старый; сообщение с токеном через минуту не удаляется,
  а заменяется заглушкой «The copy window has expired…» (`message_updated`).
- Создание бота: без вопроса о display name (`/newbot` спрашивает только
  username); бот задаёт имя сам через `POST /api/bot-api/setDisplayName`.
- SDK: `set_display_name` (Python) / `setDisplayName` (TS) + тесты; Hermes-плагин
  получил `FASTCHAT_BOT_DISPLAY_NAME` и best-effort переименование при коннекте.
- Профиль: `PATCH /api/users/me` (1..64 руны) + SSE `user_updated`; клиент
  обновляет участников чатов, подпись автора в группах — display name из
  участников (fallback `fromNick`), в 1-1 подписи нет.
- Soft delete: `Bot.DeletedAt`; удалённый бот скрыт из списка/поиска/Bot API,
  чаты и история остаются; `DELETE /api/bots/{username}` и `/delete`.
- После независимого ревью (0 Critical / 6 Important / 11 Minor): чат удалённого
  бота стал read-only (отправка и callbacks → 403), квота считает tombstones,
  удаление пишется в audit `bot.deleted`; display name выводится без `@`,
  control/bidi-символы отклоняются; no-op переименования без SSE и лимитер
  10/мин на `PATCH /api/users/me`; `online` в `user_updated` — фактический;
  заглушка токена больше не обещает физическое стирание. M10 (raw freshness)
  отложен: скрипт report-only и не подключён к CI/хукам.

Проверки: backend `go test -race ./...` — все пакеты ok, lint 0; frontend
`tsc` 0, **1004 теста**, lint 0 errors; SDK Python 17, TS 14; e2e — 13/13.

## Текущая сессия: исправление findings ревью (не закоммичено)

Цель: закрыть 7 Critical и ~130 Important из read-only ревью 23 модулей
(бэкенд 11 + фронтенд 12), не трогая продуктовые решения. Полные отчёты —
`/tmp/opencode/reviews/*.md`, отчёты о фиксах — `/tmp/opencode/reviews/fixes/*.md`,
чек-лист верификации — `/tmp/opencode/reviews/VERIFY-CHECKLIST.md`.

Сделано (волнами по 3 субагента с эксклюзивным владением файлами):

- Critical: C1 федерация (пир больше не правит/удаляет сообщения локальных
  пользователей); C2 `threadId` (edit с тредом и внутри треда); C3 tombstone в
  тредах; C4 межвкладочный logout/401; C5 tombstone vs queued send; C6/C7
  звонки (потерянный `call_ended`, hangup на unmount).
- Бэкенд: block-check на typing/read/edit/delete и в `AddChatMember`; лимит
  `MemberIDs`; квоты файлов и dedup↔GC; `BindSession`/reap в SSE-хабе; ротация
  сессий с grace-окном; каскад треда и `chat_pins`; N+1 и имя группы в рунах;
  un-hide окно `Sync`; дедлайн SMTP; durable admin fan-out; TOFU-пиннинг,
  nonce-cap, per-peer outbox, `CheckRedirect`, лимит тела чужой ошибки; Bot API
  403/409, лимит long-poll, block-check бот-каналов, токен вне истории чата.
- Фронтенд: account-guard (`useMessages`/outbox/fileCache/decryptedFiles);
  композер после `await`; forward и pending-чат; sync после `maxSyncRounds`;
  stale blob URL и проверки MSE; OSM-тайлы по клику; PIN/recovery/identity
  guard; группы (гонка `openGroupSettings`, «призрак» leave, руны); админка;
  блокировки; `ErrorBoundary`.
- Верификатор дополнительно: «Закрепить» только владельцу группы; пересылка
  сообщения только с локацией; воркер берёт тот же Web Lock и не теряет sync
  при открытом окне; `logoutAll` сообщает об ошибке сервера; расшифрованный
  кэш вложений удаляется вместе с сообщением; флейк `ChatPage.test` устранён.

Проверки: `make backend:lint` — 0 issues; `make frontend:lint` — 0 ошибок
(39 задокументированных `set-state-in-effect`); `go test -race ./...` — все
пакеты ok; `npx vitest run` — 985+ тестов passed; `make frontend:e2e` — 12/12
passed; статические анализаторы: semgrep (штатный и `analyze:deep`) — 0
findings, CodeQL Go/JS — 0 эффективных (3 подавлены `inSource` с обоснованием),
knip — 0, size-limit и `npm audit` — в норме.

Осталось (отложено осознанно, подробно — `docs/REVIEW-BACKLOG.md`):

- Important: реакции/readBy в клиентском delta-sync; plaintext-имена E2EE-вложений
  (продуктовое решение); полная аутентификация ключевой директории получателя;
  общая IDB-транзакция «строка + blobs + enqueue».
- Частично: стриминговая расшифровка больших файлов, окно буфера MSE, прямая
  подписка звонков на `connected`/`sse_closed`.
- Minor и декомпозиция крупных файлов — списком в backlog.
- [manual] iOS long-press, autoplay Safari, WebAuthn PRF на Android.

## Текущая сессия: ручная блокировка и passkey PRF

Цель: заблокировать локальные ключи без ожидания автоблокировки и перестать
показывать generic-ошибку, когда менеджер паролей не отдаёт WebAuthn PRF.

Сделано:

- Кнопка «Заблокировать сейчас» в шапке чата: видна только при включённом
  локальном замке и разблокированной сессии, стирает ключи из памяти, чистит
  кэш расшифрованных вложений и блокирует другие вкладки того же аккаунта
  через `BroadcastChannel` (`e2ee/localLockChannel.ts`).
- Passkey: `prf.enabled === false` после создания credential отсекается сразу,
  без второго запроса; PRF запрашивается уже при `create()`, чтобы не делать
  лишний prompt. Раздельные ошибки вместо generic: PRF не поддержан, PRF не
  вернулся, PRF нестабилен; исходная ошибка пишется в консоль.
- Подсказка в настройках: passkey подтверждается дважды (ключ и проверка его
  стабильности).
- README: PRF обязателен, менеджеры паролей без PRF (Bitwarden как внешний
  провайдер на Android) не подходят.

Осталось:

- Проверка на реальном Android: встроенный провайдер (Google Password Manager)
  и ручная блокировка — за пользователем.
- Коммит/пуш — только по явной команде.

## Цель

Довести fast_chat до состояния «можно деплоить»: закрыть остаток ниже, прогнать
финальные проверки и read-only ревью, исправить все валидные findings. Коммит и
пуш — только после этого и только по явной команде (см. `AGENTS.md`). Деплой
делает пользователь.

## Текущая сессия: v3 E2EE (не закоммичено)

Цель: один мастер-ключ аккаунта (X25519 + Ed25519), парольный/passkey-бэкап,
локальный PIN/passkey lock, ручная ротация, только payload v3.

Сделано:

- v3-шифрование/расшифровка, конверт на участника с `keyVersion`, AAD-привязка.
- Бэкап v4: пароль + WebAuthn PRF; passkey-восстановление персистит ключи и историю.
- Обязательный бэкап-гейт: блокирует только подтверждённое отсутствие (`none`);
  `unknown` (офлайн/5xx) не запирает, после ошибки сохранения есть аварийный выход.
- PIN/passkey: история ключей и identity-цепочка входят в локальный бэкап и не
  лежат в plaintext; «забыл PIN» с подтверждением и проверкой восстановления.
- Ротация encryption/signing: версия, история, подписанная цепочка, бэкап до
  публикации; запрещена при локальном lock и passkey-обёртке серверного бэкапа.
- Сервер: монотонная `masterKeyVersion` и версия бэкапа (409 на откат и на
  запись бэкапа отставшим устройством), боты не меняют identity повторным
  `enableE2EE`; федерация требует protocol v2 (v1 — явный отказ).
- «Начать заново» публикует замену на `serverVersion + 1`; ротация сверяет
  серверный ключ, публикует его до записи бэкапа и не глотает ошибку.
- Локальный lock: identity не создаётся при закрытом локе, расшифрованные
  вложения и текстовый кэш чистятся при блокировке, «забыл PIN» с проверкой
  восстановления.
- Автолок вынесен в корневой layout; legacy per-device restore/revoke удалены.
- Запись ключей привязана к захваченному аккаунту (`setNoNotifyFor`), ротации
  сериализованы Web Lock; удаление бэкапа атомарно по версии; восстановление
  сверяет pubkey/версию с сервером.
- SDK: Python `identity_key`, TS `keyVersion`; `botID` подгружается лениво;
  signing-ключи TS/Python совместимы (32-байтовый seed).
- Recovery/бэкап: stale-ошибки ведут в восстановление; recovery при локальном
  локе не запирает окно; удаление бэкапа атомарно по версии.
- Bot API: зашифрованная отправка требует клиентский `id`, чужая коллизия id
  не выдаётся за успех; федеративный прокси принимает пустую identity.
- Локальный lock: расшифровка вложений/текста не дописывает plaintext после
  закрытия; аудио и локальный поиск очищаются по событию лока.
- Документация: README (v3, API, федерация), SDK README (breaking changes),
  исторические спеки помечены как superseded.
- Регрессионные тесты: `frontend/src/e2ee/rotation.test.ts`, pinning/AAD в
  `e2ee.test.ts`, монотонность версии, backup-версия и федеративный протокол.

Осталось:

- Ручной деплой и проверка на реальных устройствах/браузерах — за пользователем.
- Дропнуть старую серверную БД и IndexedDB клиентов: формат v3 несовместим.

## Сделано

Закрытые крупные этапы (по goal-раундам и коммитам):

- **Пункт 5 плана** — аватары, реакции, голосовые, закрепление, блокировки,
  пересылка, поиск. Закрыт goal-раундами 10/12 (11-11).
- **Пункт 6 плана** — coturn в Docker, политика файлового кэша, индекс SSE-хаба,
  legacy cleanup. Там же.
- **Phase B E2EE** — исторический этап per-device backup/restore. Позже заменён
  v3 (один мастер-ключ аккаунта), старые device-backup API удалены. Коммиты
  `3297bb7`, `a402fbe`.
- **Федерация** — группы и membership, проксирование шифрованных вложений,
  переговоры версии протокола, снятие лимита в 100 участников. Коммиты
  `38b6019`, `685df3c`, `5397271`, `33b1242`, `6447fa6`.
- **Боты** — серверная и клиентская часть, bot-чаты 1-1, Bot API, кнопки,
  callbacks, federated bot chats, E2EE bot files, Python SDK. Коммиты `b9662f6`,
  `518bd54`, `d2ece5e`, `78fd85b`, `781a123`, `73d11e7`, `c7317dd`.

## Остаток (обновлено 2026-11-24)

Сделано в этой сессии (не закоммичено, база `c7317dd`):

1. Карты: OSM разрешён в `img-src` и `connect-src`; Service Worker больше не
   перехватывает cross-origin. Классификация запросов — `frontend/src/sw/routing.ts`.
2. Navigation fallback: SW отдаёт precache и кэшированный `index.html` для SPA,
   `NetworkOnly` остался только для `/api/`.
3. Голосовая запись: requesting/таймаут 15 c, `isSecureContext`, понятные ошибки
   по `DOMException`, выбор MIME, обработка `onerror`, уведомление о короткой
   записи.
4. `SessionsModal`: `size="lg"`, fullScreen на телефоне, badges и действия
   разнесены, дубль «Restore key» удалён.
5. Runtime-зависимости: TanStack Router 1.170.46 / router-core 1.171.39 /
   router-plugin 1.169.0, seroval 1.8.2 / plugins 1.8.0.
6. Build-зависимости: Vite 8.3.8, vite-plugin-pwa 2.0.0, vitest/coverage 4.1.12,
   postcss 8.5.33, typescript-eslint 8.74.0.
7. Dependabot: добавлен `/sdk/typescript`; CI: `make frontend:audit`
   (`npm audit --omit=dev --audit-level=moderate`). Production-аудит чист.
8. Background outbox: SW выполняет очередь без окна по Background Sync и
   Periodic Sync, токен зеркалится в IndexedDB (`backgroundSession.ts`), при
   401 креды удаляются, transient ошибка пробрасывается для ретрая браузера.
9. Conflict resolution: tombstone удаляет queued edit/reaction/pin и staged
   blobs; 404 на edit убирает op/локальную строку/блобы; unauthorized больше
   не помечает операцию failed.
10. Persistent decrypted cache: стор `decryptedFiles` (DB_VERSION 4), LRU,
    ключ включает file key; `useDecryptedFileUrl` читает кэш до сети.
11. Тесты: SW routing, CSP, voice permissions, SessionsModal layout, offline
    reaction/pin/read rollback, federated bot files, background outbox,
    admin service/transport/page.
12. Hermes/DSH adapter-тесты и clean-install — `[manual]`: нужна установка
    Hermes и отдельный DSH-профиль.
13. Админка: `users.is_admin`/`users.banned`, `server.admins` (e-mail,
    проверенный кодом) + `FASTCHAT_ADMINS`, audit log в той же транзакции,
    endpoints `/api/admin/*`, UI `/admin`. Бан ревокирует сессии/push/device
    keys, закрывает SSE и выключает ботов владельца; повторный вход запрещён.
14. Финальные проверки пройдены на итоговом дереве: `make lint` (0 ошибок,
    28 задокументированных warnings `react-hooks/set-state-in-effect`),
    `make test` (backend `-race`, 741 frontend-тест, TS SDK, Python SDK 14),
    `make frontend:e2e` (7 passed).
15. Read-only ревью: два круга. Первый — Critical по бану (verify-code,
    sse-auth, закрытие SSE/push) и bootstrap админа по username; Important по
    пустой странице сообщений, удалению private/self чатов, проглатыванию
    ошибок; Minor по pin/unpin, кэшу расшифрованных файлов, SW navigation,
    last-admin и аудиту. Все валидные findings исправлены, второй круг добавил
    unpin→delete, привязку записи кэша к аккаунту, порядок load-more,
    `response.type === "basic"`, тесты удаления чатов и каскад ботов; третий
    контрольный проход — all clear.
16. UI-полировка: меню вложений (Файл/Фото/Видео/Аудио/Местоположение),
    подтверждение удаления, режим выделения с групповым удалением, иконка
    отправки/сохранения, сессии (скрытие завершения текущего сеанса,
    «Завершить сеанс»), удаление кнопки «⋯» с keyboard-доступом.
17. Root-бот: `root_bot` / «Root Bot», транзакционная миграция
    `fastchat_bot:domain` (users, bots, chat_members, messages, files, pins,
    reactions, devices, push, blocks, deleted chats, read statuses,
    bot_father_states, bot_chats, bot_updates, bot_callback_queries, chats).
    Коллизии имени отклоняются, имена `root_bot`/`fastchat_bot`
    зарезервированы, миграция выполняется один раз.
18. Root-бот: английские ответы, inline-кнопки Create a bot / My bots / Help,
    локальная обработка callbacks без очереди, контекстный Cancel.
19. Presence: внешние боты онлайн 5 минут после любого Bot API запроса,
    `getUpdates` ограничен 2 минутами, root всегда онлайн, offline-переход
    рассылается через SSE.
20. Бот-чаты: в шапке `@username`, кнопка звонка скрыта; fallback на display
    name при пустом username.
21. Проверки на текущем дереве: `make lint` — 0 ошибок; `make test` — backend
    `-race`, 760 frontend, оба SDK; `make frontend:e2e` — 11 passed.
22. `[manual]` Commit и push — только по явной команде пользователя.

Перед финальными проверками влит `origin/master` (`6b0e8cd`,
`server.public_domain` + bind address): конфликты в `.gitignore` и
`backend/config/config.go` разрешены вручную, оба набора правок сохранены.
После слияния `make lint`, `make test` (741 frontend, backend `-race`, оба SDK)
и `make frontend:e2e` (7 passed) снова зелёные.

Отправка изображений в E2EE-чатах чинилась в два захода.

1. `prepareFiles` теряла `fileMeta` для зашифрованных файлов (баг с `c7317dd`),
   поэтому после синхронизации вложение отбрасывалось фильтром
   аутентификации и сообщение выглядело пустым. Починено в `13d8ccf`.
2. После этого картинка показывала «Не удалось загрузить изображение»:
   - оптимистичная строка сообщения ссылается на локальный plaintext-blob,
     но сообщение зашифровано, поэтому для файла есть ключ и хук пытался
     расшифровать собственный plaintext (`useDecryptedFileUrl` теперь
     пропускает `blob:`-URL);
   - `clearAllPendingFiles` ревокал этот URL сразу после отправки, и пузырь
     показывал битую картинку всё время загрузки (владение URL передаётся
     строке сообщения, репозитории освобождают его при замене/удалении);
   - полноэкранный просмотр (`ImageLightbox`) вообще не расшифровывал файл:
     показывал шифртекст как картинку. Теперь он получает `fileKeys`.

Старые сообщения, отправленные пока баг был жив, восстановить нельзя:
метаданных в шифртексте нет.

## Очередь от 2026-11-25 (закрыта)

23. Уведомления об ошибках (включая «микрофон не найден») показываются
    сверху: `Notifications position="top-center"`. Снизу они уходили за
    край экрана при открытой мобильной клавиатуре.
24. Контекстное меню изображения: «Переслать» доступно и для сообщения без
    текста, «Копировать» кладёт само изображение в буфер (`image/png`,
    шифрованный файл сначала расшифровывается).
25. Удаление чата из списка: правый клик или долгий тап по строке →
    «Удалить чат». Группа удаляется владельцем для всех (как раньше),
    приватный чат скрывается только у текущего пользователя через
    `deleted_chats`; повторное открытие чата или новое сообщение снимает
    tombstone. Повторное добавление в группу и пересоздание «Избранного»
    тоже чистят старый tombstone. «Избранное» не удаляется.
26. В списке чатов убрана приставка `@`: показывается display name
    (`Root Bot`), а не `@Root Bot`. Шапка бот-чата по-прежнему показывает
    username.
27. Адреса чатов: `/chat/<username|id>`, `/group/<id>`, `/favorite`.
    Старые ссылки `?chatId=` один раз преобразуются в канонический путь.
    Браузерная «Назад» и прямые ссылки выбирают чат из адреса.

Проверки на дереве 2026-11-25:

- `make lint`: backend `golangci-lint` — 0 issues; frontend biome/eslint —
  0 ошибок, 29 задокументированных `react-hooks/set-state-in-effect`.
- `make test`: backend `go test -race ./...` — все пакеты; frontend 773 теста
  (100 файлов), оба SDK.
- `make frontend:e2e` — 11 passed.
- `tsc -b` и `vite build` — без ошибок, route tree пересобран.
- Read-only ревью: исправлены повторное добавление в группу/пересоздание
  «Избранного» (старый tombstone скрывал чат навсегда), возврат чата новым
  сообщением, лимит SQLite в `GetUserChats` (подзапрос вместо `IN`), порядок
  tombstone/чатов в `Sync`, iOS-путь копирования изображения, очистка staged
  blob'ов и порядок revoke в tombstone-путях, `replace` для мобильного
  закрытия чата.

Commit/push — только по команде пользователя, деплой делает пользователь.

## 2026-11-25: CSP вложений и адреса чатов

28. Причина «Не удалось загрузить изображение/видео/аудио» на боевой сборке —
    `Content-Security-Policy` из `backend/main.go`: `connect-src` не разрешал
    `blob:`, а `media-src` вообще не был задан. Расшифровка вложения сначала
    `fetch`-ит его шифртекст по blob-URL, поэтому падали все медиа в E2EE-чатах.
    Обычный файл скачивался напрямую с сервера, а геолокация не использует
    файлы — они работали. Vite в e2e CSP не отдаёт, из-за чего баг не ловился.
    Исправлено: `connect-src 'self' blob: …`, `media-src 'self' blob:`;
    тест CSP в `backend/main_test.go` проверяет оба директивы.
29. Плейнтекст-видео (серверный бот) зависало на лоадере после перезагрузки:
    `<video>` не монтировался, пока `useMediaUrl` грузил поток, а MediaSource
    без примонтированного элемента не открывается. `VideoAttachment`
    показывает плеер, как только появился URL; лоадер остался для пустого URL.
30. `useDecryptedFileUrl` больше не показывает ошибку в промежутке между
    загрузкой шифртекста и готовой расшифровкой (для больших файлов это заметный
    интервал): пока плейнтекст не готов, состояние — загрузка.
31. Адреса личных чатов больше не содержат `@`: `/chat/root_bot` вместо
    `/chat/%40root_bot`. Старые ссылки с `@` и `%40` по-прежнему открываются.
32. Dev-аудит: `@size-limit/preset-app` заменён на `@size-limit/file` (time-плагин
    не использовался, а он тянул `estimo`/`puppeteer-core`), затем
    `npm audit fix` без `--force`. Осталось 4 moderate в цепочке
    `vite-plugin-pwa` → `workbox-build` → `glob`/`minimatch`: апстримного фикса
    нет, `--force` откатывает `vite-plugin-pwa` и не применяется.
    `npm audit --omit=dev` — 0 уязвимостей, CI-гейт чист.
33. Build-варнинги: `clearAllData.ts` импортирует `db/init.ts` статически (динамический
    импорт того же модуля всё равно не выносился в чанк). Крупные чанки
    разбиты через `build.rolldownOptions.output.codeSplitting` на
    `vendor-sodium`/`vendor-mantine`/`vendor-react`/`vendor-leaflet`;
    предупреждение «chunks larger than 500 kB» исчезло, `npx size-limit` проходит.
    Остаётся один апстримный warning `inlineDynamicImports is deprecated`
    из `vite-plugin-pwa@2.0.0` (жёстко прописан в плагине, из конфига не
    лечится) — документированное исключение до обновления плагина.

Проверки: `make lint` — 0 ошибок (29 задокументированных warnings),
`make test` — backend `-race`, frontend, оба SDK, `make frontend:e2e` — 11 passed,
`npm run build` и `npx size-limit` — без ошибок, `npm audit --omit=dev` — 0.
Дополнительно проверена собранная `frontend/dist`, которую отдаёт Go-сервер
(именно там действует CSP): фото, видео и аудио в плейнтекст-боте и в E2EE-чате
видны до и после перезагрузки, ошибок и CSP-нарушений нет.

## Грабли, на которые уже наступали

- **Read-only режим.** Правка `AGENTS.md`/файлов отклоняется — сначала переключить
  permission preset на `workspace-write`, иначе агент тратит ход на объяснение.
- **Субагенты.** Не слать им сообщения и не прерывать, пока они работают; дождаться
  отчёта, затем самому проверить замечания.
- **Линтеры.** Частые падения: `varnamelen`, unused variables, duplicate strings,
  `react-hooks/set-state-in-effect` (последний — задокументированное исключение).
- **Финальные проверки.** `make lint` / `make test` по этапам, а не «final» один раз
  в конце: зелёные тесты — не повод заканчивать ход (см. «Границы хода» в `AGENTS.md`).
- **Goal-лимит.** Цель с `maxGoalRounds: 10` на 14 пунктов упирается в `round-limit`
  и блокируется. Лимит ставить с запасом: примерно 2 раунда на пункт.
