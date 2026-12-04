---
title: Call registry
category: Modules
summary: In-memory реестр звонков — состояния ringing/active/ended, таймауты и grace, кэпы сигналинга, единый отчёт о завершении и ephemeral-тени федеративных звонков.
tags: [module, calls, webrtc, state-machine, federation]
sources: [raw/calls-calls-2026-11-30.go, raw/calls-federated-2026-11-30.go]
created: 2026-11-30
updated: 2026-12-04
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
с `busy-caller`. Проверка читает живые комнаты через admin API, а не отдельную
копию членства: источник правды о присутствии — SFU. Недоступный SFU не
блокирует прямой звонок. Источник: `backend/service/calls.go`,
`backend/service/group_calls.go`.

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
| `group-call-full` | 409 | в комнате уже максимум участников |
| `group-call-not-local` | 403 | в группе есть бот или федеративный участник |
| `group-call-not-group` | 400 | звонок запрошен не для группового чата |
| `group-call-unavailable` | 503 | SFU не настроен или недоступен |
| `group-call-ended` | 409 | звонок уже завершён |
| `group-call-key-stale` | 409 | версия ключа устарела, нужно принять новую |

Источник: `backend/transport/errors.go`; клиентский маппер —
`frontend/src/calls/callUi.ts` и `frontend/src/calls/groupCallSession.ts`.

## Federated shadows

Для входящего федеративного звонка локальный сервер держит `FederatedInbound` —
эфемерную тень, которая резервирует callee на время ringing-окна и отбивает
второй invite как `busy-callee`. Тень хранит offer, чтобы клиент после
перезагрузки мог сверить звонок, и продлевается на всё active-окно по
`MarkFederatedActive`, при этом offer сбрасывается — иначе клиент принял бы
идущий звонок за новый входящий.[^12]

## Appearances in Sources

- `raw/calls-calls-2026-11-30.go` L16-135 — состояния, таймауты, кэпы, реестр.
- `raw/calls-calls-2026-11-30.go` L205-300 — создание и принятие.
- `raw/calls-federated-2026-11-30.go` L5-147 — тени и их жизненный цикл.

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
