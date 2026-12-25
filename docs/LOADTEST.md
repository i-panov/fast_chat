# Нагрузочное тестирование бэкенда

В репозитории подготовлен локальный стенд для измерения производительности
Fast Chat: `backend/cmd/loadtest` и тестовые конфиги `config/loadtest.yaml` /
`config/loadtest-limits.yaml`. Первые локальные замеры проведены 2026-12-25
(см. раздел «Результаты первого прогона»); документ также описывает, как их
воспроизвести и как безопасно мониторить ресурсы во время прогона.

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

## Защитный монитор ресурсов

Для прогонов на рабочей машине есть `scripts/loadtest-monitor.sh`: он раз в
`--interval` секунд пишет в лог свободную RAM/swap, load average, загрузку CPU,
RSS процессов из `--pid-file` и счётчик OOM-kill. При устойчивом превышении
порогов (или немедленно при OOM-kill) он пишет `ALERT` и с `--kill-on-alert`
останавливает только перечисленные тестовые процессы, завершаясь с кодом 2 —
внешний watcher/агент получает уведомление.

```sh
echo "$(pgrep -f 'bin/fastchat --config=../config/loadtest.yaml' | head -1)" > /tmp/loadtest.pids
./scripts/loadtest-monitor.sh \
  --interval 2 --timeout 1800 \
  --min-avail-mb 2048 --min-swap-free-mb 1024 \
  --max-load-per-core 1.5 --max-rss-mb 6144 \
  --pid-file /tmp/loadtest.pids --kill-on-alert \
  --log /tmp/loadtest-monitor.log &
```

Монитор не трогает посторонние процессы: останавливаются только PID/PGID из
`--pid-file`.

## Первый сокращённый прогон (2026-12-25)

> Ниже — ранний baseline на маленькой истории (150 пользователей, 9 чатов,
> 800 сообщений); он заменён полным прогоном из следующего раздела.

Окружение: Linux, 16 vCPU, 14 GiB RAM; бэкенд и харнесс запускались на одной
машине, Go 1.26, SQLite в `config/data/loadtest.db`; фикстуры — 150
пользователей, 9 чатов, 800 сообщений; 350 сэмплов монитора, алертов и OOM не
было. Сводка (полные JSON-отчёты генерируются харнессом в `.loadtest/`):

| Сценарий | Конфиг | Запросов / RPS | Ключевые latency p95 / p99 | CPU бэкенда (avg) | RSS бэкенда max |
|---|---|---:|---|---:|---:|
| smoke | 2 VU, 10 с | 2352 / 234 | send 6.0 / 11.5 мс; edit 2.7 мс | 58% | 51 MiB |
| read | 10 VU, 30 с | 5464 / 182 | list_messages 6.9 мс; sync 23.6 / 24.5 мс | 77% | 60 MiB |
| read | 50 VU, 60 с | 54583 / 910 | list_messages 7.6 / 10.5 мс; list_chats 10.9 мс; sync 30.7 мс | 276% | 71 MiB |
| read | 100 VU, 60 с | 91546 / 1525 | list_messages 26.4 / 34.0 мс; list_chats 38.6 мс; sync 71.3 / 79.3 мс | 411% | 83 MiB |
| write | 5 VU, 30 с | 2754 / 92 | send 9.1 / 15.9 мс; edit 5.1 мс | 37% | 64 MiB |
| write | 20 VU, 60 с | 22000 / 367 | send 11.5 / 18.2 мс; edit 5.8 мс | 121% | 65 MiB |
| write | 50 VU, 60 с | 53346 / 889 | send 22.1 / 31.6 мс; edit 8.4 / 14.2 мс | 239% | 62 MiB |
| sse | 100 подписчиков, 30 с | 486 сообщений | delivery 3.6 / 47.5 мс (max 51); connected 100/100 | 21% | 73 MiB |
| sse | 500, ramp 3 с, 20 с | 309 сообщений | delivery 4.7 / 7.1 мс; connected 500/500; setup 3.0 с | 39% | 108 MiB |
| sse | 1024, ramp 5 с, 20 с | 277 сообщений | delivery 6.1 / 10.4 мс; connected 1024/1024; resync 0 | 54% | 154 MiB |
| mixed | 50 VU, 180 с | 89162 / 495 | send 348.5 / 436.3 мс; list_chats 99.8 / 120.5 мс; list_messages 67.9 мс; sync 213.3 / 243.7 мс | 333% | 101 MiB |
| files | 1 VU, 10 с, 256 KiB | 179 / 18 | upload 6.5 / 74.8 мс; download 2.5 мс; 26 MiB на диске | 6% | 78 MiB |
| limits | 10 VU, 20 с | 3880 / 194 | 200:599, 429:3281; Retry-After валиден 3281/3281 | 6% | 48 MiB |

Дополнительно: сетевых ошибок во всех сценариях `0`; максимальный размер
SQLite в mixed — 71.6 MiB, WAL — 19.3 MiB; харнесс в read-100 потреблял
~0.6 ядра, в SSE-1024 RSS харнесса — 107.6 MiB. Монитор за весь прогон
зафиксировал: свободная RAM минимум **9134 MiB**, swap free минимум
**12621 MiB**, load1 максимум **4.41**, system CPU busy максимум **34.7%**,
RSS бэкенда максимум **155 MiB**; алертов/OOM не было.

**Найденный и исправленный баг:** первый smoke-прогон показал 422 на всех
`PATCH /api/chats/{id}/messages/{messageId}` с телом `{"text":"..."}` — Huma
считал обязательными необязательные поля `location`, `clearLocation`,
`encrypted`, `encryptedPayload` из `DecodedEditRequest`. Добавлены `omitempty`
и транспортный тест `TestEditMessageAcceptsTextOnlyBody`; таблица выше — после
исправления.

**Ограничения baseline:** бэкенд и генератор на одной машине; `mixed` длился
3 минуты вместо рекомендуемых 15–20; `files` — только 1 VU/256 KiB; это
**один локальный инстанс без федерации**, без LiveKit/TURN и без реальной
доставки push; не проверялись HTTPS-прокси, федеративный outbox/catch-up и
межсерверные операции, а также звонки (1-1 signaling и групповой SFU); логи
бэкенда писались в файл. Это первые ориентиры, а не гарантированный capacity
envelope.

## Полный прогон (2026-12-25, ~57 минут)

Окружение: тот же Linux-хост 16 vCPU / 14 GiB RAM, бэкенд и харнесс на одной
машине, Go 1.26, SQLite, `config/loadtest.yaml`; фикстуры — 150 пользователей,
17 чатов, 8000 сообщений; логи бэкенда в файл. Монитор: 1696 сэмплов, **0
алертов/OOM**; минимум свободной RAM **9512 MiB**, swap free минимум **12666
MiB**, load1 max **5.89** (avg 3.66), system CPU busy max **42.9%** (avg
20.5%), RSS бэкенда max **158 MiB**. Все сценарии — **0 сетевых ошибок**.

| Сценарий | Конфиг | Запросов / RPS | Ключевые latency p95 / p99 | CPU бэкенда (avg) | RSS max | БД / WAL max |
|---|---|---:|---|---:|---:|---:|
| smoke | 5 VU, 30 с | 15520 / 517 | send 11.5 / 17.0 мс; edit 4.8 мс | 134% | 63 MiB | 9.5 / 9.0 MiB |
| read | 10 VU, 60 с | 10896 / 182 | list_messages 6.5 мс; list_chats 11.0 мс; sync 31.5 мс | 82% | 71 MiB | 9.5 / 9.0 MiB |
| read | 50 VU, 120 с | 104108 / 868 | list_messages 14.2 / 20.1 мс; list_chats 22.3 мс; sync 52.5 мс | 310% | 84 MiB | 9.5 / 9.0 MiB |
| read | 100 VU, 120 с | 143167 / 1193 | list_messages 51.9 / 64.4 мс; list_chats 75.6 мс; sync 130.4 / 144.6 мс | 408% | 98 MiB | 9.5 / 9.0 MiB |
| read | 150 VU, 60 с | 71504 / 1191 | list_messages 109.9 / 131.7 мс; list_chats 156.4 мс; sync 247.0 мс | 408% | 107 MiB | 9.5 / 9.0 MiB |
| write | 5 VU, 60 с | 5527 / 92 | send 8.6 / 13.4 мс; edit 4.7 мс | 36% | 69 MiB | 12.2 / 9.0 MiB |
| write | 20 VU, 120 с | 44133 / 368 | send 11.3 / 19.8 мс; edit 6.0 мс | 115% | 67 MiB | 33.7 / 9.0 MiB |
| write | 50 VU, 120 с | 108869 / 907 | send 17.8 / 27.5 мс; edit 6.7 мс | 228% | 65 MiB | 87.2 / 9.0 MiB |
| write | 75 VU, 60 с | 70060 / 1168 | send 57.8 / 70.4 мс; edit 14.7 мс | 274% | 71 MiB | 121.5 / 10.7 MiB |
| sse | 100, 30 с | 487 сообщений | delivery 3.5 / 3.9 мс; connected 100/100; setup 0.03 с | 21% | 79 MiB | 123.7 / 10.7 MiB |
| sse | 500, ramp 5 с, 30 с | 463 сообщения | delivery 4.8 / 6.1 мс; connected 500/500; setup 5.0 с | 38% | 112 MiB | 133.2 / 10.7 MiB |
| sse | 900, ramp 5 с, 30 с | 424 сообщения | delivery 5.8 / 9.2 мс; connected 900/900; setup 5.0 с | 53% | 147 MiB | 148.9 / 10.7 MiB |
| sse | 1024, 2 отправителя, ramp 10 с, 120 с | 3151 сообщение; 3.23 млн событий | delivery 12.0 / 21.5 мс (max 85); connected 1024/1024; resync 0 | 97% | 158 MiB | 280.4 / 10.7 MiB |
| files | 3 VU, 15 с, 1 MiB | 782 / 52 | upload 8.3 / 47.5 мс; download 3.1 мс | 20% | 151 MiB | 280.6 / 10.7 MiB |
| limits | 10 VU, 20 с | 3880 / 194 | 200:599, 429:3281; Retry-After валиден 3281/3281 | 6% | 47 MiB | 280.6 / 0.1 MiB |
| mixed | 50 VU, 20 мин | 393460 / 328 | send 815.2 / 1018.5 мс; list_messages 131.0 / 179.4 мс; list_chats 188.2 / 248.5 мс; sync 507.6 / 566.3 мс | 368% | 117 MiB | 329.6 / 82.3 MiB |
| soak | 50 VU, 20 мин | 330480 / 275 | send 1054.9 / 1308.1 мс; list_messages 157.1 / 217.8 мс; list_chats 227.4 / 299.7 мс; sync 634.0 / 724.4 мс | 380% | 125 MiB | 369.0 / 145.9 MiB |

**Наблюдения:**

- `read` выходит на плато ~1190 req/s уже к 100 VU: при 150 VU throughput не
  растёт, а p95 `list_messages` удваивается. CPU при этом ~4 ядра из 16, то
  есть узкое место — не процессор, а SQLite/пул из 4 соединений и запросы.
- `write` хорошо масштабируется до 50 VU (907 req/s, send p95 17.8 мс); на 75
  VU throughput ещё растёт (1168 req/s), но send p95 достигает 57.8 мс.
- `mixed`/`soak` 50 VU — основной проблемный профиль: за 20 минут mixed
  throughput 328 req/s, затем за следующие 20 минут soak падает до 275 req/s
  (−16%), send p95 растёт с 815 до 1055 мс; БД растёт с 330 до 369 MiB, WAL — с
  82 до 146 MiB. RSS стабилен (117→125 MiB), утечки/деградации памяти не видно,
  но растёт давление на SQLite-запись/историю.
- `sse` 1024 с двумя отправителями держит 3.23 млн событий за 2 минуты, p99
  доставки 21.5 мс, `resync=0`, RSS 158 MiB.
- Сетевых ошибок и OOM не было ни в одном сценарии; монитор ни разу не сработал.
- **Ограничения этого прогона:** один локальный инстанс без федерации, без
  LiveKit/TURN/push-доставки, без HTTPS/reverse proxy и без звонков; генератор и
  бэкенд на одной машине; `files` — 3 VU/1 MiB; длительность soak — 20 минут,
  не часы.

## Следующие прогоны

1. `files` с большим числом VU и реалистичными размерами (следить за ~2×
   `file-size` на воркер и квотой 1 GiB).
2. Remote-прогон: ноутбук в мобильном интернете → staging-инстанс на домашнем
   сервере, HTTPS/reverse proxy, отдельные БД/uploads/ключи, мониторинг ресурсов
   сервера и сети; файловый сценарий ограничивать из-за мобильного трафика.
3. **Звонки**: отдельный signaling-сценарий 1-1 (start/accept/ICE/hangup/таймаут,
   push офлайн-вызова) и отдельный бенчмарк LiveKit SFU/TURN (комнаты ×
   участники × треки, E2EE, CPU/трафик) — медиа-нагрузка не смешивается с REST.
4. **Федерация**: 2–3 инстанса с разными доменами/БД/uploads/ключами,
   федеративные чаты/группы/каналы/звонки, outbox/ретраи/catch-up/dead letters и
   отказы пиров; метрики на каждом инстансе.
5. Длинный soak (несколько часов) и профилирование SQLite/store по результатам
   полного прогона.
6. Повторить ключевые сценарии на отдельном хосте-генераторе/VPS, чтобы
   отделить CPU генератора от бэкенда.
7. PostgreSQL — только как опциональная альтернатива для крупных инстансов
   (не замена SQLite по умолчанию); после рефакторинга `Store` и решения по
   диалект-абстракции/миграциям, с отдельной тестовой матрицей.
