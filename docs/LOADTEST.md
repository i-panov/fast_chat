# Нагрузочное тестирование бэкенда

В репозитории подготовлен локальный стенд для измерения производительности
Fast Chat: `backend/cmd/loadtest` и тестовые конфиги `config/loadtest.yaml` /
`config/loadtest-limits.yaml`. Замеров ещё не было — документ описывает, как
их воспроизвести.

## Что нужно

- Go 1.26 (`GOTOOLCHAIN=auto`).
- Свободные ресурсы машины. Не запускайте нагрузку одновременно с тяжёлыми
  сборками/тестами других проектов: результаты будут искажены конкуренцией за
  CPU/диск. Ориентир перед прогоном: load average ниже 2–3, достаточно свободной
  RAM и места под `config/data/loadtest*` (SQLite + WAL + загруженные файлы).
- Стенд слушает только `127.0.0.1:18080`; SMTP в debug-режиме, LiveKit выключен,
  федерация локальная, push-подписки не создаются (реальная доставка не идёт).

## Быстрый старт

Команды выполняются из корня репозитория. `make`-цели используют
`GOTOOLCHAIN=auto` и фикстуры в `.loadtest/fixtures.json`.

1. Очистить прошлое состояние стенда (опционально, но нужно для чистого seed):

```sh
make backend:loadtest:reset
```

2. Запустить тестовый бэкенд в отдельном терминале:

```sh
make backend:loadtest:server
```

Цель собирает `backend/bin/fastchat` и запускает его с `../config/loadtest.yaml`
(так проще получить PID настоящего процесса для `-target-pid`). Эквивалент:

```sh
cd backend && GOTOOLCHAIN=auto go build -o bin/fastchat . && ./bin/fastchat --config=../config/loadtest.yaml
```

3. Создать фикстуры (пользователей, чаты, историю сообщений):

```sh
make backend:loadtest:seed
# или с параметрами:
make backend:loadtest:seed LOADTEST_SEED_USERS=100 LOADTEST_SEED_CHATS=8 LOADTEST_SEED_MESSAGES=200
```

Seed пишет `.loadtest/fixtures.json` (токены пользователей, id чатов и
сообщений). При повторном seed на той же БД пользователи переиспользуются
(логин по debug-коду), но чаты и сообщения создаются заново; для чистого
стенда делайте `backend:loadtest:reset`.

4. Запустить сценарий:

```sh
make backend:loadtest:run LOADTEST_SCENARIO=smoke LOADTEST_VUS=1 LOADTEST_DURATION=15s
make backend:loadtest:run LOADTEST_SCENARIO=read  LOADTEST_VUS=50 LOADTEST_DURATION=1m
make backend:loadtest:run LOADTEST_SCENARIO=write LOADTEST_VUS=20 LOADTEST_DURATION=1m
```

Результат печатается таблицей и сохраняется в `.loadtest/last-report.json`
(переопределяется `-out`).

### Проверка штатных rate limit

`config/loadtest-limits.yaml` использует ту же БД/фикстуры, но без
`trusted_proxies` и с production-лимитами (`general: 600/min` и т.д.):

```sh
# остановить loadtest-сервер с config/loadtest.yaml
cd backend && GOTOOLCHAIN=auto go run . --config=../config/loadtest-limits.yaml
# в другом терминале:
cd backend && GOTOOLCHAIN=auto go run ./cmd/loadtest run \
  -fixtures ../.loadtest/fixtures.json \
  -scenario limits -vus 10 -duration 20s -out ../.loadtest/limits.json
```

В `limits`-сценарии `429` ожидаемы: сценарий проверяет, что лимитер отвечает
`429` и валидным `Retry-After` (положительное число секунд). Если за прогон не
было ни одного `429` или у `429` отсутствует/невалиден `Retry-After`, сценарий
завершается ошибкой. Счётчики попадают в `limits` отчёт JSON и строку
`limits: ...` в консоли. `config/loadtest-limits.yaml` не задаёт `rate_limits`
явно — используются production-дефолты из `config.Load`, поэтому файл не
разойдётся с ними. После проверки верните `config/loadtest.yaml` для
capacity-прогонов.

## Сценарии

| Сценарий | Что делает | Особенности |
|---|---|---|
| `smoke` | Читает config/chats/messages, отправляет сообщение, редактирует, ставит реакцию, read receipt, typing | Проверка стенда и фикстур; 1–5 VU, 15–30 с |
| `read` | 60% `GET /api/chats/{id}/messages` (с пагинацией), 29% `GET /api/chats`, 5% `GET /api/config`, 5% `GET /api/users/me`, 1% `GET /api/sync` | `sync` ограничен сервером 60/мин на аккаунт; при высоких VU возможны 429 по `sync` |
| `write` | 60% send message, 15% edit, 10% реакция, 10% read receipt, 5% typing | Основной упор в SQLite writer; следите за p95 и `database is locked` в логах |
| `mixed` | 75% read-операции + 25% write-операции | Реалистичный профиль для soak-прогона |
| `sse` | `-vus` подписчиков SSE + `-senders` отправителей в общий hot-чат | Меряет задержку «отправка → событие у подписчика», дропы/`resync`, лимиты 1024/8 |
| `files` | Загрузка случайного файла (`-file-size`, по умолчанию 1 MiB) и скачивание своих загрузок | Отдельно от REST/SSE: измеряет диск/сеть; квота неподключённых файлов 1 GiB — делайте reset |
| `limits` | Долбит `GET /api/config` без подмены IP | Проверка `429`/`Retry-After` на дефолтном лимитере |

### SSE-сценарий

Сервер разрешает не более `1024` SSE-потоков на процесс, `8` на пользователя и
`60` `sse-auth` в минуту с IP. Тестовый `config/loadtest.yaml` доверяет
loopback (`trusted_proxies`) и харнесс по умолчанию (`-spoof-ip=true`) шлёт
уникальный `X-Forwarded-For` на поток. Харнесс заранее проверяет, что
`-vus <= 8 * число пользователей в фикстурах`, иначе завершает сценарий
ошибкой валидации. Для SSE `-ramp` задаёт разгон подключения подписчиков до
начала отправки, `-duration` — длительность активной фазы отправки/стримов;
время setup вынесено в `sse.setupSec`, а `durationSec`/RPS считаются по
активной фазе. Это позволяет проверить fan-out до 1024 потоков и отдельно
увидеть лимиты:

```sh
# 100 потоков, 1 отправитель
make backend:loadtest:run LOADTEST_SCENARIO=sse LOADTEST_VUS=100 LOADTEST_DURATION=30s
# 1024 потока требуют не менее 128 пользователей в фикстурах (по 8 потоков на пользователя)
make backend:loadtest:seed LOADTEST_SEED_USERS=150
make backend:loadtest:run LOADTEST_SCENARIO=sse LOADTEST_VUS=1024 LOADTEST_DURATION=30s
```

Для slow-consumer проверки можно уменьшить чтение (отдельный клиент не входит
в харнесс) — харнесс читает поток штатно; дропы/resync видны в `sse.resyncEvents`.

## Флаги `run`

```text
-fixtures string        путь к fixtures.json (по умолчанию .loadtest/fixtures.json)
-base-url string        переопределить base URL из фикстур
-scenario string        smoke|read|write|mixed|sse|files|limits (по умолчанию smoke)
-vus int                число виртуальных пользователей/подписчиков
-duration duration      длительность сценария (для sse — активная фаза после setup)
-ramp duration          линейный разгон воркеров (для sse — подключение подписчиков)
-think duration         пауза между итерациями воркера (по умолчанию 50ms)
-senders int            отправителей в sse-сценарии (1..5000)
-file-size int          размер файла в байтах для files (по умолчанию 1 MiB)
-message-bytes int      размер текста сообщения в байтах (по умолчанию 200)
-spoof-ip               отправлять X-Forwarded-For на воркера (по умолчанию true)
-target-pid int         PID бэкенда для сэмплирования CPU/RSS из /proc
-db-path string         путь к SQLite для сэмплирования размера БД и WAL
-out string             путь для JSON-отчёта
-timeout duration       таймаут одного HTTP-запроса (по умолчанию 15s)
```

Проверки до запуска: сценарий должен быть известным, `vus`/`senders` в
пределах `1..5000`, `ramp <= duration`, `file-size` в пределах `1..64 MiB`,
`timeout > 0`. Для `-target-pid` проверяется читаемость `/proc/<pid>/stat`:
неверный PID завершает запуск ошибкой, а не даёт молча нулевые метрики.

Пример с мониторингом процесса бэкенда (PID именно бинарника, не `go run`):

```sh
make backend:loadtest:server   # в отдельном терминале; собирает bin/fastchat
# в другом терминале:
cd backend && GOTOOLCHAIN=auto go run ./cmd/loadtest run \
  -fixtures ../.loadtest/fixtures.json \
  -scenario mixed -vus 50 -duration 5m \
  -target-pid "$(pgrep -f 'bin/fastchat --config=../config/loadtest.yaml' | head -1)" \
  -db-path ../config/data/loadtest.db \
  -out ../.loadtest/mixed-50.json
```

## Что попадает в отчёт

- По каждому эндпоинту: `requests`, распределение фактических HTTP-статусов
  (включая `201`/`200` и `network`), `bytes` — сумма длин тел ответов, latency
  `min/p50/p95/p99/max/mean` (резервуарная выборка до 100k замеров на эндпоинт,
  репрезентативная для всего прогона, а не только первых запросов),
  throughput в секунду.
- Для SSE: число подписчиков/успешных подключений/ошибок, `eventsReceived` —
  все полученные события SSE, `newMessageEvents` — события `new_message`,
  `matchedEvents` — совпавшие с отправленными по id, `resync`, отправленные
  сообщения, `setupSec` и latency доставки (резервуарная выборка до 100k).
- Для `limits`: `tooManyRequests`, `retryAfterValid`, `retryAfterMiss`,
  `retryAfterBad`.
- Ресурсы: CPU/RSS самого харнесса, CPU/RSS `-target-pid` (если задан),
  максимальные размеры SQLite и WAL (`-db-path`). Целевые CPU/RSS считаются
  только по успешно прочитанным сэмплам; при отсутствии сэмплов блок
  `resources` может отсутствовать.
- `throughputRps` — суммарные запросы / длительность сценария (для SSE — по
  активной фазе, без setup).
- Штатное завершение прогона по `-duration` не обрывает запросы в полёте:
  воркеры перестают начинать новые итерации, дожидаются текущего запроса и
  выходят, поэтому отмена по таймеру не попадает в `networkErrors`.

## Что важно учитывать

- Харнесс и бэкенд на одной машине делят CPU/диск: смотрите на `self_cpu_*` в
  отчёте; если генератор съедает больше ~1 ядра, снижайте VU или увеличивайте
  `-think`. Для точных цифр ёмкости лучше отдельная машина/VPS.
- `config/loadtest.yaml` поднимает только общий и auth-лимиты; лимит
  `/api/sync` (60/мин на пользователя), SSE-лимиты и лимиты ботов/профиля/
  звонков остаются боевыми — это часть измеряемого поведения.
- В `write`/`mixed` edit/reaction/read используют последние отправленные или
  засеянные сообщения; в hot-чате seed-истории нет, поэтому reaction/read там
  могут пропускаться, пока не появится отправленное сообщение. `smoke` всегда
  отправляет сообщение перед зависимыми edit/reaction/read.
- `files` создаёт реальные файлы в `config/data/loadtest-uploads` и упирается
  в квоту `max_unattached_file_bytes` (1 GiB в тестовом конфиге) — после
  прогона делайте `make backend:loadtest:reset`. Харнесс хранит последние 32
  id файлов на воркера; при этом тело multipart-загрузки собирается в памяти
  (около 2× `-file-size` на воркер), поэтому для больших файлов/высоких VU
  следите за памятью генератора.
- Push: в тестовом конфиге заданы только локальные `push.key_path` и
  `vapid_subject`; подписок на push нет и харнесс их не создаёт, поэтому
  реальная доставка push не выполняется. При этом URL ntfy по умолчанию
  (`https://ntfy.sh`) не отключается — это не влияет на нагрузку, пока нет
  подписок.
- Логи бэкенда на каждый запрос пишутся в stderr; при больших RPS это тоже
  нагрузка. Для реалистичного замера можно перенаправить логи в файл или
  снизить уровень (сейчас `slog.LevelInfo` задан в `backend/main.go`).
- pprof/Prometheus-метрик в сервере нет; харнесс снимает CPU/RSS через `/proc`
  (Linux) и размеры БД/WAL. Если понадобится глубже — можно отдельно добавить
  временный pprof-профиль или использовать `GODEBUG=gctrace=1`.

## Ожидаемая последовательность первых замеров

1. `smoke`: 1–5 VU, 15–30 с.
2. `read`: 10 → 50 → 100 VU по 1–2 мин.
3. `write`: 5 → 20 → 50 VU по 1–2 мин; смотреть WAL, p95, `database is locked`.
4. `sse`: 100 → 500 → 900 → 1024 подписчиков, 1–2 отправителя.
5. `mixed`: 50 VU, 15–20 мин; затем `soak` (длинный `mixed`) при стабильных
   результатах.
6. Отдельно `files` и `limits`.

Нагрузочные числа в `docs/COMPARISON.md` не обновлялись: они появятся только
после реальных прогонов.
