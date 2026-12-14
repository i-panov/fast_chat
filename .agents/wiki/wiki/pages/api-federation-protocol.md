---
title: Federation protocol (server-to-server)
category: APIs
summary: Контракт между серверами: идентичность nick:domain, подписанные запросы с nonce, durable outbox, catch-up sync, репликация групп и федеративные 1-1 и групповые звонки на protocol v3.
tags: [api, federation, server-to-server, rsa, group-calls]
sources: [raw/readme-2026-11-30.md, backend/service/group_calls_federated.go, backend/transport/federated_group_calls.go, raw/backend-service-channel-federation-2026-12-14.go]
created: 2026-11-30
updated: 2026-12-14
---

# Federation protocol (server-to-server)

## Description

Федерация устроена «как email»: пользователь регистрируется как
`alice:localhost:8080`, и домен дописывается автоматически при регистрации.[^1]
Клиент всегда общается только со своим сервером; сервер дублирует действия на
удалённый сервер по HTTP — создание чата, отправку, редактирование и удаление
сообщений.[^2] Поиск удалённого пользователя (`bob:other.com`) тоже идёт через
свой сервер: тот проксирует запрос на `other.com`.[^3]

Эндпоинты `/api/federated/*` предназначены только для сервер-серверного обмена,
подписываются RSA-SHA256 и ограничивают тело запроса 1 МиБ.[^4]

## Request contract

Подписанный запрос несёт четыре заголовка подписи:[^5]

| Заголовок | Значение |
|---|---|
| `X-Federation-Server` | Домен отправителя (он же идентичность в федерации) |
| `X-Federation-Timestamp` | Время запроса, окно 5 минут |
| `X-Federation-Nonce` | Случайное значение запроса |
| `X-Federation-Signature` | Подпись RSA-SHA256 над `server`, `method`, `uri`, `body`, `timestamp`, `nonce` (через `\|`) |

Nonce существует потому, что без него два одинаковых запроса в одну секунду
получили бы одну подпись и второй был бы отброшен как повтор; подпись покрывает
nonce, поэтому подменить его после отправки нельзя, а повтор отбрасывается по паре
«подпись + отправитель».[^6]

## Versioning

Пятый обязательный заголовок — версия протокола: `X-Federation-Protocol`
(текущая версия 3), а `/.well-known/fast-chat` публикует `protocolVersions`.
Запрос без заголовка считается v1 и отклоняется. Переговоров о версии нет: обе
стороны должны говорить protocol v3, иначе получают явный отказ, а пир,
оставшийся на v2, — `ErrNoCommonProtocol`; отдельного окна совместимости нет.[^7][^8]
Плата за это — окно неработающей федерации во время rolling-апгрейда: v3 добавил
маршруты федеративных групповых звонков, и старый пир не смог бы их обслужить.[^9][^19]

## Delivery

Исходящие операции складываются в очередь в базе и отправляются воркером с
повторами и экспоненциальной задержкой, пока сосед их не примет.[^10] Порядок
операций одного соседа сохраняется: неудачная операция блокирует очередь этого
соседа, чтобы сообщение не пришло раньше чата, к которому относится.[^11] Отказ,
который повторится (4xx, кроме отказа по подписи, таймаута и лимита частоты),
снимает операцию с громким логом; сетевые ошибки, 5xx и отказ по подписи
ретраятся, но после 50 попыток операция тоже снимается. **404 — отдельный
случай:** он обычно значит, что ресурса у соседа не будет никогда (сообщение
удалено до того, как сервер-участник вступил, эндпоинт старого пира), поэтому
на 404 даётся 5 попыток (их задержки — 75 с, больше двух раундов catch-up по
30 с), а не 50; непарсящийся URL — permanent сразу. Снятые операции попадают в
durable dead-letter таблицу (ретенция — новейшие 1000) и могут быть возвращены в
очередь администратором через `POST /api/admin/federation/dead-letters/{id}/replay`
— с записью в audit log.[^12][^22]

Догоняющая синхронизация (`GET /api/federated/sync`) забирает у соседей дельту,
поэтому сообщение, написанное во время недоступности соседа, всё равно доедет;
сосед также авторитетен по составу участников чата. Если выборка общих чатов
падает, `/sync` отвечает ошибкой, а не пустой дельтой: пустая дельта увела бы
курсор соседа вперёд и потеряла все изменения между.[^13][^23]

## Identifiers and paths

Идентификаторы, которые выбирает клиент (id сообщения, треда, чата у пира),
проверяются на входе: только `[A-Za-z0-9._-]`, ≤128 байт, не `.`/`..`
(`internal/ids.ValidOpaqueID`). Причина — path injection: id едет сегментом пути,
и `V?x` при конкатенации превращался на пиру в удаление чужого сообщения `V`.
Все федеративные URL строятся через `federation.Path`/`ChatMessagesPath`/
`MessagePath`, которые экранируют каждый сегмент; AST-тест запрещает ручную
склейку литерала `/api/federated/`. Невалидный id от пира — permanent-ошибка, а
не вечный ретрай.[^24]

Отчёт о чате из catch-up — тоже недоверенный вход. При создании реплики тип может
быть только `private` (ровно по одному участнику с каждой стороны) или `group`
(владелец — участник, и он на сервере-отправителе или локальном), участники —
валидные user id. Иначе поддельная дельта создавала чат `type="self"` с локальным
владельцем и участниками-призраками. Обновление уже известного чата сохраняет
авторитет пира по составу, как раньше.[^25]

Правки тоже догоняются: в ответе `/sync` есть список `edits` (по partial index
`messages(edited_at, …)`), получатель применяет его после страницы сообщений.
`edited_at` — мгновение источника (по нему отбрасывается устаревший replay),
`updated_at` строки ставится в момент применения, иначе правка, приехавшая позже,
осталась бы позади курсора клиентов. Чужой автор и неизвестное сообщение
пропускаются, не задерживая курсор.[^26]

## Payload, groups, calls

E2EE-payload v3 пересылается как opaque шифротекст: сервер-получатель его не
расшифровывает. Публичный ключ, identity и версия участника проксируются через
`GET /api/federated/users/{userId}/public-key`, поэтому TOFU-пиннинг работает и
для удалённых участников.[^14]

Федеративные группы поддерживаются в базовом виде: группа создаётся на сервере
владельца, реплика уходит через `POST /api/federated/groups`, участники хранят
копию с `RemoteServer = домен владельца`, а вложения забираются подписанным
`GET /api/federated/files/{fileId}`.[^15] Это противоречит более раннему
утверждению раздела «Чаты» о том, что федеративные группы для MVP не
поддерживаются.[^16]

Звонки между серверами тоже федеративны: владельцем звонка 1-1 выступает сервер
звонящего, сервер callee держит эфемерную тень и пересылает сигналинг
владельцу.[^17]

## Federated group calls

Групповой звонок хостит сервер-владелец чата, а не сервер участника: только
владелец держит комнату LiveKit, выдаёт JWT и хранит историю конвертов ключа.
Сервер-участник (реплика) SFU не запускает, а проксирует join/read и раздаёт
локальным участникам события и версии ключа. Признак реплики — строка
`group_calls` с непустым `OwnerServer`; её `ParticipantIDs` — последний снимок
SFU, сохранённый владельцем, поэтому чтение и busy-check реплики не ходят в
чужой SFU. Отсутствие активного звонка в catch-up завершает реплику с причиной
`replica_stale`; опоздавший `started` не заменяет более новый звонок.[^20]

| Маршрут | Направление | Правила |
|---|---|---|
| `POST /api/federated/groups/{chatId}/call/join` | сервер участника → владельцу | чат — локальная группа владельца; `userId` принадлежит подписанту; членство; бот отклоняется; лимит 16 |
| `GET /api/federated/groups/{chatId}/call?userId=` | сервер участника → владельцу | owned-группа и членство; отдаёт активный звонок или `null` |
| `POST /api/federated/groups/{chatId}/call/events` | владелец → реплике | чат — реплика именно этого пира; id звонка, чат и стартер валидны; `started` несёт карточку |
| `POST /api/federated/group-calls/{callId}/key-event` | владелец → реплике | чат — реплика этого пира, звонок активен; реплика раздаёт `group_call_key` своим членам |
| `GET /api/federated/group-calls/{callId}/key?userId=` | сервер участника → владельцу | `userId` принадлежит подписанту и состоит в чате владельца; возвращает последнюю версию |
| `PUT /api/federated/group-calls/{callId}/key` | сервер участника → владельцу | то же; публикует версию, владелец рассылает её репликам |

Владелец не принимает join для чата-реплики и не даёт чужому серверу выдать
токен для своей комнаты. Реплика не хранит ключи: локальный `PutGroupCallKey` и
`LatestGroupCallKey` идут на владельца, а принятую версию владелец пересылает
обратно событием `key-event`. Событие `started` и `ended` идут durable-outbox,
`updated` (смена состава) — эфемерно с коротким таймаутом: потеря обновления
исправляется следующим webhook или catch-up, а очередь не забивается.[^21]

## Channels federation

Каналы федеративны по модели групп: владелец канала — его сервер, остальные
серверы держат реплики только для своих подписчиков. Публичный handle
резолвится как `name@domain`: сервер подписчика запрашивает
`GET /api/federated/channels/by-handle/{handle}` у владельца, подписка идёт через
`POST /api/federated/channels/subscribe` (владелец добавляет `userId`, проверив
его домен, и возвращает снимок канала). Реплика создаётся/обновляется через
`POST /api/federated/groups` с `type=channel` и метаданными
(`description`/`encryptionMode`/`username`); посты, правки, реакции и удаления
идут существующими маршрутами чатов, а профиль — `PATCH /api/federated/groups/{id}`.
Подписчикам реплики автор по-прежнему не раскрывается.[^27]

## Endpoint surface

Полный список сервер-серверных маршрутов — поиск/ключи, чаты и сообщения (включая
треды), файлы, typing, звонки 1-1 (`invite`, `accept`, `reject`, `hangup`, `ice`,
`ended`), федеративные групповые звонки (join, read, events, key-event,
get/put key), синхронизация и `/.well-known/fast-chat` — читается как единый
контракт.[^18]

## Appearances in Sources

- `raw/readme-2026-11-30.md` §Федерация L43-81 — идентичность, заголовки, версии, доставка.
- `raw/readme-2026-11-30.md` §Федеративные эндпоинты L258-278 — список маршрутов.
- `raw/readme-2026-11-30.md` §Федеративные группы L532-542 — репликация групп.
- `backend/transport/federated_group_calls.go` — маршруты федеративных групповых звонков.
- `backend/federation/path.go`, `backend/internal/ids/validate.go` — экранирование путей и правила id.
- `backend/service/group_calls_federated.go` — прокси join/read, события, ключи и реплики.

## Related Concepts

- [[api-rest-conventions](pages/api-rest-conventions.md)] — общие конвенции ошибок и безопасности, включая федеративную проверку.
- [[flow-request-auth](pages/flow-request-auth.md)] — как именно проверяется подписанный запрос.
- [[api-rest-conventions](pages/api-rest-conventions.md)] — общие конвенции ошибок и безопасности, включая федеративную проверку.
- [[flow-request-auth](pages/flow-request-auth.md)] — как именно проверяется подписанный запрос.
- [[mod-backend](pages/mod-backend.md)] — реализация (`federation` + `service`).
- [[dec-account-master-key](pages/dec-account-master-key.md)] — почему сервер-получатель не может прочитать payload.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — клиентская половина догоняющей синхронизации.

[^1]: raw/readme-2026-11-30.md §Федерация L45 — "Пользователь регистрируется как `alice:localhost:8080`. Сервер автоматически дописывает домен при регистрации."
[^2]: raw/readme-2026-11-30.md §Федерация L49 — "клиент всегда общается со своим сервером. Сервер дублирует действия на удалённый сервер по HTTP"
[^3]: raw/readme-2026-11-30.md §Федерация L47 — "ввести `bob:other.com` в строку поиска — запрос уходит на свой сервер, тот проксирует на `other.com`."
[^4]: raw/readme-2026-11-30.md §Федерация L51 — "**Федеративные эндпоинты** (`/api/federated/*`) — только сервер-сервер, с подписью RSA-SHA256; тело ограничено 1 МиБ."
[^5]: raw/readme-2026-11-30.md §Федерация [synthesis] L53-58 — таблица из четырёх заголовков подписи
[^6]: raw/readme-2026-11-30.md §Федерация L57-61 — "Случайное значение запроса: без него два одинаковых запроса в одну секунду получили бы одну подпись" ... "повтор запроса отбрасывается по паре «подпись + отправитель»."
[^7]: backend/federation/federation.go §CurrentProtocolVersion L52-55; §WellKnownHandler L383 — версия 3 и публикация `protocolVersions`; §negotiate L425-437 — пир без общей версии получает `ErrNoCommonProtocol` — "no common federation protocol".
[^8]: backend/federation/federation.go §negotiate L432-437 — поддержан только `CurrentProtocolVersion`; raw/readme-2026-11-30.md §Федерация L77-79 — прежняя версия 2 и отказ без окна совместимости.
[^9]: raw/readme-2026-11-30.md §Федерация L64-66 — "при rolling-апгрейде федерация заработает только после обновления обеих сторон. Переговоров о версии нет"
[^10]: raw/readme-2026-11-30.md §Федерация L69 — "они складываются в очередь в базе и отправляются воркером с повторами (экспоненциальная задержка), пока сосед их не примет."
[^11]: raw/readme-2026-11-30.md §Федерация L69 — "Порядок операций одного соседа сохраняется: неудачная операция блокирует очередь соседа, иначе сообщение пришло бы раньше чата, к которому оно относится."
[^12]: raw/readme-2026-11-30.md §Федерация L69 — "Отказ, который повторится (4xx, кроме отказа по подписи, таймаута и лимита частоты), операцию снимает с громким логом" ... "после 50 попыток операция тоже снимается с громким логом."
[^13]: raw/readme-2026-11-30.md §Федерация L69 — "сервер периодически забирает у соседей дельту (`GET /api/federated/sync`) и применяет её" ... "Сосед также авторитетен по составу участников чата"
[^14]: raw/readme-2026-11-30.md §Федерация L71-75 — "E2EE-payload v3 пересылается как opaque шифротекст" ... "TOFU-пиннинг identity работает и для удалённых участников."
[^15]: raw/readme-2026-11-30.md §Федеративные группы L534-540 — "Группа создаётся на сервере владельца и может включать пользователей других серверов." ... "байты забираются через подписанный `GET /api/federated/files/{fileId}`"
[^16]: raw/readme-2026-11-30.md §Чаты L90 — "Все участники должны быть зарегистрированы на одном сервере (федеративные группы для MVP не поддерживаются)."
[^17]: raw/readme-2026-11-30.md §Звонки L411-412 — "Федеративный звонок ведёт сервер звонящего (владелец); сервер callee держит эфемерную тень и пересылает сигналинг владельцу."
[^18]: raw/readme-2026-11-30.md §Федеративные эндпоинты [synthesis] L258-278 — таблица маршрутов `/api/federated/*` и `/.well-known/fast-chat`
[^19]: backend/federation/federation.go §CurrentProtocolVersion L52-55 — "Version 3 adds federated group calls; a peer that does not speak it is refused explicitly instead of receiving a route it cannot serve."
[^20]: backend/service/group_calls_federated.go §applyFederatedChatGroupCall L24-94 — реплика из catch-up, `replica_stale`, замена звонка и отказ от опоздавшего `started`; backend/service/group_calls.go §groupCallIsReplica L120-127 и §userInGroupCallExcept L275-340 — чтение и busy по `ParticipantIDs`.
[^21]: backend/transport/federated_group_calls.go §registerFederatedGroupCalls L19-170 — маршруты и проверки; backend/service/group_calls_federated.go §JoinFederatedGroupCall/joinFederatedGroupCall L146-204, §ApplyFederatedGroupCallEvent L488-524, §federateGroupCallEvent L399-449, §ApplyFederatedGroupCallKeyEvent L720-748, §putFederatedGroupCallKey/getFederatedGroupCallKey L750-791.

[^22]: backend/federation/outbox.go §outboxAttemptLimit/outboxMissingAttempts L24-100 — "A 404 now gets outboxMissingAttempts (5) attempts" ... "more than two rounds of the peer's catch-up"; backend/store/federation.go §AddFederationDeadLetter; backend/transport/admin.go §admin-replay-federation-dead-letter.
[^23]: backend/service/federation.go §SyncFederated L739-745 — ошибка выборки общих чатов возвращается вызывающему; backend/store/chats.go §GetFederatedChatIDs — "A storage failure is returned, not folded into an empty list".
[^24]: backend/internal/ids/validate.go §ValidOpaqueID L10-28; backend/federation/path.go §Path; backend/federation/path_test.go §TestNoHandBuiltPaths.
[^25]: backend/service/federation.go §validFederatedChatReport — "The shape rules apply when the replica is created".
[^26]: backend/service/federation.go §FederatedEditDTO/SyncFederated; backend/service/federation_catchup.go §applyFederatedEdit; backend/store/sync.go §EditedMessagesSince; migration 00012.
[^27]: raw/backend-service-channel-federation-2026-12-14.go §FederatedChannelCard L109-120, §SubscribeFederatedChannel L123-153, §CreateFederatedChannel L156-248, §GetChannelByHandle L326-385, §SubscribeChannelByHandle L388-435; raw/backend-transport-federated-channels-2026-12-14.go §registerFederatedChannels L14-55.
