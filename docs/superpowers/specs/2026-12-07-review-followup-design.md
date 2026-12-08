# План доработок по итогам ревью + библиотеки

- Дата: 2026-12-07
- Источник: полное ревью (backend / frontend / безопасность+тесты / архитектура), решение по B2, аудит библиотек.
- Статус: дизайн утверждён пользователем (подход A, 4 фазы с гейтами).

## Решения

1. **B2 — не баг, accepted risk.** Email-коды и setup-токены намеренно in-memory: живут минуты, повторная отправка — штатный путь. Отдельная таблица не нужна до появления второго инстанса за балансировщиком. Требуется только: комментарий в `backend/store/codes.go` + строка в вики (`flow-request-auth`).
2. **Объём: всё включая P2.** P0-баги + библиотеки + распилы + P2-аудиты.
3. **Порядок: баги → библиотеки → распилы → P2.** Каждая фаза заканчивается `make lint` + `make test` + `make frontend:e2e`. Коммит/пуш — только по команде.

## Фаза 1 — гасим баги (утверждена)

Компоненты: B1 (`closeAll`: добавить `callSignal`/`callSignalIP` + тест), B4 (`forwardEndedToRemote` в outbox/фон), B5 (квота под `fileMu` + повторная проверка), B6 (generation-guard во `flushOutgoingCandidates`), B7 (откат `switchCamera` или `cameraOn=false`), B8 (очистка group-call при `ended`; rejoin — по умолчанию реализовать backoff с `joinGeneration`, удаление флага только как fallback с фиксацией «transient-разрыв = конец звонка»), B9 (CSP: `livekit.connect_src` + `worker-src 'self' blob:`, ключ `call.error.csp`), B10 (батчинг decrypt + инкрементальная сигнатура в `useMessages`). Плюс: fail-closed `CORS *` и static TURN при `public_domain`, fileKeys-тест «ключи только в конверте», B2-комментарий + вики.

Ошибки: новые коды (`csp`, лимитеры) через `transport/errors.go`, тексты i18n ru/en.

Тестирование: unit на каждый фикс (красный → зелёный), затем полные `lint/test/e2e`.

## Фаза 2 — библиотеки и общие ядра (утверждена)

1. `httputil.RequestIDMiddleware` → `chi/middleware.RequestID` + тонкий валидатор (charset, cap 128, fallback). Поведенческие тесты переносим.
2. `goose`: `schema_migrations`, существующие backfill → версионированные up-only миграции. Проверки: fresh-инстанс + апгрейд существующей БД.
3. Единый `CallBusyPolicy` поверх 1-1 реестра и SFU (убрать 4 дубля).
4. `federation/proxy.go doSigned` + единый маппер ошибок (убрать 3 маппера).

Data flow и коды ошибок не меняются. Гейт: `lint/test/e2e` + миграционный тест.

## Фаза 3 — распилы god-файлов (утверждена)

Backend: `service/chat|messages`, `store/chats|messages` по поддоменам; `transport/bots` по операциям Bot API; `main.go` < 200 строк (`internal/http/{middleware,csp,routes}`). Frontend: `e2ee/keys.ts` → `masterKey/identity/backup/rotation/localLock`; `api.ts` → `api/{auth,chats,messages,files,calls}`; `ChatPage` → `features/chat/*` + `useChatPageState`; общее signaling-ядро менеджеров звонков; один `Outbox` (`useMessageSender` + `outboxProcessor`); `useAuth` → `session/refresh`. Тесты-монстры → table-driven + `testdata`, цель: ни одного тестового файла > 800 строк.

Граница: публичные контракты (REST, SSE, E2EE-форматы) не меняются. Гейт: `lint/test` после каждого распила, `e2e` в конце фазы.

## Фаза 4 — P2-аудиты и закрытие (утверждена)

Mantine 9: замер через `size-limit`, решение заморозить/мигрировать — только ADR, без кода миграции. Workbox заморозить. `Store` presence → отдельный пакет. GORM hot-paths → `sqlc`/raw с EXPLAIN-тестами. Hermes `adapter.py` → `storage/dispatch/tools` + протоколы для mypy. SDK conformance-тест TS/Python. Вики: убрать устаревшее про федеративные группы, ADR о двух системах звонков.

## Сквозные правила

- `make lint`, `make test`, `make frontend:e2e` — зелёные в конце каждой фазы.
- Тесты пишутся вместе с фиксом, не отдельным мега-этапом.
- Не менять: rate limiter, `ids`, outbox/backoff-формулы, env-конфиг, SSE hub, ringtone, sync-ретраи, `device.ts` (кроме расширения), существующие валидации (zod — только новые формы).
- Коммит/пуш — только по явной команде (правило AGENTS.md; spec-файл не коммичу без команды).

## Риски

- Goose-миграция на существующей прод-БД — изолирована в Фазе 2 с отдельным upgrade-тестом.
- B8 rejoin: если backoff окажется сложным — удалить флаг, зафиксировать «transient-разрыв = конец звонка» как поведение.
- P2 Mantine: только замер + ADR, чтобы фаза не расползлась в редизайн.
