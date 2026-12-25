---
title: Overview
tags: [overview, synthesis]
sources: [raw/readme-2026-11-30.md, raw/session-state-2026-11-30.md]
updated: 2026-12-25
---

# fast_chat — Overview

> Evolving synthesis of everything in the wiki. Updated by wiki-ingest when sources shift the understanding.

## Current Understanding

Fast Chat — федеративный мессенджер «как email»: идентичность пользователя включает
домен (`nick:domain`), клиент всегда говорит со своим сервером, а серверы
обмениваются подписанными запросами. Такой дизайн позволяет двум серверам
обслуживать один чат, не отдавая клиенту чужой сервер.

Бэкенд — один Go-процесс со слоями `transport` / `service` / `store`; HTTP-слой
(Huma) не протекает в бизнес-логику, а реалтайм идёт через SSE-хаб. Федерация
держится на durable-очереди в SQLite: исходящие операции ретраятся, порядок
операций одного соседа сохраняется, а догоняющий `sync` закрывает пропуски во
время недоступности. Границы доверия при этом консервативны: пир не может править
или удалять сообщения локальных пользователей, а повторные запросы отсекаются
парой «подпись + nonce».

Шифрование — клиентское и опирается на один мастер-ключ аккаунта (X25519 +
Ed25519). Сервер хранит конверты, публичные ключи и бэкап, но не может открыть ни
сообщение, ни обёртку бэкапа. Версии монотонны: откат ключа или запись бэкапа
отставшим устройством получают 409. Цена решения — критическая важность бэкапа и
жёсткий разрыв совместимости при переходе на v3.

Клиент — PWA с офлайн-очередью (IndexedDB на аккаунт, outbox, в том числе
фоновый через Service Worker, дельта-синк с tombstone'ами, Web Push) и нативный
Android-клиент на React Native (SQLite offline-first, Unified Push/ntfy,
SQLite/SecureStore/JSI-адаптеры и те же shared-порты). Конфликты решаются в
пользу серверного удаления: tombstone снимает локальные операции, а
`unauthorized` не считается провалом.

Поверх мессенджера живут две подсистемы, не описанные в README: боты (root-бот,
bot-чаты 1-1, Bot API, presence, федеративные бот-чаты) и админка (флаги
`is_admin`/`banned`, audit log в транзакции, бан с отзывом сессий, push, device
keys и закрытием SSE).

## Open Questions

- Боты не могут быть участниками групп по решению (у группового бота нет
  `bot_chats`, он не читает группу и лишь открывает доступ к файлам). Но проверка
  смотрит только на локального бота: для удалённого участника тип не запрашивается
  — нужно ли явно запретить и это?
- Открытые продуктовые приоритеты (2026-12-25): Telegram-подобные inline-кнопки
  ботов, окно информации о чате, личные отображаемые имена, @упоминания,
  screen sharing, рефакторинг SQLite/store и inline-клавиатуры/геолокация в
  федеративных бот-чатах; подробности — в `docs/STATE.md`.
- Union STUN/TURN работает только у callee: caller создаёт
  `RTCPeerConnection` до получения конфига собеседника. Готовы ли менять порядок
  на клиенте, чтобы union был с обеих сторон?
- Общего лимита участников группы в коде нет: только 1000 на запрос и 60 рун в
  названии. Нужен ли общий кап — каждый участник стоит lookup'а и проверки
  блокировки при каждом обогащении чата?
- Миграция `fastchat_bot:domain` выполняется один раз и необратима — есть ли
  rollback-план, если она упадёт посередине?

## Key Entities / Concepts

- [[mod-backend](pages/mod-backend.md)] — Go-сервер: слои, SSE-хаб, федерация, push.
- [[mod-frontend](pages/mod-frontend.md)] — React-PWA: IndexedDB, outbox, локализация, клиентские фичи.
- [[mod-e2ee](pages/mod-e2ee.md)] — E2EE v3: мастер-ключ, конверты, AAD, бэкап, версионность, лок.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — сервер-серверный контракт: подписи, nonce, доставка, группы, звонки.
- [[dec-account-master-key](pages/dec-account-master-key.md)] — решение «ключ на аккаунт» и его последствия.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — путь от офлайн-отправки до сходимости.
- [[mod-bots](pages/mod-bots.md)] — бот-платформа: root-бот, bot-чаты, presence.
- [[api-bot-api](pages/api-bot-api.md)] — контракт Bot API: 21 операция (6 management + 15 методов `/api/bot-api/*`), payload, коды ошибок.
- [[dec-bot-api-invariants](pages/dec-bot-api-invariants.md)] — один поллер, клиентский `id`, «песочница» для файлов.
- [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)] — бот как пользовательская строка, хеш токена, квота и резерв имён.
- [[flow-bot-message](pages/flow-bot-message.md)] — путь сообщения бота: update → long-poll → отправка → SSE/push/федерация.
- [[api-rest-conventions](pages/api-rest-conventions.md)] — конвенции `/api/*`: ошибки, схемы auth, пагинация, лимиты, SSE.
- [[flow-request-auth](pages/flow-request-auth.md)] — как запрос проходит middleware до обработчика.
- [[mod-store](pages/mod-store.md)] — SQLite: DSN-прагмы, миграции и починки, индексы, in-memory presence.
- [[dec-sqlite-pragmas](pages/dec-sqlite-pragmas.md)] — WAL/immediate/NORMAL и пул из четырёх соединений с замерами.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — keyset-страницы дельты, отдельные списки тредов и tombstone'ов.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — реестр SSE-потоков, индексы по пользователю/сессии, капы и эвикция.
- [[mod-reactions](pages/mod-reactions.md)] — реакции: LWW по времени, tombstone'ы, дельта для федерации и `/api/sync`.
- [[mod-read-status](pages/mod-read-status.md)] — delivered/read, приоритет read, отчёты отправителю и дельта `readUpdates`.
- [[mod-chat-domain](pages/mod-chat-domain.md)] — чаты: приватные, группы, членство, presence при блокировке, репликация.
- [[dec-bots-are-1-1-only](pages/dec-bots-are-1-1-only.md)] — почему бот не может быть в группе и что осталось непроверенным.
- [[mod-e2ee-crypto](pages/mod-e2ee-crypto.md)] — конверты, sender-binding, XChaCha20-контейнер сообщения.
- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — мета-ключи IDB, Web Locks, состояния бэкапа, локальный PIN.
- [[mod-call-registry](pages/mod-call-registry.md)] — состояния, таймеры, кэпы сигналинга и тени федеративных звонков.
- [[mod-group-calls](pages/mod-group-calls.md)] — E2EE групповые звонки на LiveKit: owner-hosted комната, карточка, конверты ключа, webhook/reconcile и федеративные участники.
- [[flow-call-setup](pages/flow-call-setup.md)] — путь звонка: ringing, accept, ICE/TURN, завершение, федеративные 1-1 и групповые ветки.
- [[mod-sdk](pages/mod-sdk.md)] — официальные TypeScript/Python SDK для авторов ботов.
- [[mod-build-deploy](pages/mod-build-deploy.md)] — сборка, CI-матрица, e2e, Docker, bare metal и production-конфиг.
- [[flow-message-send](pages/flow-message-send.md)] — отправка, правка и удаление сообщения с лимитами и окнами.
- [[mod-admin](pages/mod-admin.md)] — админка, audit log и семантика бана.
- [[mod-client-storage](pages/mod-client-storage.md)] — IndexedDB, кэш расшифрованных файлов, фоновый outbox.
- [[dec-offline-conflict-resolution](pages/dec-offline-conflict-resolution.md)] — почему tombstone сильнее очереди.
