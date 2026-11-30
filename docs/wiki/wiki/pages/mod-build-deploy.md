---
title: Build, CI and deployment
category: Modules
summary: Модель сборки и эксплуатации — Makefile с порт-производными путями, CI-матрица по таймзонам, e2e на двух браузерах и федеративный стенд.
tags: [module, build, ci, deployment, ops]
sources: [raw/Makefile-2026-11-30.mk, raw/ci-2026-11-30.yml, raw/prod-yaml-example-2026-11-30.yaml]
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

Четыре независимых набора:

- **backend** — матрица `UTC`, `America/New_York`, `Asia/Tokyo`, Go 1.26.10; линт
  ставится из исходников и запускается только в UTC-ветке.[^7]
- **frontend** — Node 24 (совпадает с деплоем; на Node 22 ломается jsdom
  Blob/Response interop), `tsc --noEmit`, biome+eslint, vitest, аудит
  production-зависимостей и knip.[^8]
- **e2e** — Playwright сам поднимает бэкенд и dev-сервер, проверяет звонки в двух
  настоящих браузерах, затем федеративный стенд с двумя бэкендами и двумя
  dev-серверами; артефакты падения хранятся 7 дней.[^9]
- **sdk** — TypeScript на Node 26 и Python через `uv sync --frozen`.[^10]

В CI намеренно ставятся и зависимости SDK: e2e-спеки импортируют
`sdk/typescript/src` напрямую, поэтому без его `node_modules` dev-сервер не
поднимется.[^11]

## Production config

`config/prod.yaml.example` задаёт то, что нельзя вывести автоматически:
`server.host` (bind), `server.public_domain` (иначе в никах окажется `0.0.0.0`),
`server.static_dir` (по умолчанию `../frontend/dist`), путь SQLite, CORS,
схему федерации и таймауты.[^12] Секреты TURN и VAPID живут в отдельных файлах,
а не в этом примере.

## Appearances in Sources

- `raw/Makefile-2026-11-30.mk` L1-100 — порт-производные пути и цели.
- `raw/ci-2026-11-30.yml` L9-180 — джобы и их условия.
- `raw/prod-yaml-example-2026-11-30.yaml` — параметры production-конфига.

## Related Concepts

- [[mod-backend](pages/mod-backend.md)] — что именно собирается и запускается.
- [[flow-call-setup](pages/flow-call-setup.md)] — звонки, которые проверяет e2e-набор.
- [[mod-sdk](pages/mod-sdk.md)] — SDK, чьи тесты идут отдельным джобом.

[^1]: raw/Makefile-2026-11-30.mk L39-178 — "lint:" ... "build: build\:frontend build\:backend"
[^2]: raw/Makefile-2026-11-30.mk L9 — "Пути инстанса выводятся из его порта"
[^3]: raw/Makefile-2026-11-30.mk L31-37 — "FASTCHAT_HOST=$(SERVER_HOST)" ... "go run . --config=../config/dev.yaml"
[^4]: raw/Makefile-2026-11-30.mk L2-3 — "SERVER_HOST — адрес бинда, а не публичный домен." и "если пусто, домен = SERVER_HOST:BACKEND_PORT."
[^5]: raw/Makefile-2026-11-30.mk L52-53 — "Таймзона для тестов." ... "на TZ=UTC набор проходит"
[^6]: raw/Makefile-2026-11-30.mk L54-56 — "Имя TEST_TZ, а не TZ" ... "make backend:test TEST_TZ=Asia/Tokyo"
[^7]: raw/ci-2026-11-30.yml L11-47 — "Backend (Go, TZ=${{ matrix.tz }})" ... "TEST_TZ: ${{ matrix.tz }}"
[^8]: raw/ci-2026-11-30.yml L50-99 — "Frontend (Node)" ... "continue-on-error: true"
[^9]: raw/ci-2026-11-30.yml L104-157 — "End-to-end (calls)" ... "retention-days: 7"
[^10]: raw/ci-2026-11-30.yml L160-179 — "SDKs (TypeScript, Python)" ... "uv run python -m unittest discover -s tests -v"
[^11]: raw/ci-2026-11-30.yml L71-73 — "e2e/bots.e2e.ts imports sdk/typescript/src directly" ... "must" ... "exist here too."
[^12]: raw/prod-yaml-example-2026-11-30.yaml L14-24 — "server:" ... "public_domain"
