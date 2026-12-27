---
title: Flow: call setup (local and federated)
category: Flows
summary: Путь звонка — ringing через SSE и push, accept, обмен ICE, завершение одним событием; федеративный 1-1 с владельцем-сервером и тенью у callee, федеративный групповой с owner-hosted SFU, прокси join и ключей.
tags: [flow, calls, webrtc, federation, signaling, group-calls]
sources: [raw/service-calls_federated-2026-11-30.go, raw/calls-calls-2026-11-30.go, raw/readme-2026-11-30.md, backend/service/group_calls_federated.go]
created: 2026-11-30
updated: 2026-12-06
---

# Flow: call setup (local and federated)

## 1. Начало

`StartCall` требует приватного чата и проверяет, что callee не сам вызывающий и не
в блокировке. Конфиг ICE не раздаётся в публичном `/api/config`: он выдаётся
только авторизованным.[^1] Перед созданием звонка сервис проверяет, что ни
вызывающий, ни локальный callee не сидят в активной групповой комнате: групповой
и прямой звонок взаимоисключающие, и отказ приходит теми же `busy-caller` /
`busy-callee`.[^17]

Исходящий федеративный звонок сначала регистрируется в локальном реестре, а затем
уходит подписанным `POST /api/federated/calls/invite` с offer, `iceServers` и
обратным адресом владельца.[^2] Если приглашение не доставлено, локально
созданный звонок сразу завершается, чтобы вызывающий не остался «занят» звонком,
о котором пир не знает.[^3]

## 2. Ringing

На стороне callee приходит `call_incoming`; офлайн-сессиям — push.[^4]
Push 1-1 и группового звонка используют общий контракт `PushPayloadData`:
`callId`, `callKind`, `fromId`, `chatId`; имя берётся из display name с
fallback на username, а тело группового push пустое — его локализует service
worker по языку устройства.[^18]
Федеративный invite на сервере callee резервирует получателя в реестре теней и
отправляет `call_incoming` с признаком `federated` и доменом владельца.[^5]
Повторный invite того же звонка не ошибка: владелец ретраит до 200, поэтому
уведомление переотправляется, но второй звонок не начинается.[^6]

Invite принимается только от того сервера, который в нём назван: вызывающий
обязан принадлежать домену отправителя, callee — быть локальным, оба — состоять в
приватном чате. Иначе подписанный пир мог бы звонить пользователю третьего
сервера или подделывать вызывающего.[^7] Если callee уже в групповом звонке,
invite получает `busy-callee`; обратная проверка не пускает в группу при
ringing/active федеративной тени.[^21]

## 3. Accept

`AcceptCall` переводит звонок в `active` только из `ringing` и только пока окно
открыто; повторный accept уже активного звонка — no-op, а не 409, потому что
ретрай ответа и вторая вкладка — нормальный сценарий.[^8] На федеративной
стороне сервер callee растягивает тень на всё active-окно и отдаёт событие
`call_accepted`; владелец в это время отправляет `call_accepted` своему
вызывающему вместе с ICE-конфигом callee.[^9]

## 4. ICE и TURN

ICE-конфиги передаются в `invite` и `accept`. `localICE` отдаёт STUN и TURN
своего сервера; для TURN с `secret` (TURN REST API) креденшелы выпускаются
короткоживущими под конкретного пользователя, поэтому сам secret не покидает
сервер; статические креды передаются как настроены.[^10] Отсутствующий конфиг
остаётся отсутствующим и не превращается в явный `null`, иначе строгая проверка
клиента отбросила бы входящий звонок.[^11]

Все сигнальные записи 1-1 (`/api/calls`, `accept`, `reject`, `hangup`, `ice`)
проходят через отдельный лимитер, ключ которого — bearer-токен, поэтому
устройства за одним NAT не делят бюджет. ICE-кандидат — это SSE-запись
собеседнику, и поток ограничен, но с запасом на trickle ICE.[^19]

**Известное ограничение:** вызывающий создаёт `RTCPeerConnection` до получения
конфига callee, поэтому union STUN/TURN применяется только у callee; у
вызывающего остаётся конфиг своего сервера.[^12]

## 5. Завершение

Завершение идёт через реестр: `hangup`, `rejected`, `timeout` или `peer-left` — и
ровно одно событие `call_ended` на обе стороны, кто бы ни завершил первым.[^13]
Страница, которая уходит (закрыли вкладку, перезагрузили), отдаёт `peer-left`,
чтобы вторая сторона не ждала таймаута; исчезнувший навсегда участник
завершает звонок после `OfflineGrace`.[^14] Итоговая плашка `EndedCallNotice`
показывается только в чате, где был звонок: переключение чатов не оставляет
уведомление о чужом разговоре. Если имя собеседника неизвестно, показывается
локализованный generic, а не пустая строка.[^20]

## 6. Отличие федеративного звонка

Владелец звонка — сервер вызывающего: его реестр хранит состояние, он
отчитывается о конце. Сервер callee держит только тень и пересылает
accept/ice/hangup владельцу; после отчёта владельца тень удаляется.[^15] Блокировки
не федеративны, поэтому отказ callee по блокировке приходит владельцу как 403 —
единственный сигнал, по которому тот понимает причину.[^16]

## 7. Федеративный групповой звонок

Здесь владелец — не сервер звонящего, а сервер, который владеет групповым чатом;
он же хостит комнату LiveKit и хранит конверты ключа.

1. Клиент на сервере B нажимает Join в группе сервера A. Сервер B видит
   `Chat.RemoteServer = A`, проверяет busy и подписанным
   `POST /api/federated/groups/{chatId}/call/join` просит A о join. A проверяет,
   что чат — его локальная группа, `userId` принадлежит B и состоит в чате,
   затем выдаёт JWT своей комнаты. B кэширует view как реплику с
   `OwnerServer = A` и отдаёт клиенту `{call, token, livekitUrl}`.[^22]
2. Клиент B подключается к SFU A напрямую; камера/микрофон идут через комнату A,
   а сервер A видит участника с identity `bob:B`.[^23]
3. Старт и конец A рассылает durable-outbox на каждый сервер, где есть участник:
   `started` несёт карточку и `startedByName`, `updated` — эфемерно, `ended` —
   durable. B раздаёт своим клиентам обычные `group_call_*`, поэтому UI не знает,
   что звонок чужой.[^24]
4. Ключ звонка публикует участник B: его сервер проксирует `PUT .../key`
   владельцу A, A сохраняет конверты и рассылает версию репликам через
   `key-event`, а B отдаёт её локальным устройствам как `group_call_key`. На
   чтении B проксирует `GET .../key` к A; своей истории ключей у реплики нет.[^25]
5. Если B перезапустился во время звонка, catch-up приносит `activeGroupCall` в
   `FederatedChatDTO`; при отсутствии звонка реплика завершается с
   `replica_stale`. Плашка и badge восстанавливаются без ручного reload.[^26]
6. Busy: пока B видит пользователя в `ParticipantIDs` реплики, прямой звонок
   этому пользователю получает `busy-caller`/`busy-callee`; в обратную сторону
   Join в чужую группу проверяет только локальный реестр 1-1 и свои реплики.[^27]

Ограничения: без доступного A новый join и новые версии ключа невозможны,
каскада SFU нет, аватар удалённого участника не проксируется (клиент рисует
инициалы), а снимок реплики может отставать до следующего события или
catch-up.[^28]

## Appearances in Sources

- `raw/service-calls_federated-2026-11-30.go` L17-118 — старт, invite, ICE.
- `raw/service-calls_federated-2026-11-30.go` L161-260 — приём invite и accept.
- `raw/calls-calls-2026-11-30.go` L34-60 — таймауты и кэпы.
- `raw/readme-2026-11-30.md` §Звонки L398-430 — клиентское поведение и TURN.
- `backend/service/group_calls_federated.go` — owner-hosted групповой звонок, прокси join/read и ключей.
- `backend/transport/federated_group_calls.go` — маршруты `/api/federated/groups/*/call/*` и `/api/federated/group-calls/*/key`.

## Related Concepts

- [[mod-call-registry](pages/mod-call-registry.md)] — состояние и таймеры, на которых держится поток.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — подпись вызовов `/api/federated/calls/*`.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — доставка сигналинга клиентам.

[^1]: raw/readme-2026-11-30.md §Звонки L449-450 — "GET /api/ice" и "авторизованным, поэтому в публичном `/api/config` её нет."
[^2]: raw/service-calls_federated-2026-11-30.go §startFederatedCall L18-25 — "the remote server only keeps an ephemeral" и "caller does not stay busy in a call the peer never heard about."
[^3]: raw/service-calls_federated-2026-11-30.go §startFederatedCall L47-52 — "The invite failed: ending the attempted registration is the cleanup" ... "cannot change the answer of the operation."
[^4]: raw/readme-2026-11-30.md §Звонки L419 — "Входящий звонок приходит по SSE всем онлайн-сессиям; офлайн-сессиям — push-уведомление."
[^5]: raw/service-calls_federated-2026-11-30.go §federatedInviteEvent L128-141 — "federated" и "owner"
[^6]: raw/service-calls_federated-2026-11-30.go §HandleFederatedInvite L190-202 — "An accepted call is no longer ringing: a retried invite must" ... "not ring the callee a second time."
[^7]: raw/service-calls_federated-2026-11-30.go §HandleFederatedInvite L158-173 — "The invite must come from the server it claims to" и "ErrNotParticipant"
[^8]: raw/service-calls_federated-2026-11-30.go §HandleFederatedAccept L227-231 — "A retried accept must be a no-op" и "permanent-error path for a call that succeeded."
[^9]: raw/service-calls_federated-2026-11-30.go §HandleFederatedAccept L228-251 — "acceptedData := map[string]any{" ... "acceptedData[keyIceServers] = iceServers"
[^10]: raw/service-calls_federated-2026-11-30.go §localICE L76-118 — "A relay with the secret of the TURN REST API gets short-lived" и "credentials minted for the given user"
[^11]: raw/service-calls_federated-2026-11-30.go §federatedInviteEvent L136-142 — "A missing ICE config stays missing on the wire: an explicit null" и "drop the incoming call."
[^12]: raw/readme-2026-11-30.md §Звонки L414-416 — "Ограничение MVP: caller создаёт соединение" ... "union применяется только у callee."
[^13]: raw/calls-calls-2026-11-30.go §EndCall L301-308 — "a call ends with" ... "exactly one event"
[^14]: raw/calls-calls-2026-11-30.go §Sweep L394-403 — "A participant that is gone for good cannot be on the line." ... "if _, err := m.EndCall(id, ReasonPeerLeft); err != nil {"
[^15]: raw/calls-federated-2026-11-30.go §FederatedInbound L5-9 — "owner's ended report removes it."
[^16]: raw/service-calls_federated-2026-11-30.go §startFederatedCall L59-67 — "The callee's server refused because the callee blocked the" ... "return nil, ErrUserBlocked"
[^17]: backend/service/calls.go §StartCall L93-174, §AcceptCall L180-213 — `userInGroupCall` перед созданием/принятием; backend/service/group_calls.go §JoinGroupCall L148-176 — проверка `s.calls.Current`.
[^18]: backend/service/push.go §PushPayloadData L56-67; backend/service/calls.go §sendCallPush L459-487; backend/service/group_calls_webhook.go §pushGroupCallStarted L188-225; frontend/src/sw.ts §callPushBody L178.
[^19]: backend/transport/transport.go §limitKey L211-225, §isCallSignalMutation L296-306; backend/server/shutdown.go §newLimiters L40-65 — `callSignal` 120/мин.
[^20]: frontend/src/components/chat/EndedCallNotice.tsx L18-72 — плашка привязана к `call.chatId`; frontend/src/utils/pushText.ts §callPushTitle L17-28 — generic для неизвестного имени.
[^21]: backend/service/calls_federated.go §HandleFederatedInvite L149-231, §acceptFederatedCall L505-558 — `userInGroupCall`; backend/service/group_calls.go §JoinGroupCall L148-180 — `CurrentCall` включает федеративную тень.
[^22]: backend/service/group_calls.go §JoinGroupCall L145-181 — ветка `RemoteServer` и `joinFederatedGroupCall`; backend/service/group_calls_federated.go §joinFederatedGroupCall L169-204; backend/transport/federated_group_calls.go §federated-group-call-join L26-52.
[^23]: backend/service/group_calls_federated.go §JoinFederatedGroupCall L146-167 — owner mint; backend/service/group_calls.go §newGroupCallToken — identity `userID` и metadata.
[^24]: backend/service/group_calls_federated.go §federateGroupCallStarted/federateGroupCallEvent L380-449 — durable `started`/`ended`, ephemeral `updated`; §applyFederatedGroupCallEvent L488-524.
[^25]: backend/service/group_calls.go §PutGroupCallKey/LatestGroupCallKey L485-565 — прокси реплики; backend/service/group_calls_federated.go §ApplyFederatedGroupCallKeyEvent L720-748 и §putFederatedGroupCallKey/getFederatedGroupCallKey L750-791.
[^26]: backend/service/federation.go §FederatedChatDTO и §federatedChats L820-875; backend/service/group_calls_federated.go §applyFederatedChatGroupCall L24-94.
[^27]: backend/service/group_calls.go §userInGroupCallExcept L299-357 — реплика по `ParticipantIDs`, owned-звонок по SFU; §checkGroupCallCallerBusy — прямой звонок и текущий чат.
[^28]: backend/service/group_calls_federated.go §joinFederatedGroupCall L172-197 — недоступный владелец; backend/service/group_calls.go §chatHasRemoteMembers L262-271 — пустой аватар; backend/main.go §federationCatchupInterval L42 — 30-секундный catch-up.


## Ревью-2026-12-26 (WEB-3a.5): подпись SDP identity-ключом

- Web/mobile `callManager` перед `POST /api/calls` подписывает offer identity-ключом аккаунта (`call-offer:<chatId>|<SDP>`), а перед accept — answer (`call-answer:<chatId>|<SDP>`); без signer (legacy/тесты) поведение прежнее.
- Сервер и федерация только переносят `fromIdentityKey`/`offerSignature`/`answerSignature` и `fromId` в SSE/`/api/calls/current`/federated invite/accept; активный звонок их не теряет.
- Получатель проверяет подпись по закреплённой identity (`pinSenderIdentity`, TOFU/ротация fail-closed) и требует DTLS fingerprint `a=fingerprint:` в SDP; неподписанный/битый offer отклоняется до accept, битый answer — до `setRemoteDescription`.
- Тесты: `packages/shared/src/calls/callIdentity.ts`, `frontend/src/calls/callIdentity.test.ts`, `callManager.signing.test.ts`, `backend/service/calls_test.go`.

Источник: `packages/shared/src/calls/{callIdentity,callSignaling,callPayloads}.ts`, `backend/{calls,service,transport}` calls, `frontend/src/calls/callManager.ts`, `mobile/src/calls/callManager.ts`.
