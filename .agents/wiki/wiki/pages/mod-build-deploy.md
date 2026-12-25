---
title: Build, CI and deployment
category: Modules
summary: Модель сборки и эксплуатации — Makefile с порт-производными путями, CI-матрица по таймзонам, статический анализ (CodeQL, ruff, biome, actionlint), e2e, Docker, bare metal и федеративный стенд с owner-hosted LiveKit.
tags: [module, build, ci, deployment, docker, baremetal, ops]
sources: [raw/Makefile-2026-12-05.mk, raw/Makefile-2026-12-03.mk, raw/deslop-allow-2026-12-03.txt, raw/Makefile-2026-12-01.mk, raw/Makefile-2026-11-30b.mk, raw/ci-2026-12-01.yml, raw/ci-2026-11-30b.yml, raw/codeql-2026-12-01.yml, raw/dependabot-2026-12-01b.yml, raw/dependabot-2026-12-01.yml, raw/ruff-2026-12-01.toml, raw/sdk-typescript-package-2026-12-01.json, raw/sdk-typescript-biome-2026-12-01.json, raw/go-mod-2026-12-01.mod, raw/dockerfile-2026-12-01, raw/dockerfile-2026-11-30, raw/docker-compose-2026-11-30b.yml, raw/docker-compose-2026-12-03.yml, raw/livekit-config-2026-12-02.yaml, raw/livekit-config-2026-12-03.yaml, raw/livekit-config-2026-12-06.yaml, raw/livekit-readme-2026-12-03.md, raw/deploy-ru-2026-12-03.md, raw/ci-docker-2026-11-30.yml, raw/prod-yaml-example-2026-11-30b.yaml, raw/prod-yaml-example-2026-12-02.yaml, raw/docker-yaml-2026-11-30.yaml, raw/docker-prod-yaml-example-2026-11-30b.yaml, raw/docker-prod-yaml-example-2026-12-02.yaml, raw/baremetal-service-2026-11-30, raw/baremetal-caddyfile-2026-11-30, raw/baremetal-readme-2026-11-30.md, raw/coturn-2026-12-02.conf, raw/coturn-compose-2026-12-02.yml, raw/coturn-readme-2026-12-02.md, raw/coturn-entrypoint-2026-12-02.sh, raw/docker-compose-2026-12-06.yml, raw/docker-compose-override-example-2026-12-06.yml, raw/coturn-compose-2026-12-06.yml, raw/coturn-entrypoint-2026-12-06.sh, raw/coturn-readme-2026-12-06.md, raw/coturn-override-example-2026-12-06.yml, raw/deploy-ru-2026-12-06b.md, raw/docker-prod-yaml-example-2026-12-06b.yaml, raw/livekit-readme-2026-12-06.md, raw/baremetal-caddyfile-2026-12-06, raw/codeql-2026-12-12.yml, raw/codeql-go-alert-suppression-2026-12-12.qls]
created: 2026-11-30
updated: 2026-12-25
---

# Build, CI and deployment

## Description

Всё локальное и CI-окружение идёт через `make`: запуск, линт, тесты, e2e, аудит,
покрытие, проверка размера бандла.[^1] Makefile — единственный источник правды о
том, как поднимается инстанс.

## Local build

`make build` собирает обе части: `build:frontend` (корневой `npm ci` по
workspaces `frontend` + `packages/shared` и `vite build`) и `build:backend`
(статический Go-бинарник в `backend/bin/fastchat`).[^1] `lint`/`test` включают
цели `shared:lint`, `shared:typecheck` и `shared:test` для пакета
`@fastchat/shared`.
`build:frontend` ставит зависимости и в `sdk/typescript`: фронтендный `tsc`
проверяет e2e-спеки, которые импортируют исходники TS SDK напрямую, и без
`sdk/typescript/node_modules` сборка падает на `libsodium-wrappers`. Поэтому шаг
«Install SDK dependencies» в CI-джобе build избыточен, но оставлен как явная
страховка.[^35]

## Instance model

Порт инстанса определяет его состояние: при `BACKEND_PORT=8080` база
`/tmp/fastchat.db` и каталог `uploads`, при любом другом — `/tmp/fastchat-<port>.db`
и `uploads-<port>`, поэтому второй локальный сервер не дерётся с первым.[^2]

Конфигурация живёт в YAML-файле, а переменные окружения перекрывают её поля:
`FASTCHAT_HOST` — адрес бинда (не домен), `FASTCHAT_PUBLIC_DOMAIN` — публичная
идентичность для ников и федерации, `FASTCHAT_PORT`, `FASTCHAT_DB_PATH`,
`FASTCHAT_UPLOADS_DIR`, `FASTCHAT_CORS_ORIGIN`.[^3] Если публичный домен пуст, он
выводится как `host:port`.[^4]

## Local load testing

Для локальных замеров производительности подготовлен Go-харнесс
`backend/cmd/loadtest` без внешних зависимостей: подкоманды `seed` (создаёт
пользователей, чаты и историю через реальный HTTP API с debug-кодом;
username генерируются по правилам `NormalizeUsername`) и `run` (сценарии
`smoke`, `read`, `write`, `mixed`, `sse`, `files`, `limits`; отчёт в JSON и
таблица с фактическими статусами/байтами ответов, p50/p95/p99 на резервуарной
выборке до 100k, SSE-доставкой, setup-временем и CPU/RSS через `/proc`).
`limits` проверяет наличие `429` и валидного `Retry-After`;
`config/loadtest.yaml` поднимает тестовый инстанс на `127.0.0.1:18080` с
отдельными БД/uploads, debug-email, выключенным LiveKit, повышенными общими
лимитами и доверенным loopback для `X-Forwarded-For` (push-подписки не
создаются, реальная доставка push не выполняется); `config/loadtest-limits.yaml`
использует ту же БД и наследует production-дефолты `rate_limits`. Цели
`make backend:loadtest:seed`, `:run`, `:server`, `:reset`, защитный монитор
`scripts/loadtest-monitor.sh` и инструкция — в `docs/LOADTEST.md`. Полный
локальный прогон 2026-12-25 (~57 мин): read-100 — 1193 rps (p95
list_messages 52 мс), read-150 — плато 1191 rps (p95 110 мс); write-75 —
1168 rps (send p95 58 мс); mixed-50 20 мин — 328 rps (send p95 815 мс);
soak-50 20 мин — 275 rps (send p95 1055 мс); SSE-1024 с 2 отправителями —
p99 доставки 21.5 мс, 3.23 млн событий, resync 0; 0 сетевых ошибок/OOM, RAM
не ниже 9.5 GiB, бэкенд RSS max 158 MiB, БД max 369 MiB/WAL 146 MiB. Это
baseline одного инстанса на одной машине с харнессом, без федерации, звонков,
HTTPS и push-доставки; числа в `docs/COMPARISON.md` обновлены как
предварительные.[^39]

## Test timezone

`backend:test` запускается с `TZ=America/New_York` по умолчанию, а не UTC: метки
времени хранятся текстом и сравниваются с UTC-курсором синка, поэтому дефект
проявляется только западнее UTC, а на UTC набор проходит тривиально.[^5] Имя
переменной — `TEST_TZ`, а не `TZ`, потому что make импортирует окружение и
`TZ ?=` молча перекрылось бы.[^6]

## CI

Семь независимых наборов:

- **backend** — матрица `UTC`, `America/New_York`, `Asia/Tokyo`, Go 1.26.11; линт
  ставится из исходников и запускается только в UTC-ветке, там же
  `govulncheck` по модулям и стандартной библиотеке.[^7][^22]
- **frontend** — Node 24 (совпадает с деплоем; на Node 22 ломается jsdom
  Blob/Response interop), `tsc --noEmit`, biome+eslint, vitest, аудит
  production-зависимостей и knip.[^8]
- **e2e** — Playwright сам поднимает бэкенд и dev-сервер, проверяет звонки в двух
  настоящих браузерах, затем федеративный стенд с двумя бэкендами и двумя
  dev-серверами; артефакты падения хранятся 7 дней.[^9]
- **sdk** — TypeScript на Node 26: biome, `npm audit --omit=dev` и тесты; Python
  через `uv sync --frozen`, плюс lint/type-check (`ruff`, `mypy`).[^10][^23]
- **static** — actionlint (вместе с shellcheck по `run:`-блокам), shellcheck по
  `scripts/*.sh` и hadolint по `Dockerfile`; отдельного рантайма не требуют.[^24]
- **docker** — PR собирает amd64, master и теги — amd64+arm64, публикация в `ghcr.io/i-panov/fast_chat`.[^13]
- **build** — Go 1.26.11 + Node 24, `make build` и проверка `backend/bin/fastchat -version`; артефакты bare-metal-пути.[^18]

`make lint` — единая локальная точка входа: backend, frontend, TypeScript SDK,
`ruff` по Python-модулям и `mypy` по Python SDK; `make backend:vuln` добавлен
отдельно, потому что требует загрузки toolchain и базы уязвимостей.[^25]

В CI намеренно ставятся и зависимости SDK: e2e-спеки импортируют
`sdk/typescript/src` напрямую, поэтому без его `node_modules` dev-сервер не
поднимется.[^11]

## Architecture lint

`make deslop` запускает `deslop-please` по backend и frontend; версия
запинена (`DESLOP_VERSION`, сейчас 0.2.0), ставится через
`make deslop:install`. В CI это отдельный job `architecture` с Rust-кэшем:
Tree-sitter-грамматики на холодном кэше собираются минутами, на тёплом —
секунды. Принятый архитектурный долг зафиксирован в `.deslop-please.allow`;
новая находка вне allow-файла валит цель, а исправленная запись из allow
исчезает.[^33]

Что в allow осознанно: DI-поля (`field-leak` — конструкторы и сеттеры это
composition root), широкие каталоги (`wide-directory` — дробление по домену
только там, где нет циклов), и три «плоских» модуля, где большая
экспортируемая поверхность — это контракт, а не утечка: `internal` (умбрелла
приватных хелперов, граница Go `internal` и есть цель), `Store` (фасад
персистентности, разбиение на репозитории — запланированный рефактор) и
`src/api.ts` (barrel клиентского API на ~100 импортёров).

Слои дополнительно закреплены `depguard` внутри `golangci-lint`: `store` не
может импортировать `net/http`, `service` и `transport` (нижний слой),
`service` — `transport` (зависимость идёт только сверху вниз), а `log` и
`io/ioutil` запрещены во всём бэкенде в пользу `log/slog` и `io`/`os`. Правила
матчатся префиксом, поэтому точные пакеты записаны с `$`-суффиксом: `pkg: log`
забанил бы и `log/slog` — саму рекомендацию правила.

## Fuzzing
`go test -fuzz` покрывает входы, которые приходят от клиента или из БД:
`FuzzIsInsideUploads` (выход за uploads), `FuzzIsHexDigest` (регистр хеша),
`FuzzContentDisposition` (CR/LF в имени файла) и
`FuzzValidateEncryptedPayload` (JSON/base64-конверт E2EE). Сид-корпус — обычные
тесты, поэтому `make test` гоняет их без отдельного шага; длинный прогон
запускается вручную с `-fuzztime`.

## Maestro smoke (web beta)

`make e2e:maestro` гоняет YAML-флоу Maestro против того же UI. Playwright
остаётся основным web-сьютом: у него есть контроль сети, фикстуры и
мультиконтекст, которых у Maestro нет. Смысл второго раннера в другом: Maestro —
единственный из двух, кто так же работает на Android/iOS, поэтому флоу пишутся
только по тексту и accessibility-лейблам и переезжают в нативную оболочку
(Capacitor оставляет WebView и те же анкоры; React Native потребует переписать
YAML, но не инфраструктуру).

Скрипт `scripts/maestro-e2e.sh` поднимает одноразовые backend и dev-сервер на
портах 8081/5174, ждёт готовности, гоняет `maestro -p web test --headless` и
гасит всю группу процессов. Чужие сервисы на этих портах он отвергает, иначе
флоу молча ходил бы в другую БД. Логи упавшего прогона остаются в
`frontend/maestro/.artifacts/`.

Ограничения: web-режим Maestro в бете, headless обязателен (в WSL без X-сервера
Chrome иначе не стартует), а флоу проходит регистрацию через debug-код, который
dev-сервер показывает в UI — прод-сборка его не рендерит, поэтому это
локальная/CI-проверка, а не прод-тест.

## Code scanning

CodeQL идёт отдельным workflow `.github/workflows/codeql.yml` на push, PR и
еженедельно. Матрица покрывает три языка: Go (ручная сборка), JavaScript/
TypeScript (без сборки) и Python (без сборки), поэтому в анализ попадают
frontend, TypeScript SDK, DeepSeek Harness bridge, Python SDK, Hermes-плагин и
wiki-скрипты.[^26] К стандартному code-scanning suite добавлен интерпретатор
inline-подавлений `AlertSuppression.ql` для каждого языка: он берётся из
CodeQL-бандла и подключается suite-файлом
`.github/codeql/<lang>-alert-suppression.qls`, поэтому `// codeql[...]` /
`# codeql[...]` гасят ложные срабатывания и на GitHub, а не только в локальных
`make codeql`.[^27] Голый `.ql` в `queries:` не годится: `codeql database init
--codescanning-config` молча выбрасывает такую запись, и suppression-запрос не
попадает в план анализа — комментарии в исходниках при этом не действуют.[^37]
Локальные `scripts/codeql-*.sh` при этом оставлены ручным инструментом для
разработчика и в CI отдельным job не дублируются: GitHub workflow уже даёт тот
же набор языков и SARIF-загрузку.

Туда же попадают находки `golangci-lint`: UTC-ветка backend после обычного
линта собирает SARIF (`make backend:lint:sarif`, файл `golangci.sarif` в
корне, gitignored) и загружает его `upload-sarif` с категорией
`golangci-lint`. Загрузка — `continue-on-error`, потому что code scanning
требует GHAS, которого нет на форках и в приватных репозиториях без лицензии;
блокирующей проверкой остаётся сам `Lint`.


Dependabot ведёт Go-модули, npm фронтенда и TypeScript SDK, `uv.lock` Python
SDK, базовые образы Docker и версии GitHub Actions. Version updates идут **раз в
месяц**: minor/patch группируются в один PR на экосистему, major-обновления
игнорируются до осознанного ручного апгрейда (для Node major — отдельно, потому
что 24 — runtime деплоя). Security-обновления живут отдельно и приходят сразу;
`ignore` на них не влияет.[^28]

## Production config

`config/prod.yaml.example` задаёт то, что нельзя вывести автоматически:
`server.host` (bind), `server.public_domain` (иначе в никах окажется `0.0.0.0`),
`server.static_dir` (по умолчанию `../frontend/dist`), путь SQLite, CORS,
схему федерации и таймауты.[^12] Секреты TURN и VAPID живут в отдельных файлах,
а не в этом примере.

## Docker

`Dockerfile` собирает образ в три стадии: Node 24 собирает фронтенд, Go 1.26.11 —
статический бинарник, runtime — alpine с non-root UID 1000; состояние живёт в
`/data`, встроенный конфиг — `config/docker.yaml`.[^14][^16] Стадии используют
`WORKDIR` вместо `cd` в `RUN`, чтобы Docker-слои и hadolint одинаково понимали
сборку.[^29]

`docker-compose.yml` монтирует `config/docker.prod.yaml` (шаблон —
`config/docker.prod.yaml.example`) и `./data`, слушает `127.0.0.1:8080`, передаёт
секреты SMTP/TURN из `config/docker.prod.yaml`, а ключи LiveKit — из
`docker-compose.override.yml`; `trusted_proxies` должен покрывать Docker-сеть
(по умолчанию `172.16.0.0/12`).[^15][^17] Compose задаёт
`no-new-privileges`, `cap_drop: ALL`, `cpus: 2` и `mem_limit`; coturn добавляет
`NET_BIND_SERVICE`, иначе file capability образа не даёт запустить
`turnserver`. Caddy добавляет только `Permissions-Policy`: HSTS, CSP,
`X-Content-Type-Options` и `Referrer-Policy` уже отдаёт backend.[^36]

Отдельный workflow `.github/workflows/docker.yml` собирает amd64 на PR и
amd64+arm64 на master/теги, публикуя образы в `ghcr.io/i-panov/fast_chat`.[^13]

## TURN / coturn

Coturn для Fast Chat отдельный от Matrix и живёт в `deploy/coturn`; он запускается
с `network_mode: host` на порту **3480**, TLS-порт **5350** закреплён в конфиге,
но слушатель не стартует без сертификата, поэтому Matrix на 5349 не
затрагивается. Relay-диапазон — **49300-49340**. `entrypoint.sh` читает
переменные из `deploy/coturn/docker-compose.override.yml` (Compose подхватывает
его автоматически) и дописывает в приватную копию конфига `TURN_SECRET` и квоты
`user-quota=8`, `total-quota=40`, `max-bps=1000000`, `stale-nonce=600`; секрета
нет в `/proc/<pid>/cmdline`, а квоты — дефолты entrypoint, которые
переопределяются в override без правки общего `turnserver.conf`. Слушает только
loopback и адрес из `TURN_LISTEN_IP`, а из `TURN_EXTERNAL_IP` берёт только
публичную часть, чтобы coturn не внёс приватный адрес в whitelist и не обошёл
`denied-peer-ip`. Fast
Chat получает `ice.turn` с `fastchat-turn.example.com:3480` и выдаёт
короткоживущие TURN REST credentials через `/api/ice`; Matrix-coturn на
3478/5349 не изменяется. Установка, порты и TLS — в `deploy/coturn/README.md`.[^30]

Групповые звонки добавляют в compose профиль `livekit`: сервис
`livekit/livekit-server` монтирует `deploy/livekit/config.yaml` read-only,
получает пары ключей из `LIVEKIT_KEYS` и не стартует без `--profile livekit`.
Конфиг задаёт `empty_timeout`, `departure_timeout=60`, `max_participants=16`,
RTC-порты 7881/TCP и UDP-mux 7882-7885 (вместо диапазона 50000-60000) и webhook
на `http://fastchat:8080/api/livekit/webhook`; `webhook.api_key` — имя ключа, не
секрет.[^31] UDP-mux — один сокет на ядро: Docker публикует четыре порта вместо
десяти тысяч `docker-proxy`, а роутеру нужен один диапазон. Полная инструкция по
домашнему деплою (Docker + Caddy + coturn + LiveKit, порты, проверка) —
`docs/DEPLOY.ru.md`.[^32]

Для федеративных групповых звонков LiveKit нужен только серверу-владельцу чата:
он держит комнату, публичный `wss://` и открытые WebRTC-порты `7881/TCP` и
`7882-7885/UDP`. Сервер участника LiveKit не запускает и довольствуется
исходящим доступом к владельцу; обе стороны должны говорить federation
protocol v3, иначе join получает `group-call-not-federated`.[^34]

## Bare metal

`deploy/baremetal/` — второй поддерживаемый путь: unit, Caddyfile и установка.
Бинарник и `frontend/dist` ставятся в `/opt/fastchat`, конфиг — в
`/etc/fastchat/prod.yaml`, секреты — в `/etc/fastchat/fastchat.env`, состояние —
в `/var/lib/fastchat`; unit запускает процесс под пользователем `fastchat` с
`ProtectSystem=strict` и `ReadWritePaths=/var/lib/fastchat`.[^19][^21] Caddy
проксирует `127.0.0.1:8085` на публичный домен.[^20]

## Версии сборок: backend/VERSION и frontend/VERSION

Монотонные счётчики сборок живут в `backend/VERSION` и `frontend/VERSION`
(plain int, начальное значение — `1`). Ими владеет pre-commit хук
`.agents/wiki/bin/hooks/pre-commit` через `.agents/wiki/bin/bump-versions.sh`:
застейдженные пути под `backend/` инкрементят backend-счётчик, а под
`frontend/` или `packages/shared/` — frontend-счётчик (shared входит в
веб-бандл), `git add` входит в тот же коммит.
Вручную файлы не править; обход — `git commit --no-verify` (следующий
обычный коммит догонит счётчик).

Бэкенд прошивает счётчики ldflags (`-X main.buildNumber`,
`-X main.webClientVersion`, дефолт `dev`), фронтенд — через
`define`-константы `__APP_VERSION__`/`__APP_COMMIT__` (commit берётся из
`VITE_APP_COMMIT`, в CI — `github.sha`, локально — `dev`). Сервер отдаёт
`buildNumber` + `webClientVersion` в `GET /api/config`; клиент сравнивает
свою запечённую версию с серверной и показывает баннер обновления и версию
в подвале сайдбара, так что stale bundle виден без Ctrl+F5.[^37][^38]

## Appearances in Sources

- `raw/Makefile-2026-12-05.mk` L189-191 — `build:frontend` ставит и зависимости TypeScript SDK.
- `raw/Makefile-2026-11-30b.mk` L1-216 — порт-производные пути, цели и docker-таргеты.
- `raw/ci-2026-11-30b.yml` L9-214 — джобы, включая bare-metal build.
- `raw/prod-yaml-example-2026-11-30b.yaml` — параметры production-конфига.
- `raw/dockerfile-2026-11-30` L1-40 — стадии web/api/runtime, non-root и healthcheck.
- `raw/docker-compose-2026-11-30b.yml` L1-31 — порт, `./data`, конфиг и секреты.
- `raw/ci-docker-2026-11-30.yml` L1-61 — платформы, GHCR и права workflow.
- `raw/docker-yaml-2026-11-30.yaml` L1-57 — baked-конфиг с `/data`.
- `raw/docker-prod-yaml-example-2026-11-30b.yaml` L1-71 — `/data`, `ice` и шаблон для compose.
- `raw/baremetal-service-2026-11-30` L1-26 — systemd unit и hardening.
- `raw/baremetal-caddyfile-2026-11-30` L1-7 — TLS-прокси на 8085.
- `raw/baremetal-readme-2026-11-30.md` L1-191 — установка, бэкапы и переезд.

## Related Concepts

- [[mod-backend](pages/mod-backend.md)] — что именно собирается и запускается.
- [[flow-call-setup](pages/flow-call-setup.md)] — звонки, которые проверяет e2e-набор.
- [[mod-sdk](pages/mod-sdk.md)] — SDK, чьи тесты идут отдельным джобом.
- [[mod-frontend](pages/mod-frontend.md)] — клиент, чья сборка и e2e описаны здесь.

[^1]: raw/Makefile-2026-11-30b.mk L39-178 — "lint:" ... "build: build\:frontend build\:backend"
[^2]: raw/Makefile-2026-11-30b.mk L9 — "Пути инстанса выводятся из его порта"
[^3]: raw/Makefile-2026-11-30b.mk L31-37 — "FASTCHAT_HOST=$(SERVER_HOST)" ... "go run . --config=../config/dev.yaml"
[^4]: raw/Makefile-2026-11-30b.mk L2-3 — "SERVER_HOST — адрес бинда, а не публичный домен." и "если пусто, домен = SERVER_HOST:BACKEND_PORT."
[^5]: raw/Makefile-2026-11-30b.mk L52-53 — "Таймзона для тестов." ... "на TZ=UTC набор проходит"
[^6]: raw/Makefile-2026-11-30b.mk L54-56 — "Имя TEST_TZ, а не TZ" ... "make backend:test TEST_TZ=Asia/Tokyo"
[^7]: raw/ci-2026-11-30b.yml L11-47 — "Backend (Go, TZ=${{ matrix.tz }})" ... "TEST_TZ: ${{ matrix.tz }}"
[^8]: raw/ci-2026-11-30b.yml L50-99 — "Frontend (Node)" ... "continue-on-error: true"
[^9]: raw/ci-2026-11-30b.yml L104-157 — "End-to-end (calls)" ... "retention-days: 7"
[^10]: raw/ci-2026-11-30b.yml L160-179 — "SDKs (TypeScript, Python)" ... "uv run python -m unittest discover -s tests -v"
[^11]: raw/ci-2026-11-30b.yml L71-73 — "e2e/bots.e2e.ts imports sdk/typescript/src directly" ... "must" ... "exist here too."
[^12]: raw/prod-yaml-example-2026-12-02.yaml L17-27 — "server:" ... "public_domain"
[^13]: raw/ci-docker-2026-11-30.yml [synthesis] L1-61 — workflow: permissions, platforms (amd64 на PR, amd64+arm64 на master/теги), push в GHCR.
[^14]: raw/dockerfile-2026-11-30 [synthesis] L1-40 — стадии node/golang/alpine, non-root UID 1000, `/data`, healthcheck.
[^15]: raw/docker-compose-2026-11-30b.yml [synthesis] L1-31 — порт `127.0.0.1:8080`, volume `./data`, mount конфига; секреты теперь в локальном override.
[^16]: raw/docker-yaml-2026-11-30.yaml [synthesis] L1-57 — baked-конфиг: `/app/dist`, `/data`, `trusted_proxies`, ключи федерации и push.
[^17]: raw/docker-prod-yaml-example-2026-12-06b.yaml [synthesis] L1-97 — `/data`-пути, `public_domain`, `ice`, SMTP и `trusted_proxies`.
[^18]: raw/ci-2026-12-01.yml [synthesis] L240-268 — job `Build (bare metal)`: Go 1.26.11, Node 24, `make build`, проверка бинарника.
[^22]: raw/ci-2026-12-01.yml L43-50 — "Vulnerability check" / `make backend:vuln` в UTC-ветке.
[^23]: raw/ci-2026-12-01.yml L179-207 — lint/audit TypeScript SDK и `make python:lint` / `make python:typecheck`.
[^24]: raw/ci-2026-12-01.yml L210-235 — job `Static analysis (infra)`: actionlint, shellcheck, hadolint.
[^25]: raw/Makefile-2026-12-01.mk L154-160,L233-248 — `lint` включает SDK и Python, отдельные `python:lint`, `python:typecheck`, `backend:vuln`.
[^26]: raw/codeql-2026-12-01.yml L29-39 — матрица `go`, `javascript-typescript`, `python` с per-language `queries`.
[^27]: raw/codeql-2026-12-01.yml L52-60 — `init@v4` и дополнительный `queries` для alert suppression.
[^28]: raw/dependabot-2026-12-01b.yml L4-9,L14-155 — политика monthly/grouped/ignore-major, экосистемы `gomod`, `uv`, `npm`, `docker`, `github-actions`.
[^29]: raw/dockerfile-2026-12-01 L7-17 — `WORKDIR /src/frontend` и `/src/sdk/typescript` вместо `cd` внутри `RUN`.
[^30]: raw/coturn-2026-12-02.conf L4-37 — `listening-port=3480`, `tls-listening-port=5350`, `denied-peer-ip`, relay `49300-49340`; raw/coturn-entrypoint-2026-12-06.sh L1-86 — секрет и квоты из override, только публичная часть `external-ip`, `--relay-ip`/`--listening-ip`; raw/coturn-compose-2026-12-06.yml L1-39 — `network_mode: host`, `cap_drop`/`cap_add`, healthcheck; raw/coturn-readme-2026-12-06.md L1-106 — override, квоты, порты, TLS; raw/coturn-override-example-2026-12-06.yml L1-24 — шаблон `TURN_*`.
[^31]: raw/livekit-config-2026-12-06.yaml L9-42 — таймауты, cap, UDP-mux 7882-7885 и webhook LiveKit.
[^32]: raw/deploy-ru-2026-12-06b.md [synthesis] L1-438 — пошаговая инструкция домашнего деплоя: Docker, Caddy, coturn, LiveKit, override-файлы, порты, проверка и диагностика.
[^34]: docs/DEPLOY.ru.md §Введение L11-16 — owner-hosted LiveKit, WSS и WebRTC-порты, member без LiveKit, protocol v3; backend/federation/federation.go §CurrentProtocolVersion L52-55.
[^35]: raw/Makefile-2026-12-05.mk L189-191 — `build\:frontend` ставит зависимости TS SDK (`cd sdk/typescript && npm ci`) перед `npm ci && npm run build` фронтенда.
[^36]: raw/docker-compose-2026-12-06.yml L1-68 — `no-new-privileges`, `cap_drop`, `cpus`/`mem_limit`; raw/docker-compose-override-example-2026-12-06.yml L1-28 — порт и fail-closed ключи LiveKit; raw/baremetal-caddyfile-2026-12-06 L1-12 — `Permissions-Policy`.
[^37]: raw/codeql-2026-12-12.yml L30-39,L57-64 — matrix `queries` указывает на `.qls`-файлы; raw/codeql-go-alert-suppression-2026-12-12.qls L14-15 — suite из одной `AlertSuppression.ql` пакета `codeql/go-queries` (аналог — `codeql/js-alert-suppression.ql` до 2026-12-12, выброшенный CLI в прогоне 48843017723).
[^33]: raw/Makefile-2026-12-03.mk §deslop L165-167 — цель `make deslop`; raw/deslop-allow-2026-12-03.txt L1-28 — принятый layout/DI-долг.
[^19]: raw/baremetal-service-2026-11-30 [synthesis] L1-26 — unit: `fastchat`, `/opt/fastchat`, `/etc/fastchat/prod.yaml`, `EnvironmentFile`, hardening.
[^20]: raw/baremetal-caddyfile-2026-11-30 L1-7 — `chat.example.com { reverse_proxy 127.0.0.1:8085 }`.
[^21]: raw/baremetal-readme-2026-11-30.md [synthesis] L1-191 — установка, конфиг, systemd/Caddy, бэкапы и переезд на Docker.
[^37]: backend/VERSION, frontend/VERSION, .agents/wiki/bin/hooks/pre-commit + .agents/wiki/bin/bump-versions.sh — pre-commit инкрементит счётчик стороны, затронутой застейдженными путями, и добавляет файлы в тот же коммит.
[^38]: frontend/src/hooks/useAppUpdate.ts, frontend/src/components/ServiceWorkerUpdateBanner.tsx, frontend/src/components/VersionFooter.tsx, frontend/src/refreshAppShell.ts, Dockerfile (ARG VITE_APP_COMMIT), .github/workflows/docker.yml (build-args VERSION/COMMIT/VITE_APP_COMMIT).

## Maestro smoke (Android)

Для нативного Android-клиента тот же Maestro-подход вынесен в отдельный
раннер: `make e2e:maestro:android` (`scripts/maestro-android-e2e.sh`) поднимает
одноразовый backend на 8080 и Metro на 8081, ставит debug APK из
`mobile/android/app/build/outputs/apk/debug/` на уже запущенный эмулятор или
устройство, пробрасывает `adb reverse` и выполняет
`mobile/maestro/android/smoke.yaml`. Флоу проходит реальный UI: регистрация по
debug-коду, подтверждение создания ключа E2EE («Create a new key?»), открытие
«Избранного», отправку и проверку сообщения. Логи упавшего прогона остаются в
`mobile/maestro/.artifacts/`. Для сборки APK нужен JDK 17 (toolchain
React Native Gradle plugin), Android SDK и эмулятор; путь к APK/устройству
переопределяется через `MAESTRO_MOBILE_APK` и `MAESTRO_UDID`.

[^39]: backend/cmd/loadtest, config/loadtest.yaml, config/loadtest-limits.yaml, docs/LOADTEST.md, Makefile — Go-харнесс seed/run, тестовые конфиги и цели `backend:loadtest:*`.
