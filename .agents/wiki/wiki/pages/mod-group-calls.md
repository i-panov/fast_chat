---
title: Group calls (LiveKit)
category: Modules
summary: Групповые E2EE аудио/видеозвонки на LiveKit — группы до 16 участников; комнату хостит сервер-владелец чата, участники других серверов входят через свой сервер. Карточка-системное сообщение, версионированные конверты ключа, webhook/reconcile и деградация качества.
tags: [module, calls, livekit, e2ee, sfu, group-calls, federation]
sources: [raw/group-calls-spec-2026-12-02.md, raw/backend-model-group_calls-2026-12-02.go, raw/backend-store-group_calls-2026-12-02.go, raw/backend-service-group_calls-2026-12-03.go, raw/backend-service-group_calls_webhook-2026-12-03.go, raw/livekit-config-2026-12-03.yaml, raw/frontend-groupCallKeys-2026-12-03.ts, raw/frontend-groupCallManager-2026-12-03.ts, raw/frontend-useGroupCall-2026-12-03.ts, raw/frontend-callStage-2026-12-06b.tsx, raw/frontend-callOverlay-2026-12-06b.tsx, raw/frontend-callSurfaces-2026-12-06.tsx, raw/frontend-callParticipants-2026-12-06.ts, raw/frontend-groupCallAudio-2026-12-06.tsx, backend/service/group_calls_federated.go, backend/transport/federated_group_calls.go]
created: 2026-12-02
updated: 2026-12-28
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
- Каналы не участвуют в звонках: `JoinGroupCall`, чтение/ключи звонка и
  федеративные события требуют `type == "group"` (`ErrGroupCallNotGroup`), а
  прямой звонок — `type == "private"` (`ErrNotPrivateChat`). Клиент прячет
  кнопку звонка в канале.[^38]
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
- Screen share и запись — вне scope v1 (screen sharing запланирован отдельным
  приоритетом в `docs/STATE.md`; запись — отдельным решением).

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
`crypto_box_easy` в конверт на каждого участника (адресат — аккаунт, `keyId`
пользователя или бота) через те же примитивы, что и ключи сообщений; сервер
хранит только массив конвертов.[^9]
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
  рассылают `group_call_updated`; уход последнего сразу завершает звонок с
  причиной `empty` и закрывает опустевшую комнату;
- завершение по `participant_left` требует, чтобы комната была создана не
  раньше старта текущего звонка: имя комнаты переиспользуется, и запоздавшее
  событие прошлой комнаты не должно оборвать новый звонок (без creation time
  событие доверяется, страхует `room_finished`);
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

Полноэкранный `CallOverlay` общий для 1-1 и групп. Один участник — на весь
экран; двое — собеседник на весь экран и локальный PiP с обменом по тапу;
трое и более — выбранный участник на весь экран и горизонтальная лента
карточек внизу (локальная первая, выбранная подсвечена, тап меняет фокус).
Управление иконками: микрофон, камера, смена камеры, audio-only, участники,
свернуть, выйти; подписи только в `aria-label`/tooltip. 1-1 тоже сворачивается
в плашку, звук при этом остаётся. Кнопка выхода — «Выйти»: звонок завершается,
когда выходит последний. Активный говорящий подсвечивается и объявляется
скринридеру, Escape сворачивает overlay, фокус остаётся внутри Modal.
Композиция — `components/call/CallStage.tsx` и `CallOverlay.tsx`; при
отсутствии encoded transforms клиент отказывается входить в звонок с
`e2eeUnsupported`.[^17][^37]

## UI and degradation

Менеджер по-прежнему отписывается от камер сверх лимита, оставляя
audio-подписки и ставя активных говорящих первыми. При плохом качестве связи
лестница снижает лимит до 4 и 1, просит у simulcast слой 320×180, а кнопка
«Только звук» отключает удалённое видео и локальную камеру. E2EE при этом не
выключается ни на одном шаге.[^19][^20]

Лента и фокус используют `videoParticipantIds`, чтобы по умолчанию выбрать
участника с подписанным видео; состояние обновляется на каждое изменение
топологии, а не только в конце join. Участники без подписки остаются в ленте
аватарами. Аудио всех remote-участников живёт в отдельных `<audio>` вне
модалки, поэтому звук сохраняется при cap, minimize и audio-only.[^24]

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

## Related Concepts

- [[flow-call-setup](pages/flow-call-setup.md)] — сквозной путь звонка, включая федеративную групповую ветку.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — join/events/key-event и семантика реплики.
- [[mod-call-registry](pages/mod-call-registry.md)] — persisted-реплика `group_calls`, `replica_stale` и лимиты.
- [[mod-e2ee-crypto](pages/mod-e2ee-crypto.md)] — примитивы конвертов ключа и sender-binding.
- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — где хранятся identity-пины.
- [[mod-e2ee](pages/mod-e2ee.md)] — модель ключей и модель угроз, на которых стоит звонок.
- [[mod-build-deploy](pages/mod-build-deploy.md)] — деплой LiveKit и coturn.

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
[^22]: raw/frontend-groupCallAudio-2026-12-06.tsx [synthesis] L1-39 — независимое аудио remote-участников вне модалки; raw/frontend-callStage-2026-12-06b.tsx [synthesis] L1-434 — audio-only и cap.
[^23]: raw/frontend-groupCallKeys-2026-12-03.ts §openGroupCallKey L77-116 — проверка `senderId`, подписи и пиннинг identity.
[^24]: raw/frontend-useGroupCall-2026-12-03.ts §attachManager L107-127; raw/frontend-callStage-2026-12-06b.tsx [synthesis] L1-434 — фокус, PiP и лента; raw/frontend-callParticipants-2026-12-06.ts [synthesis] L1-98 — адаптеры direct/group; raw/frontend-callSurfaces-2026-12-06.tsx [synthesis] L1-238 — композиция direct/group поверх общего overlay.
[^25]: raw/frontend-useGroupCall-2026-12-03.ts §openRoom L254-283 — один повтор транспортной ошибки, кроме `e2eeUnsupported`.
[^26]: backend/service/group_calls.go §JoinGroupCall L148-176, §userInGroupCall L302-304; backend/service/calls.go §StartCall L93-174, §AcceptCall L180-213; frontend/src/calls/callUi.ts §directCallSession L156-165, §groupCallSession L167-173.
[^27]: backend/service/group_calls.go §ensureGroupCallable L360-369 — отклоняется только бот; backend/transport/errors.go §sentinelErrors L173-585 — `group-call-has-bot`.
[^28]: backend/service/group_calls_federated.go §joinFederatedGroupCall L169-204 — прокси join, нормализация и кэш; backend/transport/federated_group_calls.go §federated-group-call-join L26-52 — owner-only и `UserIdBelongsToServer`.
[^29]: backend/service/group_calls_federated.go §federatedGroupCallForChat L256-298 — ленивое чтение, кэш и broadcast; §normalizeFederatedGroupCallView L206-227 — локальные `chatId`/`room` авторитетны.
[^30]: backend/service/group_calls.go §groupCallIsReplica L128-131; backend/service/group_calls_webhook.go §reconcileReplicaGroupCall L303-325; backend/service/chat.go §DeleteChat/RemoveChatMember и backend/service/admin.go §AdminDeleteChat — SFU трогает только владелец.
[^31]: backend/service/federation.go §federatedChats L820-875 — `activeGroupCall` только для owned-групп; backend/service/group_calls_federated.go §applyFederatedChatGroupCall L24-94; backend/store/group_calls.go §UpsertFederatedGroupCall.
[^32]: backend/service/group_calls_federated.go §federateGroupCallStarted/federateGroupCallEvent L380-449 — durable vs ephemeral, timeout и семафор; §applyFederatedGroupCallStarted L538-604 — карточка, retry и `started` старше двух минут.
[^33]: backend/service/group_calls.go §PutGroupCallKey L485-535 и §LatestGroupCallKey L538-565 — прокси для реплики; backend/service/group_calls_federated.go §ApplyFederatedGroupCallKeyEvent L720-748 и §putFederatedGroupCallKey/getFederatedGroupCallKey L750-791.
[^34]: backend/service/group_calls_webhook.go §groupCallStarterName L154-165 — display name, затем ник карточки; packages/shared/src/realtime/sseEvents.ts §startedByName — удалённый стартер без локальной строки.
[^35]: frontend/src/calls/groupCallAvailability.ts L5-33 — `hostedRemotely` или `livekitEnabled`, бот блокирует; backend/transport/errors.go §group-call-not-federated L444-449 — 503; README.md §Federation L28 — заметка о деплое.
[^36]: backend/service/group_calls_federated.go §joinFederatedGroupCall L172-197 и §mapFederatedGroupCallError L300-360 — недоступный владелец даёт `ErrGroupCallUnavailable`; backend/service/group_calls.go §chatHasRemoteMembers L262-271 — `avatarURL` очищается для федеративного состава.
[^37]: raw/frontend-callStage-2026-12-06b.tsx [synthesis] L1-434 — общий CallStage: 1/2/3+, PiP, лента; raw/frontend-callOverlay-2026-12-06b.tsx [synthesis] L1-215 — шапка, иконки, minimize, aria-live; raw/frontend-callParticipants-2026-12-06.ts [synthesis] L1-98 — адаптеры direct/group.
[^38]: backend/service/group_calls.go §JoinGroupCall, §GroupCallForChat, §GroupCallByID, §PutGroupCallKey, §LatestGroupCallKey; backend/service/group_calls_federated.go §JoinFederatedGroupCall, §ApplyFederatedGroupCallEvent; frontend/src/components/chat/ChatHeaderSlot.tsx; frontend/src/calls/groupCallAvailability.ts — каналы не могут звонить, UI скрывает кнопку.

## Mobile adaptive stage (2026-12-28)

- `GroupCallScreen` / `GroupCallParticipantTile` повторяют вебовский `CallStage` без изменения LiveKit-слоя: 1 участник занимает весь stage; для 2 — удалённый участник на full, локальный в PiP с переключением по тапу; для 3+ — выбранный участник на full (`contain`), остальные в горизонтальном filmstrip с фокусом по тапу.
- Начальный фокус предпочитает участника с видео (`videoParticipantIds`), затем удалённого; filmstrip сортирует видео-участников, активных говорящих и локального первым, активный говорящий/выбранный подсвечиваются рамкой.
- `GroupCallScreen.test.tsx` покрывает solo/2/3+ layout, PiP-swap, выбор фокуса и подсветку говорящего; `useMobileGroupCall.test.tsx` — сохранение звонка при ротации токена и teardown при смене аккаунта.

Источник: `mobile/src/screens/call/GroupCallScreen.tsx`, `mobile/src/screens/call/GroupCallParticipantTile.tsx`, `mobile/src/screens/call/GroupCallScreen.test.tsx`, `mobile/src/app/hooks/call/useMobileGroupCall.test.tsx`.

## Screen sharing (2026-12-25)

Web-клиент групповых звонков умеет публиковать экран через
`LocalParticipant.setScreenShareEnabled` (LiveKit `Track.Source.ScreenShare`,
E2EE-трек идёт через тот же key provider); кнопка `ScreenShare` появляется в
`CallControls` только для группового звонка и имеет состояние on/off. При
включении audio-only шаринг экрана автоматически останавливается. Для direct
1-1 звонков шаринг не добавлен.

Mobile Android: `GroupCallManager.setScreenShareEnabled` вызывает LiveKit
`setScreenShareEnabled`, который через `@livekit/react-native-webrtc`
`getDisplayMedia` запрашивает `MediaProjection` и публикует
`Track.Source.ScreenShare` под тем же `RNKeyProvider`/E2EE. В манифесте
объявлены `FOREGROUND_SERVICE` и `FOREGROUND_SERVICE_MEDIA_PROJECTION`
(foreground service `mediaProjection` поставляет сама библиотека), в
`GroupCallScreen` появилась кнопка `group-call-screen-share`, а
`ParticipantTile` показывает публикацию `ScreenShare` (contain, во весь ряд).
`LocalTrackPublished/Unpublished` синхронизируют состояние кнопки, audio-only
останавливает шаринг, а `applyVideoPolicy` отписывает экранные треки в
audio-only. iOS: в `GroupCallScreen` рендерится `ScreenCapturePickerView` и
вызывается `LKRNScreenCapturePickerViewManager.show` перед
`setScreenShareEnabled(true)` (ReplayKit). Нативная интеграция лежит в
репозитории как Expo config plugin `mobile/plugins/withIosScreenBroadcast.js`
и Swift-исходники `mobile/plugins/ios-screen-broadcast/`: при
`expo prebuild --platform ios` создаётся/встраивается таргет
`FastChatBroadcast` (Broadcast Upload Extension, `Info.plist` с
`NSExtensionPointIdentifier=com.apple.broadcast-services-upload`), App Group
`group.com.fastchat.mobile` в entitlements обоих таргетов, ключи
`RTCAppGroupIdentifier`/`RTCScreenSharingExtension` в Info.plist приложения и
embed `.appex` в Copy Files. `SampleHandler`/`SampleUploader`/`SocketConnection`
говорят по Unix-сокету `<AppGroup>/rtc_SSFD` с `LKRNScreenCapturer`. Сборка и
проверка на iOS-устройстве — ручной macOS/Xcode-шаг (в Linux iOS-таргет не
собирается).

[^review26]: backend/service/group_calls.go §PutGroupCallKey, §groupCallKeyEvent — публикация ключа только назначенным `RekeyBy` (для первой версии — стартовавший звонок), шаг версии ограничен, событие несёт `createdBy`; backend/service/group_calls_federated.go §ApplyFederatedGroupCallKeyEvent — проверка конвертов/версии и сохранение на реплике; backend/service/calls_federated.go §sanitizeFederatedICE — валидация STUN/TURN от пира; backend/service/admin.go §kickBannedFromGroupCalls — бан выкидывает из локальных активных комнат.


## Ревью-2026-12-26 (11b.4): busy-проверка батчем и pipeline

- `userInGroupCallExcept` загружает чаты всех активных звонков одним `GetChatsByIDs`, реплики проверяет по снимку, локальные owned-звонки — ограниченным пулом до 8 параллельных SFU-проверок с общим дедлайном `groupCallAdminTimeout` и ранним cancel при найденном участнике; 12 активных групп укладываются в ~один SFU round-trip (тест `TestUserInGroupCallChecksRoomsInParallel`).

Источник: `backend/service/group_calls.go §userInGroupCallExcept`, `backend/service/call_busy_test.go`.
