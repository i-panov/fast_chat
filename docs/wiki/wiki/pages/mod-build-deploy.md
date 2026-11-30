---
title: Build, CI and deployment
category: Modules
summary: Модель сборки и эксплуатации — Makefile с порт-производными путями, CI-матрица по таймзонам, e2e, Docker, bare metal и федеративный стенд.
tags: [module, build, ci, deployment, docker, baremetal, ops]
sources: [raw/Makefile-2026-11-30b.mk, raw/ci-2026-11-30b.yml, raw/prod-yaml-example-2026-11-30b.yaml, raw/dockerfile-2026-11-30, raw/docker-compose-2026-11-30b.yml, raw/ci-docker-2026-11-30.yml, raw/docker-yaml-2026-11-30.yaml, raw/docker-prod-yaml-example-2026-11-30b.yaml, raw/baremetal-service-2026-11-30, raw/baremetal-caddyfile-2026-11-30, raw/baremetal-readme-2026-11-30.md]
created: 2026-11-30
updated: 2026-11-30
---

# Build, CI and deployment

## Description

Всё локальное и CI-окружение идёт через `make`: запуск, линт, тесты, e2e, аудит,
покрытие, проверка размера бандла.[^1] Makefile — единственный источник правды о
том, как поднимается инстанс.

## Instance model

Порт инстанса определяет его состояние: при `BACKEND_PORT=8080` база
`/tmp/fastchat.db` и каталог `uploads`, при любом другом — `/tmp/fastchat-<port>.db`
и `uploads-<port>`, поэтому второй локальный сервер не дерётся с первым.[^2]

Конфигурация живёт в YAML-файле, а переменные окружения перекрывают её поля:
`FASTCHAT_HOST` — адрес бинда (не домен), `FASTCHAT_PUBLIC_DOMAIN` — публичная
идентичность для ников и федерации, `FASTCHAT_PORT`, `FASTCHAT_DB_PATH`,
`FASTCHAT_UPLOADS_DIR`, `FASTCHAT_CORS_ORIGIN`.[^3] Если публичный домен пуст, он
выводится как `host:port`.[^4]

## Test timezone

`backend:test` запускается с `TZ=America/New_York` по умолчанию, а не UTC: метки
времени хранятся текстом и сравниваются с UTC-курсором синка, поэтому дефект
проявляется только западнее UTC, а на UTC набор проходит тривиально.[^5] Имя
переменной — `TEST_TZ`, а не `TZ`, потому что make импортирует окружение и
`TZ ?=` молча перекрылось бы.[^6]

## CI

Шесть независимых наборов:

- **backend** — матрица `UTC`, `America/New_York`, `Asia/Tokyo`, Go 1.26.10; линт
  ставится из исходников и запускается только в UTC-ветке.[^7]
- **frontend** — Node 24 (совпадает с деплоем; на Node 22 ломается jsdom
  Blob/Response interop), `tsc --noEmit`, biome+eslint, vitest, аудит
  production-зависимостей и knip.[^8]
- **e2e** — Playwright сам поднимает бэкенд и dev-сервер, проверяет звонки в двух
  настоящих браузерах, затем федеративный стенд с двумя бэкендами и двумя
  dev-серверами; артефакты падения хранятся 7 дней.[^9]
- **sdk** — TypeScript на Node 26 и Python через `uv sync --frozen`.[^10]
- **docker** — PR собирает amd64, master и теги — amd64+arm64, публикация в `ghcr.io/i-panov/fast_chat`.[^13]
- **build** — Go 1.26.10 + Node 24, `make build` и проверка `backend/bin/fastchat -version`; артефакты bare-metal-пути.[^18]

В CI намеренно ставятся и зависимости SDK: e2e-спеки импортируют
`sdk/typescript/src` напрямую, поэтому без его `node_modules` dev-сервер не
поднимется.[^11]

## Production config

`config/prod.yaml.example` задаёт то, что нельзя вывести автоматически:
`server.host` (bind), `server.public_domain` (иначе в никах окажется `0.0.0.0`),
`server.static_dir` (по умолчанию `../frontend/dist`), путь SQLite, CORS,
схему федерации и таймауты.[^12] Секреты TURN и VAPID живут в отдельных файлах,
а не в этом примере.

## Docker

`Dockerfile` собирает образ в три стадии: Node 24 собирает фронтенд, Go 1.26.10 —
статический бинарник, runtime — alpine с non-root UID 1000; состояние живёт в
`/data`, встроенный конфиг — `config/docker.yaml`.[^14][^16]

`docker-compose.yml` монтирует `config/docker.prod.yaml` (шаблон —
`config/docker.prod.yaml.example`) и `./data`, слушает `127.0.0.1:8080`, передаёт
секреты SMTP/TURN из `.env`; `trusted_proxies` должен покрывать Docker-сеть
(по умолчанию `172.16.0.0/12`).[^15][^17]

Отдельный workflow `.github/workflows/docker.yml` собирает amd64 на PR и
amd64+arm64 на master/теги, публикуя образы в `ghcr.io/i-panov/fast_chat`.[^13]

## Bare metal

`deploy/baremetal/` — второй поддерживаемый путь: unit, Caddyfile и установка.
Бинарник и `frontend/dist` ставятся в `/opt/fastchat`, конфиг — в
`/etc/fastchat/prod.yaml`, секреты — в `/etc/fastchat/fastchat.env`, состояние —
в `/var/lib/fastchat`; unit запускает процесс под пользователем `fastchat` с
`ProtectSystem=strict` и `ReadWritePaths=/var/lib/fastchat`.[^19][^21] Caddy
проксирует `127.0.0.1:8085` на публичный домен.[^20]

## Appearances in Sources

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
[^12]: raw/prod-yaml-example-2026-11-30b.yaml L17-27 — "server:" ... "public_domain"
[^13]: raw/ci-docker-2026-11-30.yml [synthesis] L1-61 — workflow: permissions, platforms (amd64 на PR, amd64+arm64 на master/теги), push в GHCR.
[^14]: raw/dockerfile-2026-11-30 [synthesis] L1-40 — стадии node/golang/alpine, non-root UID 1000, `/data`, healthcheck.
[^15]: raw/docker-compose-2026-11-30b.yml [synthesis] L1-31 — порт `127.0.0.1:8080`, volume `./data`, mount конфига, env-секреты.
[^16]: raw/docker-yaml-2026-11-30.yaml [synthesis] L1-57 — baked-конфиг: `/app/dist`, `/data`, `trusted_proxies`, ключи федерации и push.
[^17]: raw/docker-prod-yaml-example-2026-11-30b.yaml [synthesis] L1-71 — `/data`-пути, `public_domain`, `ice`, SMTP и `trusted_proxies`.
[^18]: raw/ci-2026-11-30b.yml [synthesis] L182-214 — job `Build (bare metal)`: Go 1.26.10, Node 24, `make build`, проверка бинарника.
[^19]: raw/baremetal-service-2026-11-30 [synthesis] L1-26 — unit: `fastchat`, `/opt/fastchat`, `/etc/fastchat/prod.yaml`, `EnvironmentFile`, hardening.
[^20]: raw/baremetal-caddyfile-2026-11-30 L1-7 — `chat.example.com { reverse_proxy 127.0.0.1:8085 }`.
[^21]: raw/baremetal-readme-2026-11-30.md [synthesis] L1-191 — установка, конфиг, systemd/Caddy, бэкапы и переезд на Docker.
