---
title: Call registry
category: Modules
summary: In-memory реестр звонков — состояния ringing/active/ended, таймауты и grace, кэпы сигналинга, единый отчёт о завершении, ephemeral-тени федеративных 1-1 и persisted-реплики федеративных групповых звонков.
tags: [module, calls, webrtc, state-machine, federation]
sources: [raw/calls-calls-2026-11-30.go, raw/calls-federated-2026-11-30.go, backend/service/group_calls_federated.go]
created: 2026-11-30
updated: 2026-12-06
---

# Call registry

## Description

Пакет `calls` хранит состояние звонков **в памяти** и ничего не знает про HTTP и
БД: правила живут в сервисном слое, транспорт только отображает HTTP в
сервис.[^1] Реестр — единственное место, которое меняет состояние и отчитывается
о завершении.[^2]

## States and timers

| Состояние | Что значит | Время |
|---|---|---|
| `ringing` | ждём ответа callee | 45 секунд, затем `timeout` |
| `active` | соединение установлено | жёсткий предел 4 часа |
| `ended` | звонок завершён | хранится 10 минут, чтобы вернувшийся клиент узнал финал |

Дополнительно есть `OfflineGrace` — минута: короткий разрыв сети не завершает
звонок, потому что медиа идёт напрямую и клиент переподключится, а исчезнувший
навсегда клиент не должен держать звонок до 4-часового предела.[^3]

Причины завершения: `hangup` и `peer-left` приходят от клиента, `rejected` и
`timeout` ставит сервер; из тела запроса принимается только `peer-left`.[^4]

## Signaling caps

SDP и ICE-кандидаты складываются в реестр и разлетаются по SSE-каналам с буфером
128, поэтому один клиент с мегабайтами раздул бы каждую рассылку. Кэпы: 32 КиБ
на offer, 32 КиБ на answer, 16 КиБ на ICE-кандидата; пустой answer отклоняется
как некорректный, чтобы звонок не стал `active` без SDP для вызывающего.[^5]

## Concurrency model

Все операции, меняющие состояние, идут под одним мьютексом, поэтому проверка
«занят» и изменение не могут перемешаться.[^6] Наружу реестр отдаёт копию
звонка, а не указатель: вызывающие читают поля без лока, а реестр пишет под
ним.[^7]

## One end, one report

Любое завершение — сервис, таймер ringing-окна, sweep или shutdown — проходит
через один `end`, который возвращает «я действительно завершил» и вызывает
`onEnded` вне лока. Поэтому у звонка ровно одно событие о конце, кто бы его ни
завершил первым.[^8] Таймер окна ответа использует `endRingingCall` с флагом
«только если ещё ringing»: принятый в последний момент звонок не будет завершён
как timeout.[^9]

`Sweep` добивает просроченные ringing, завершает active при исчезнувшем
участнике или по жёсткому пределу и забывает ended старше TTL.[^10]

## Busy semantics

`CreateCall` различает занятость сторон: `ErrBusyCaller` и `ErrBusyCallee`
называют роль, потому что пользователь не может быть занят в обеих ролях
одновременно и клиент должен отличать свой звонок от чужого.[^11]

## Cross-transport exclusivity

Прямой и групповой звонок взаимоисключающие: одно устройство не должно держать
две медиасессии. `Service.StartCall` проверяет через SFU, не сидит ли вызывающий
или локальный callee в активной групповой комнате, и отвечает теми же
`ErrBusyCaller`/`ErrBusyCallee`; `AcceptCall` повторяет проверку для входящего,
который начали звонить до вступления в группу. В обратную сторону
`JoinGroupCall` смотрит в реестр 1-1 (`Current`, только не-`ended`) и отказывает
с `busy-caller`. Проверки прямого реестра и групповых комнат сведены в единый
предикат `Service.mediaBusy` (`backend/service/call_busy.go`): не-ended
direct-звонок (локальный или федеративная тень через `CurrentCall`) или любой
живой групповой звонок, кроме rejoin'а в текущий чат (`exceptChatID`). Коды
сторон не менялись; Accept-проверки сознательно остались group-only —
собственный ringing-звонок через `mediaBusy` давал бы self-busy на каждый
Accept. Проверка читает живые комнаты через admin API, а не отдельную
копию членства: источник правды о присутствии — SFU. Недоступный SFU не
блокирует прямой звонок. Источник: `backend/service/calls.go`,
`backend/service/group_calls.go`.

Для федеративной группы источник правды другой: реплика не владеет комнатой и
не может спросить чужой SFU. `userInGroupCall` читает её сохранённый
`ParticipantIDs` (последний снимок владельца) и дополнительно проверяет
членство в локальной копии чата; owned-звонок по-прежнему резолвится через SFU.
`JoinGroupCall` исключает текущий чат из проверки, чтобы повторный join был
идемпотентным. Поэтому взаимоисключение работает и для пользователя, сидящего в
чужой группе, но с точностью до последнего события или 30-секундного
catch-up.[^13]

## Signaling rate limit

Сигналинг 1-1 (`POST /api/calls` и `/accept`, `/reject`, `/hangup`, `/ice`)
идёт через отдельный `CallSignal` лимитер в `transport.RateLimiters`. Ключ
бюджета — hash bearer-токена, а не IP: несколько устройств за одним NAT не
делят один бюджет; без токена остаётся IP. ICE-кандидат — это запись в SSE
собеседника, поэтому поток ограничен, но достаточно широк (120/мин), чтобы
trickle ICE не упирался в лимит. Источник:
`backend/transport/transport.go`, `backend/main.go`.

## Error codes

Один список кодов, которые видит клиент. HTTP-статус и код вместе решают, что
показать: 409 без кода — занятость, 409 `busy-caller` — занят сам пользователь,
403 `federation-unavailable` — звонок на другой сервер.

| Код | HTTP | Значение |
|---|---|---|
| `busy-caller` | 409 | на устройстве уже идёт звонок |
| `busy-callee` | 409 | занят собеседник |
| `federation-unavailable` | 403 | федеративный звонок недоступен |
| `not-participant` | 403 | пользователь не состоит в чате или звонке |
| `group-call-full` | 409 | в комнате уже максимум участников |
| `group-call-has-bot` | 403 | в группе есть бот, звонок недоступен |
| `group-call-not-federated` | 503 | владелец чата не умеет федеративные групповые звонки |
| `group-call-not-group` | 400 | звонок запрошен не для группового чата |
| `group-call-unavailable` | 503 | SFU не настроен, недоступен или владелец не ответил |
| `group-call-ended` | 409 | звонок уже завершён |
| `group-call-key-stale` | 409 | версия ключа устарела, нужно принять новую |
| `group-call-key-not-found` | 404 | у владельца ещё нет опубликованной версии ключа |
| `chat-not-found` | 404 | владелец не знает такой чат (устаревшая федерация) |
| `invalid-group-call-event` | 400 | малформированное федеративное событие звонка |

`group-call-unavailable` покрывает и локальный SFU, и недоступного владельца:
клиент не должен различать инфраструктуру чужого сервера. Реплика транслирует
ошибки владельца в те же коды через `mapFederatedGroupCallError`, а
незнакомый ответ превращает в `group-call-unavailable`, чтобы не светить
федеративные детали.[^14]

Источник: `backend/transport/errors.go`; клиентский маппер —
`frontend/src/calls/callUi.ts` и `frontend/src/calls/groupCallSession.ts`.

## Federated shadows and replicas

Для входящего федеративного звонка 1-1 локальный сервер держит `FederatedInbound` —
эфемерную тень, которая резервирует callee на время ringing-окна и отбивает
второй invite как `busy-callee`. Тень хранит offer, чтобы клиент после
перезагрузки мог сверить звонок, и продлевается на всё active-окно по
`MarkFederatedActive`, при этом offer сбрасывается — иначе клиент принял бы
идущий звонок за новый входящий.[^12] Это состояние живёт в памяти и исчезает
вместе с процессом.

Федеративный групповой звонок устроен иначе: он не проходит через реестр 1-1.
Его состояние на сервере участника — **persisted-реплика** в таблице
`group_calls` с `OwnerServer` и снимком `ParticipantIDs`; она переживает рестарт
и приходит из catch-up. Реплика не создаёт `FederatedInbound`, не трогает
локальный SFU и не участвует в таймерах 1-1; её завершает владелец, а локально —
только reconcile для исчезнувшего чата или четырёхчасового предела.[^15]

## Appearances in Sources

- `raw/calls-calls-2026-11-30.go` L16-135 — состояния, таймауты, кэпы, реестр.
- `raw/calls-calls-2026-11-30.go` L205-300 — создание и принятие.
- `raw/calls-federated-2026-11-30.go` L5-147 — тени и их жизненный цикл.
- `backend/service/group_calls_federated.go` — persisted-реплики федеративных групповых звонков.

## Related Concepts

- [[flow-call-setup](pages/flow-call-setup.md)] — сквозной путь локального и федеративного звонка.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — канал, по которому летит сигналинг.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — подписанные вызовы между серверами.

[^1]: raw/calls-calls-2026-11-30.go §Package L1-3 — "Package calls keeps the state of the ongoing calls in memory." ... "the transport only maps HTTP to the service."
[^2]: raw/calls-calls-2026-11-30.go §SetOnEnded L157-163 — "The registry is the only place that ends a call and the only one that" ... "exactly one report."
[^3]: raw/calls-calls-2026-11-30.go §const L34-48 — "RingingTimeout is how long the callee has to answer." ... "OfflineGrace = time.Minute"
[^4]: raw/calls-calls-2026-11-30.go §const L24-32 — "ReasonPeerLeft" и "peer-left"
[^5]: raw/calls-calls-2026-11-30.go §const L51-60 — "the SDP and ICE payloads are stored in the registry" ... "MaxICECandidateLen = 16 << 10"
[^6]: raw/calls-calls-2026-11-30.go §Manager L111-113 — "runs under one lock" и "interleaved."
[^7]: raw/calls-calls-2026-11-30.go §Manager L115-117 — "The registry hands out a copy of a call, never the pointer it keeps"
[^8]: raw/calls-calls-2026-11-30.go §EndCall L301-308 — "exactly one event" и "over and change nothing."
[^9]: raw/calls-calls-2026-11-30.go §endRingingCall L515-520 — "a call that was accepted in the meantime must" ... "not be ended as a timeout."
[^10]: raw/calls-calls-2026-11-30.go §Sweep L349-422 — "Sweep ends the calls that cannot go on and forgets the ones that are old" ... "delete(m.calls, id)"
[^11]: raw/calls-calls-2026-11-30.go §errBusy L62-68 — "ErrBusyCaller and ErrBusyCallee name the side of the call that is" ... "busy in both roles at once."
[^12]: raw/calls-federated-2026-11-30.go §TryReserveFederated L21-26 — "reserves the local callee for an inbound federated" ... "extends it on accept for the whole active call"
[^13]: backend/service/group_calls.go §userInGroupCallExcept L299-357 — реплика читает `ParticipantIDs`, owned-звонок — SFU; §JoinGroupCall L145-181 — `checkGroupCallCallerBusy` исключает текущий чат; backend/main.go §federationCatchupInterval L42 — catch-up раз в 30 секунд.
[^14]: backend/transport/errors.go §sentinelErrors — коды `group-call-has-bot`, `group-call-not-federated`, `group-call-key-not-found`, `invalid-group-call-event`; backend/service/group_calls_federated.go §mapFederatedGroupCallError L300-360 — трансляция ошибок владельца.
[^15]: backend/service/group_calls_federated.go §applyFederatedChatGroupCall L24-94 и §federatedGroupCallForChat L256-298 — persisted-реплика из catch-up и ленивого чтения; backend/store/group_calls.go §UpsertFederatedGroupCall L459-518; backend/service/group_calls_webhook.go §reconcileReplicaGroupCall L303-325.
