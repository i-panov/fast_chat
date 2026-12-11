---
title: Decision: SQLite pragmas and pool size
category: Decisions
summary: Почему WAL и synchronous заданы в DSN, транзакции берут write-lock сразу, busy_timeout оставлен драйверу, а пул ограничен четырьмя соединениями.
tags: [decision, sqlite, performance, concurrency, storage]
sources: [raw/backend-store-db-2026-11-30.go]
created: 2026-11-30
updated: 2026-11-30
---

# Decision: SQLite pragmas and pool size

**Status:** implemented.
**Type:** reconstructed из комментариев `backend/store/db.go` (там же замеры).

## Context

Сервер однопроцессный, база — один файл SQLite. При этом запись идёт
параллельно: сообщения, presence, федеративный outbox, ротации сессий.
Дефолтные настройки SQLite и GORM в такой нагрузке дают либо медленные коммиты,
либо «database is locked» на рутинных операциях.

## Decision

**Все прагмы — в DSN.** Драйвер применяет их к каждому соединению пула, а
`PRAGMA` после открытия действует только на уже открытое соединение. Замер на
свежей базе: миграции с прагмой после открытия — 8.36 с, в DSN — 0.21 с.[^1]

**`journal_mode(WAL)`.** Без WAL в DSN миграции шли в rollback-journal, отсюда
разница в десятки раз.[^2]

**`_txlock=immediate`.** Транзакция берёт write-lock при начале. Deferred
транзакция, которая сначала читает, а потом пишет, вынуждена апгрейдиться; под
WAL такой апгрейд не проходит, если другая транзакция уже закоммитила, и падает
с SQLITE_BUSY сразу — busy handler для этого случая не вызывается. А в этом
пакете каждая явная транзакция читает до записи, поэтому без `immediate`
параллельный писатель превращает обычный join, edit или delete в «database is
locked».[^3]

**`synchronous(NORMAL)`.** Коммит перестаёт делать fsync: под WAL NORMAL не
портит базу, а при падении приложения ничего не теряется — WAL уже дошёл до ОС;
цена — потеря последних транзакций при отключении питания. Замер: 67 мс на
коммит против 88 мкс, и именно этот разрыв исчерпывал busy timeout.[^4]

**`busy_timeout` не задаётся.** Драйвер уже ставит 5000 мс на каждое соединение;
зависимость закреплена тестом, который упадёт, если драйвер перестанет это
делать.[^5]

**`foreign_keys(1)` включается заранее.** Схема пока не объявляет `REFERENCES`,
так что это no-op, но гарантирует, что любое ограничение, добавленное позже,
будет действовать на каждом соединении пула.[^6]

**Пул — 4 соединения.** Драйвер чистый Go, каждое соединение — горутина со своим
кэшем стейтментов, поэтому запас не нужен.[^7]

## Consequences

- Рост числа соединений не даёт пропускной способности: узкое место — один
  writer, и настройки это признают.
- `_txlock=immediate` навязывает дисциплину: транзакция, которая читает и
  пишет, должна быть короткой, иначе она держит write-lock.
- `synchronous=NORMAL` — осознанный обмен: последние коммиты могут потеряться
  при отключении питания, но не при падении процесса.
- Явный DSN — единственная точка, где настройки применяются ко всем
  соединениям; DSN с пользовательскими `_pragma` не затирается, а дополняется.

## Evidence

- `raw/backend-store-db-2026-11-30.go` L24-98 — комментарий с замерами и `withPragmas`.
- `raw/backend-store-db-2026-11-30.go` L100-112 — открытие базы и `NowFunc` в UTC.

## Related Concepts

- [[mod-store](pages/mod-store.md)] — слой, в котором эти настройки живут.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — запросы, которые выигрывают от `_txlock` и индексов.

[^1]: raw/backend-store-db-2026-11-30.go §withPragmas L29-36 — "the only place that reaches every connection the pool opens." ... "8.36s with the pragma afterwards versus 0.21s with"
[^2]: raw/backend-store-db-2026-11-30.go §withPragmas L32-34 — "journal_mode(WAL) belongs here rather than in a PRAGMA issued after opening" ... "left every migration running in the rollback journal."
[^3]: raw/backend-store-db-2026-11-30.go §withPragmas L38-44 — "_txlock=immediate makes a transaction take the write lock when it begins." ... "database is locked"
[^4]: raw/backend-store-db-2026-11-30.go §withPragmas L46-52 — "synchronous(NORMAL) stops every commit from fsyncing." ... "67ms per commit with the default FULL versus 88us with NORMAL."
[^5]: raw/backend-store-db-2026-11-30.go §withPragmas L54-56 — "busy_timeout is deliberately absent" ... "TestEveryPooledConnectionCarriesTheBusyTimeout pins that"
[^6]: raw/backend-store-db-2026-11-30.go §withPragmas L58-61 — "foreign_keys is enabled even though the schema declares no REFERENCES yet"
[^7]: raw/backend-store-db-2026-11-30.go §maxOpenConns L24-27 — "The driver is pure Go and" ... "const maxOpenConns = 4"
