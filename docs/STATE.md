# Состояние работ

Единственный файл о том, где сейчас проект и что делать дальше. Новая сессия
(на любом компьютере) поднимается по нему за один ход: здесь состояние, планы,
точки входа и грабли. Историю сессий и отчёты ревью не храним — они отработаны.

- Обновлено: 2026-12-14.
- Ветка: `master`, **всё запушено** (`origin/master` = HEAD).
- Счётчики сборок: `backend/VERSION` = 26, `frontend/VERSION` = 12.
  Оба файла принадлежат pre-commit хуку — руками не править.

## Первый запуск на новом компьютере

```sh
make setup   # core.hooksPath -> .agents/wiki/bin/hooks (гейты вики + бамп версий)
make lint    # golangci-lint + biome + eslint + ruff + mypy
make test    # go test -race + vitest
```

`make setup` обязателен: без него коммит пройдёт без wiki-гейтов и без
автобампа `VERSION`. Проект — Go 1.26 (backend) + React/TS (frontend) + Python
(SDK, плагин, вики-скрипты).

## Что уже сделано (крупными блоками)

Подробности — в вики `.agents/wiki/wiki/index.md` (генерируется:
`python3 .agents/wiki/bin/generate-index.py`). Не пересказывать код в этом файле:
вики — источник правды по архитектуре.

| Блок | Состояние | Страница вики |
|---|---|---|
| Каналы: роли, публичный/приватный режим, ники, инвайты, боты-админы, UI | готово | `mod-channels` |
| E2EE: pairwise-конверты, AAD, бэкап, ротация | готово | `mod-e2ee` |
| Федерация: подписи, catch-up, DLQ, политика пиров, ключи в БД | готово | `mod-federation-policy` |
| Версии сборок и баннер обновления | готово | `mod-build-deploy` |
| Версия клиента и обновление без Ctrl+R | готово | `mod-frontend` |

## Что осталось сделать

Приоритет сверху вниз. Каждый пункт — самодостаточный, с точкой входа.

### 1. Настоящая анонимность автора в каналах (вариант B)

Сейчас v1: подписчик не видит автора в интерфейсе, но `senderKey`/`identityKey`
лежат в payload — посты одного админа можно связать между собой. Для реального
скрытия нужен **ключ канала** (по образцу `GroupCallKey`): подпись постов ключом
канала, анонимный `crypto_box_seal` подписчикам, автор — отдельным конвертом
только админам.

- План и обоснование: `.agents/wiki/wiki/pages/mod-channels-deferred-anonymity.md`
- Точки входа: `frontend/src/e2ee/chat-encrypt.ts`, `backend/model/group_calls.go`
  (как устроен `GroupCallKey`), `backend/service/channels.go`.
- Важно: решать до того, как в каналах накопятся посты, иначе старые останутся с
  видимым автором.

### 2. Федерация каналов

`@handle@domain`, подписка на удалённый канал. В v1 каналы только локальные.
Точка входа: `backend/service/federation_catchup.go`, `backend/federation/`.

### 3. Масштаб каналов: счётчик просмотров вместо `readBy`

`message_read_statuses` хранит строку на каждого читателя; при лимите 500 это
терпимо, для тысяч нужен счётчик. Точка входа: `backend/store/read_statuses.go`,
`backend/service/sync.go` (`readUpdates`).

### 4. Резервирование старого ника при переименовании канала

Сейчас старый ник освобождается сразу. Нужна политика (например, держать N дней)
и поле `reserved_at`. Точка входа: `backend/service/channels.go`
(`validateChannelHandle`), `backend/model/types.go`.

### 5. Зеркалирование CodeQL в CI

Локальные скрипты `scripts/codeql-*.sh` есть, в CI не гоняются. Решить: добавить
job или признать ненужным.

## Правила работы

- `AGENTS.md` — обязателен к прочтению: режим только-чтения, запрет коммитов без
  разрешения, порядок исправления замечаний ревью, границы хода.
- Вики обновляется вместе с кодом (`wiki-update`), страница модуля — через
  `wiki-ingest`.
- Миграции: следующая свободная — `00020`. Нумеруются монотонно, `LatestVersion`
  в `backend/store/migrations/migrations.go` поднимается вместе с файлом.
- Проверки перед коммитом: `make lint`, `make test`, а перед ревью — ещё
  `make frontend:e2e`.

## Грабли окружения

- Go локально может быть старше/младше `go.mod` — команды запускать с
  `GOTOOLCHAIN=auto`, иначе сборка падает на версии.
- `make lint` иногда падает на устаревших `node_modules` (biome в `package-lock`
  новее установленного) → `npm install --no-audit --no-fund` в `frontend/` и
  `sdk/typescript/`.
- Frontend-тесты на некоторых версиях Node падают в jsdom без `localStorage`;
  CI гоняет на Node 24.
- Допустимое предупреждение линтера: `react-hooks/set-state-in-effect` —
  осознанно оставлено, задокументировано в `frontend/eslint.config.mjs`.
- Известный предсуществующий долг: `errcheck` в `backend/transport/files.go`
  (`errors.AsType`), файл не трогали.

## Где что лежит

| Что | Где |
|---|---|
| Вики (архитектура, решения, модули) | `.agents/wiki/wiki/pages/`, оглавление — `index.md` |
| Схема вики и правила цитирования | `.agents/wiki/SCHEMA.md` |
| Пользовательская документация | `docs/` (`COMPARISON*`, `DEPLOY.ru.md`, `sdk-conformance.md`) |
| Скриншоты для README | `docs/assets/screenshots/` |
| Правила для агентов | `AGENTS.md` |
| Планка проверок | `Makefile` (`lint`, `test`, `frontend:e2e`) |

Вне git и не восстанавливаются из репозитория: `docs/superpowers/` и
`docs/reviews/` (артефакты агентских скиллов, в `.gitignore`).
