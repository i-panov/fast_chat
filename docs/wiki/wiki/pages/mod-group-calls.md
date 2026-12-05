---
title: Group calls (LiveKit)
category: Modules
summary: Групповые E2EE аудио/видеозвонки на LiveKit — группы до 16 участников; комнату хостит сервер-владелец чата, участники других серверов входят через свой сервер. Карточка-системное сообщение, версионированные конверты ключа, webhook/reconcile и деградация качества.
tags: [module, calls, livekit, e2ee, sfu, group-calls, federation]
sources: [raw/group-calls-spec-2026-12-02.md, raw/backend-model-group_calls-2026-12-02.go, raw/backend-store-group_calls-2026-12-02.go, raw/backend-service-group_calls-2026-12-03.go, raw/backend-service-group_calls_webhook-2026-12-03.go, raw/livekit-config-2026-12-03.yaml, raw/frontend-groupCallKeys-2026-12-03.ts, raw/frontend-groupCallManager-2026-12-03.ts, raw/frontend-useGroupCall-2026-12-03.ts, raw/frontend-groupCallOverlay-2026-12-03.tsx, backend/service/group_calls_federated.go, backend/transport/federated_group_calls.go]
created: 2026-12-02
updated: 2026-12-05
---

# Group calls (LiveKit)

## Description

Групповой звонок — это комната LiveKit, запись `group_calls`, карточка-системное
сообщение в чате и набор E2EE-ключей, разложенных по устройствам участников.
Медиа идёт напрямую через SFU; backend проверяет членство, выдаёт
короткоживущий JWT и управляет комнатой, но не видит ни медиа, ни ключ.
Группа может быть федеративной: комнату и JWT хостит сервер-владелец чата, а
серверы участников проксируют join и раздают своим клиентам события и ключи.[^1]

## Scope (v1)

- Владелец чата хостит комнату; участники с других серверов входят через свой
  сервер. Бот в составе группы отклоняет звонок с `group-call-has-bot`; одна
  локальная группа без ботов и с включённым LiveKit работает как раньше.[^2][^27]
- До 16 участников: cap проверяется и в backend-конфиге, и в
  `room.max_participants` LiveKit.[^3]
- Один активный звонок на чат; partial unique index
  `idx_group_calls_active_chat` держит инвариант под конкурентными join.[^4]
- Одно устройство на пользователя: identity JWT — `userID`, повторный вход
  вытесняет старое соединение.
- Прямой и групповой звонок не сосуществуют: `JoinGroupCall` отклоняет попытку
  при не-`ended` локальном или федеративном звонке, а `StartCall`/`AcceptCall`
  проверяют присутствие в живой SFU-комнате, включая федеративные ветки. Для
  реплики busy-check читает сохранённый `ParticipantIDs`, а не чужой SFU. Клиент
  при занятости открывает подтверждение «Выйти и присоединиться» вместо
  молчаливого дизейбла, а сервер проверяет те же правила.[^26]
- Screen share и запись — вне scope v1.

## Lifecycle

`POST /api/chats/{chatId}/group-call/join` на сервере-владельце проверяет чат,
членство и отсутствие ботов, считает текущих участников через admin API,
создаёт звонок и карточку в одной транзакции и возвращает
`{call, token, livekitUrl}`.[^5] Повторный join идемпотентен: возвращается
активный звонок и его карточка.

JWT содержит `roomJoin`, `room=chat:<chatId>`, `canPublish`, `canSubscribe`,
identity пользователя, имя и metadata аватара; TTL — 2 часа, повторный join его
обновляет.[^6] В федеративной группе metadata аватара пустая для всех: avatar
URL между серверами не проксируется, и клиент рисует инициалы. `rekeyBy` — самый
ранний по `joinedAt` подключённый участник, иначе стартер.

Карточка — обычная строка `messages` с `kind=group_call` и `call_id`. Она
исключена из unread и last-message; чат только с карточкой не имеет превью и
badge. Редактирование, удаление, реакции, ответы и вложения для карточки
отклоняются на уровне store.[^7] При сериализации карточки backend вкладывает
`groupCall`, чтобы таймлайн не делал по запросу на карточку.[^8]

### Федеративный join

`POST /api/chats/{chatId}/group-call/join` на сервере участника видит
`Chat.RemoteServer` и не пытается поднять локальную комнату: он проверяет
busy и проксирует `POST /api/federated/groups/{chatId}/call/join` владельцу.
Владелец проверяет, что чат — его локальная группа, а `userId` принадлежит
подписанту, затем выдаёт JWT и возвращает `{call, token, livekitUrl}`. Токен и
view кэшируются как реплика, поэтому карточка и busy-check работают без
повторного round trip; комната реплики — локально выведенное имя
`chat:<chatId>`, а `OwnerServer` помечает строку как чужую.[^28]

Если реплика ещё не получила звонок через catch-up, `GroupCallForChat` лениво
читает `GET /api/federated/groups/{chatId}/call?userId=` у владельца,
нормализует view (локальные `chatId` и имя комнаты — авторитетны) и кэширует
её. Ошибка чтения логируется и превращается в «звонка нет», чтобы карточка
рендерилась; негативного кэша для «у владельца нет звонка» пока нет.[^29]

Реплика никогда не трогает локальный SFU: `groupCallViewWithLive`,
webhook, reconcile, удаление участника, закрытие комнаты при удалении чата и
admin-delete проверяют `groupCallIsReplica` и для реплики работают только с
сохранённым снимком. Reconcile реплики удаляет строку при исчезнувшем чате и
завершает звонок старше 4 часов с причиной `replica_stale`.[^30]

## Catch-up and events

Владелец добавляет в `FederatedChatDTO` поле `activeGroupCall` только для своих
групповых чатов: реплика не должна эхом вернуть владельцу устаревший кэш.
Получатель применяет снимок, завершает реплику, если активного звонка больше
нет, и игнорирует опоздавший `started`, если в чате уже есть более новый
звонок; `UpsertFederatedGroupCall` хранит `ParticipantIDs` и поднимает peak.[^31]

События `started` и `ended` идут durable-outbox на каждый сервер, где есть
участник; `updated` (смена состава) отправляется эфемерно с таймаутом 5 секунд
и семафором на 8 одновременных отправок — потеря обновления исправляется
следующим webhook или catch-up. `started` несёт карточку и `startedByName`,
поэтому реплика вставляет карточку без отдельного sync сообщений. Локальные
получатели видят обычные `group_call_started`/`group_call_updated`/
`group_call_ended`; `started`, пришедший позже двух минут, рассылается как
`group_call_updated`, а не как новое уведомление.[^32]

## E2EE keys

Ключ звонка — случайные 32 байта на версию. Клиент запечатывает его
`crypto_box_easy` в конверт для каждого устройства текущих участников через те же
примитивы, что и ключи сообщений; сервер хранит только массив конвертов.[^9]
Версия монотонна: store отклоняет версию не выше сохранённой
(`ErrGroupCallKeyStale`), публикация разрешена только для активного звонка, а
размер payload ограничен 64 KiB и обязан быть JSON-массивом.[^10]

На федеративной группе историю конвертов держит только владелец. Реплика не
хранит ключи: `PutGroupCallKey` уходит на владельца через подписанный
`PUT /api/federated/group-calls/{callId}/key`, `LatestGroupCallKey` — через
`GET .../key?userId=`. Владелец проверяет, что `userId` принадлежит
подписанту и состоит в его чате. Принятую версию владелец рассылает репликам
событием `POST /api/federated/group-calls/{callId}/key-event`, а те — локальным
участникам как `group_call_key`; ошибка владельца
(`group-call-key-stale` или `group-call-key-not-found`) транслируется клиенту
как ошибка ключа, а не теряется.[^33]

Клиентский `VersionedKeyProvider` пишет каждую версию в отдельный ring-slot:
предыдущая остаётся расшифровываемой для кадров в полёте, поэтому rekey даёт
короткий фриз до следующего keyframe, а не разрыв соединения.[^11] `openGroupCallKey`
ищет конверт своего `keyId`; отсутствие конверта или ошибка аутентификации
возвращает `null`, и клиент обязан перекеить, а не продолжать без шифрования.

Конверт несёт `senderId` — аккаунт-издатель, а не получателя. Identity-ключ
издателя подписывает `senderKey` вместе с binding и `senderId`; получатель
проверяет подпись, требует, чтобы `senderId` был в текущем составе чата, и
пиннит identity через `pinSenderIdentity` именно по `senderId`. Пиннинг по
`keyId` получателя склеивал ключи разных издателей: после join второго участника
его конверт выглядел как подмена identity, и клиент выходил из звонка с
`keyUnavailable`.[^23]

## Rekey

- После выхода участника сервер считает `rekeyBy` по живым участникам и
  рассылает `group_call_updated`; устройство с этим identity публикует следующую
  версию, запечатанную только для текущих участников.[^12]
- Добавление/удаление участника чата во время звонка тоже рассылает
  `group_call_updated`; удалённого участника backend дополнительно выкидывает из
  комнаты через `RemoveParticipant`.[^13]
- Если новую версию раздать не удалось, клиент выходит из звонка с
  `keyUnavailable`, а не остаётся на старом ключе.

## Webhooks and reconcile

`POST /api/livekit/webhook` не требует bearer: подпись LiveKit проверяется
официальным `webhook.ReceiveWebhookEvent` по точным байтам тела.[^14]

- `participant_joined`/`participant_left` пересчитывают участников и peak,
  рассылают `group_call_updated`;
- `room_finished` завершает звонок с причиной `empty` и рассылает
  `group_call_ended`;
- неизвестная комната игнорируется, завершение идемпотентно и не переписывает
  причину/время.

Reconcile раз в минуту завершает звонки, у которых нет комнаты в LiveKit
(`livekit_error`), которые старше 4 часов, или чей чат удалён (`chat_deleted`, с
удалением ключей). У свежего звонка есть 2-минутное окно: комната создаётся
первым подключением клиента, а не join-запросом. Для реплики те же проверки
работают без SFU: удалённый чат удаляет строку, четырёхчасовой предел даёт
`replica_stale`, а webhook локального SFU реплику не трогает.[^15]

Стартовая рассылка также несёт `startedByName`: у удалённого стартера нет
локальной строки `users`, поэтому клиент берёт display name из события, а не
показывает сырой id.[^34]

## Notifications and UI

На старт всем членам уходит SSE `group_call_started` с карточкой и `cardMessageId`,
а офлайн-подпискам всех участников, кроме стартера, — push без unread и без
рингтона. Push несёт `chatId`, `callId`, `callKind=group`, `chatName` и `fromId`,
тело оставляет пустым: service worker локализует его по языку, выбранному в
приложении, и называет чат. В приложении показывается обычное in-app уведомление
без звука. Карточка в таймлайне показывает стартера, число участников и join; в
списке чатов есть badge «Идёт звонок».[^16]

Полноэкранный overlay показывает до 9 видео в сетке, остальных — аудио-аватарами,
E2EE/DTLS badge и управление микрофоном/камерой/выходом; сворачивается в плашку.
Кнопка выхода подписана «Выйти», а не «Завершить»: участник не может завершить
звонок для всех. Если звонок идёт в другом чате, плашка остаётся видимой
глобально, а звук продолжается вне overlay. Кнопка Join при уже идущем звонке
открывает подтверждение «Выйти и присоединиться»: устройство не может держать
две медиасессии, но пользователь может переключиться осознанно. Активный
говорящий, кроме цветного outline, объявляется скринридеру. Escape сворачивает
overlay (у кнопки minimize есть tooltip), фокус остаётся внутри Modal; сама
композиция call-слоя вынесена в `components/call/CallSurfaces.tsx`. При
отсутствии encoded transforms клиент отказывается входить в звонок с
`e2eeUnsupported`.[^17]

## UI and degradation

Сетка показывает не больше девяти видео; менеджер не просто скрывает плитки, а
отписывается от камер сверх лимита, оставляя audio-подписки и ставя активных
говорящих первыми. При плохом качестве связи лестница снижает лимит до 4 и 1,
просит у simulcast слой 320×180, а кнопка «Только звук» отключает удалённое видео
и локальную камеру. E2EE при этом не выключается ни на одном шаге.[^19][^20]

Сетка рендерит только тех remote-участников, которых менеджер вернул в
`videoParticipantIds`; это состояние обновляется на каждое изменение топологии,
а не только в конце join. Иначе новый участник или смена cap не доезжают до UI,
хотя подписки уже переключены. Аудио всех remote-участников живёт в отдельных
`<audio>` вне модалки, поэтому звук сохраняется при cap, minimize и audio-only.[^24]

Badge `E2EE` берётся из фактического `localParticipant.isE2EEEnabled`, а не из
константы. Отказ в доступе к камере или микрофону не срывает звонок: он
продолжается без соответствующего медиа с предупреждением. Второй вход тем же
`userID` вытесняет первое соединение, и первый клиент показывает «call moved to
another device». Первый signaling-connect повторяется один раз при транспортной
ошибке SFU: single-node LiveKit может кратко ответить «no available nodes», пока
закрывает прошлую комнату. Повтор идёт с тем же токеном и не делается для
`e2eeUnsupported`. После сетевого обрыва клиент до двух раз переподключается с
новым join-токеном; reload оставляет плашку и требует явного Join, чтобы не
запрашивать камеру/микрофон без действия пользователя.[^21][^22][^25]

## Configuration and deployment

LiveKit запускается отдельным compose-профилем `livekit`; `deploy/livekit/config.yaml`
монтируется read-only и задаёт `empty_timeout`, `departure_timeout=60`,
`max_participants=16`, TCP `7881` и UDP-mux `7882-7885`, а также webhook на
`http://fastchat:8080/api/livekit/webhook`. Ключи приходят из `LIVEKIT_KEYS`;
`webhook.api_key` — имя ключа, не секрет. Порты, firewall и домашний деплой —
в [[mod-build-deploy](pages/mod-build-deploy.md)].[^18]
`livekit.enabled` по умолчанию `false`; `ws://` допустим локально, при публичном
домене требуется `wss://`.

Для федеративной группы LiveKit нужен только серверу-владельцу чата: он держит
комнату и публичный `wss://`, доступный участникам с других серверов. Серверу
участника LiveKit не обязателен — он только проксирует join/read и раздаёт
события; ему нужен исходящий доступ к владельцу. Обе стороны должны говорить
federation protocol v3: пир на v2 получает `group-call-not-federated`, а клиент
показывает «федеративные групповые звонки недоступны». Клиентская доступность
кнопки считается по `chat.hostedRemotely` (реплике SFU не нужен) или по
`livekitEnabled` для локальной группы; бот в составе блокирует кнопку с
`botMember`.[^35]

## Risks and limits

- Если сервер-владелец недоступен, звонок в его группе начать или продолжить
  нельзя: новый JWT и историю ключа выдаёт только он. Каскада SFU нет —
  участники подключаются к комнате владельца напрямую.[^36]
- Аватар удалённого участника не проксируется: федеративная группа получает
  пустой `avatarURL`, и клиент рисует инициалы. Иначе сервер владельца отдавал
  бы клиентам URL файла, который им недоступен.
- Снимок реплики обновляется событиями и 30-секундным catch-up, поэтому счётчик
  участников и busy-check могут отставать; эфемерный `updated` может потеряться
  при насыщении отправителя и исправляется следующим webhook.
- Негативного кэша «у владельца нет активного звонка» нет: первое открытие
  реплики с пустым кэшем делает один запрос к владельцу.
- E2EE не выключается при слабой сети: деградация только качеством/подписками.
- Ротация даёт фриз 2–3.7 с до следующего keyframe; принудительный keyframe — TODO.
- WebKit/Safari нужно проверять на реальном macOS/iOS: Linux WPE из Playwright не
  даёт encoded transforms.
- Cap проверяется по текущему списку LiveKit; гонка двух join на границе 16
  дополнительно ограничена SFU-конфигом.
- Пиннинг identity — TOFU: первый конверт от неизвестного `senderId` закрепляет
  его identity. Сервер, подменивший самый первый конверт до любого сообщения,
  неотличим от обычного TOFU сообщений; последующие смены требуют подписанной
  цепочки ротации.[^23]

[^1]: raw/group-calls-spec-2026-12-02.md §6 [synthesis] L118-215 — архитектура и модель данных звонка.
[^2]: raw/backend-service-group_calls-2026-12-03.go §ensureLocalGroupCall L198-210 — боты и удалённые участники отклоняются.
[^3]: raw/livekit-config-2026-12-02.yaml §room L10-19 — таймауты и `max_participants`.
[^4]: raw/backend-store-group_calls-2026-12-02.go §CreateGroupCall L32-70 — транзакция звонка и карточки.
[^5]: raw/backend-service-group_calls-2026-12-03.go §JoinGroupCall L123-190 — проверки и выдача join.
[^6]: raw/backend-service-group_calls-2026-12-03.go §newGroupCallToken L59-91 — grants, TTL и metadata.
[^7]: raw/backend-store-group_calls-2026-12-02.go §createGroupCallCard L138-175 — карточка и защита id.
[^8]: raw/backend-service-group_calls-2026-12-03.go §attachGroupCallViews L439-470 — встраивание view в карточку.
[^9]: raw/frontend-groupCallKeys-2026-12-03.ts §sealGroupCallKey L52-75 — конверты на устройства.
[^10]: raw/backend-store-group_calls-2026-12-02.go §PutGroupCallKey L276-320 — монотонная версия и активный звонок.
[^11]: raw/frontend-groupCallManager-2026-12-03.ts §VersionedKeyProvider L30-45 — отдельный slot на версию.
[^12]: raw/backend-service-group_calls_webhook-2026-12-03.go §groupCallMembershipChanged L225-250 — `rekeyBy` после изменения состава.
[^13]: raw/backend-service-group_calls_webhook-2026-12-03.go §groupCallMembershipChanged L225-250 — обновление view; удаление из комнаты — `service/chat.go`.
[^14]: raw/backend-service-group_calls_webhook-2026-12-03.go §HandleLiveKitWebhook L34-55 — обработка событий.
[^15]: raw/backend-service-group_calls_webhook-2026-12-03.go §reconcileGroupCalls L181-235 — причины и grace.
[^16]: raw/frontend-useGroupCall-2026-12-03.ts §join L228-336 — join, ключ и комната.
[^17]: raw/frontend-groupCallManager-2026-12-03.ts §connect L129-176 — E2EE до публикации треков.
[^18]: raw/livekit-config-2026-12-03.yaml §webhook L34-40 — адрес и имя ключа; §rtc L20-32 — TCP `7881` и UDP-mux `7882-7885`.
[^19]: raw/frontend-groupCallManager-2026-12-03.ts §connect L129-176 — E2EE до публикации, независимые mic/camera.
[^20]: raw/frontend-groupCallManager-2026-12-03.ts §applyQuality/applyVideoPolicy L262-328 — лимит 9/4/1 и низкий слой.
[^21]: raw/frontend-useGroupCall-2026-12-03.ts §join L228-336 — повторный join после обрыва; §attachManager L107-127 — `DUPLICATE_IDENTITY` → moved.
[^22]: raw/frontend-groupCallOverlay-2026-12-03.tsx §GroupCallAudio L155-172 и grid L196-207 — независимое аудио, cap, active speaker и audio-only.
[^23]: raw/frontend-groupCallKeys-2026-12-03.ts §openGroupCallKey L77-116 — проверка `senderId`, подписи и пиннинг identity.
[^24]: raw/frontend-useGroupCall-2026-12-03.ts §attachManager L107-127; raw/frontend-groupCallOverlay-2026-12-03.tsx §GroupCallOverlay L177-207 — обновление `videoParticipantIds` и фильтр плиток.
[^25]: raw/frontend-useGroupCall-2026-12-03.ts §openRoom L254-283 — один повтор транспортной ошибки, кроме `e2eeUnsupported`.
[^26]: backend/service/group_calls.go §JoinGroupCall/userInGroupCall; backend/service/calls.go §StartCall/AcceptCall; frontend/src/calls/callUi.ts §directCallSession/groupCallSession.
[^27]: backend/service/group_calls.go §ensureGroupCallable L360-369 — отклоняется только бот; backend/transport/errors.go §sentinelErrors — `group-call-has-bot`.
[^28]: backend/service/group_calls_federated.go §joinFederatedGroupCall L169-204 — прокси join, нормализация и кэш; backend/transport/federated_group_calls.go §federated-group-call-join L26-52 — owner-only и `UserIdBelongsToServer`.
[^29]: backend/service/group_calls_federated.go §federatedGroupCallForChat L256-298 — ленивое чтение, кэш и broadcast; §normalizeFederatedGroupCallView L206-227 — локальные `chatId`/`room` авторитетны.
[^30]: backend/service/group_calls.go §groupCallIsReplica L128-131; backend/service/group_calls_webhook.go §reconcileReplicaGroupCall L303-325; backend/service/chat.go §DeleteChat/RemoveChatMember и backend/service/admin.go §AdminDeleteChat — SFU трогает только владелец.
[^31]: backend/service/federation.go §federatedChats L820-875 — `activeGroupCall` только для owned-групп; backend/service/group_calls_federated.go §applyFederatedChatGroupCall L24-94; backend/store/group_calls.go §UpsertFederatedGroupCall.
[^32]: backend/service/group_calls_federated.go §federateGroupCallStarted/federateGroupCallEvent L380-449 — durable vs ephemeral, timeout и семафор; §applyFederatedGroupCallStarted L538-604 — карточка, retry и `started` старше двух минут.
[^33]: backend/service/group_calls.go §PutGroupCallKey L485-535 и §LatestGroupCallKey L538-565 — прокси для реплики; backend/service/group_calls_federated.go §ApplyFederatedGroupCallKeyEvent L720-748 и §putFederatedGroupCallKey/getFederatedGroupCallKey L750-791.
[^34]: backend/service/group_calls_webhook.go §groupCallStarterName L154-165 — display name, затем ник карточки; frontend/src/hooks/useSseEvents.ts §startedByName — удалённый стартер без локальной строки.
[^35]: frontend/src/calls/groupCallAvailability.ts L5-33 — `hostedRemotely` или `livekitEnabled`, бот блокирует; backend/transport/errors.go §group-call-not-federated — 503; README.md §Federation — заметка о деплое.
[^36]: backend/service/group_calls_federated.go §joinFederatedGroupCall L172-197 и §mapFederatedGroupCallError L300-360 — недоступный владелец даёт `ErrGroupCallUnavailable`; backend/service/group_calls.go §chatHasRemoteMembers L262-271 — `avatarURL` очищается для федеративного состава.
