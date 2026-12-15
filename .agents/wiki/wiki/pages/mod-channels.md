---
title: Channels (broadcast chats)
category: Modules
summary: Канал — чат, где пишут только владелец и админы, остальные подписчики читают. Роли, публичный/приватный режим, ники, инвайты, боты-админы, федерация через @handle@domain и что осталось за рамками v1.
tags: [module, channels, e2ee, roles, invites, federation]
sources: [raw/backend-service-channels-2026-12-14.go, raw/backend-service-channel-invites-2026-12-14.go, raw/frontend-channel-settings-2026-12-14.tsx, raw/backend-service-channel-federation-2026-12-14.go]
created: 2026-12-14
updated: 2026-12-15
---

# Channels (broadcast chats)

## Description

Канал — это `Chat.Type = "channel"`: писать в него может только владелец и
админы, все остальные участники — подписчики с правом чтения.[^1] Права
проверяются **на сервере**: клиент лишь прячет поле ввода, а
`SendMessageWithResult` отказывает любому, кто не owner/admin
(`ErrChannelReadOnly` → 403).[^2]

Канал бывает двух видов, и это влияет на всё остальное:

| `EncryptionMode` | Кто может найти | Шифрование |
|---|---|---|
| `server` (публичный) | по нику `@handle` и через поиск каналов | нет, обычный текст |
| `e2ee` (приватный) | только по инвайт-ссылке | гибридное, как в группах |

Публичный канал сознательно не шифруется: его содержимое по определению
публично, а E2EE лишь спрятало бы его от сервера, оставив читаемым для любого
подписчика. Клиент отправляет и редактирует посты `server`-канала как обычный
текст (вложения тоже без шифрования), а сервер отклоняет зашифрованный пост в
таком канале (`ErrChannelPlaintextRequired` → 400), чтобы поздний подписчик
мог прочитать всю историю.[^16]

Приватный использует существующую pairwise-схему: ключ сообщения
запечатывается под каждого подписчика, поэтому:

- исключение подписчика **бесплатно** — следующий пост просто не шифруется
  для него, ротация ключей не нужна;
- forward secrecy на уровне сообщения;
- цена — O(N) конвертов на пост, поэтому число подписчиков ограничено
  (`channelSubscriberLimit = 500`); на практике это ~100 КБ на пост в худшем
  случае.[^3]

Новые посты приватного канала используют анонимный payload `v = 4`: содержимое
подписано ключом канала, ключ сообщения запечатан `crypto_box_seal`, а автор
едет отдельным конвертом только админам. Старые `v = 3` посты читаются, но в
E2EE-канал новые `v = 3` и plaintext не принимаются; подписчику сервер также не
отдаёт `fromId`/`fromNick`. Посты, отправленные до вступления подписчика, ему
недоступны by design: ключ такого поста запечатан только тогдашним участникам.
Подробности — в
[[mod-channels-deferred-anonymity](pages/mod-channels-deferred-anonymity.md)].[^7]

## Звонки

В канале звонить нельзя. Сервис отклоняет прямой звонок в канале
(`StartCall`/федеративный invite требуют `type == "private"` →
`ErrNotPrivateChat`) и все операции групповых звонков для не-группы
(`JoinGroupCall`, `JoinFederatedGroupCall`, `GroupCallForChat`,
`GroupCallByID`, ключи и федеративные события → `ErrGroupCallNotGroup`).
Клиент прячет кнопку звонка в шапке канала, а `groupCallAvailability` для
канала всегда возвращает `available: false`.[^17]

## Роли

`ChatMember.Role`: `owner`, `admin`, `member`, `subscriber`. Миграция
`00015_chat_roles_and_channels` добавляет колонку с дефолтом `member` и
поднимает до `owner` строку, чей `user_id` совпадает с `chats.owner_id`.

Хелперы в `service/chat.go`:

- `RoleOf` — роль зрителя; пустая роль в БД трактуется как `member`, а
  владелец из `chats.owner_id` — как `owner` (совместимость со строками до
  миграции);
- `CanPost` — в канале только owner/admin, в остальных чатах любой участник;
- `CanManage` — переименование, аватар, описание, закрепление, инвайты,
  удаление участников; в группе по-прежнему только владелец;
- `CanManageAdmins` — назначать админов и удалять чат; всегда только владелец.[^4]

Группы сохраняют прежнее поведение: роль `admin` там ничего не даёт. Это
сделано намеренно, чтобы включение каналов не поменяло права в уже
существующих группах.

## Ники в общем пространстве

Ник канала (`Chat.Username`) живёт в том же пространстве, что и ники людей:
при создании и переименовании проверяются обе таблицы, а `CreateUserWithSession`
проверяет каналы. Формат — 3–32 символа, `a-z`, `0-9`, `_`, первый символ —
буква. Частичный уникальный индекс `idx_chats_username` (миграция `00017`)
покрывает непустые ники; гонка на конкурентном создании ловится по тексту
ошибки UNIQUE и отдаётся как `ErrHandleTaken` (409).

`GET /api/chats/by-username/{handle}` находит публичный канал; список
участников в ответе скрыт для не-членов — это админский факт, наружу отдаётся
только карточка канала.

## Инвайты

`ChatInvite` (миграция `00016`): `token` (128 бит, base64url), `chat_id`,
`created_by`, `expires_at`, `max_uses`, `uses`, `revoked_at`.

- `POST /api/chats/{id}/invites` — создать (owner/admin);
- `GET /api/chats/{id}/invites` — список;
- `DELETE /api/chats/{id}/invites/{token}` — отозвать; токен обязан
  принадлежать чату из пути;
- `GET /api/invites/{token}` — превью без вступления;
- `POST /api/invites/{token}` — вступить.

Счётчик использований увеличивается **только** когда вступление реально
происходит: уже-участник и переполненный канал не сжигают `max_uses`. Проверка
и инкремент идут в одной транзакции, поэтому параллельные вступления не
превышают лимит.[^5]

На клиенте ссылка открывается как `/join/<token>`: карточка с названием,
описанием и числом подписчиков, кнопка «Присоединиться». После вступления
клиент кладёт полученный `ChatView` в локальный кэш и открывает маршрут
`/channel/<id>` (не личный `/chat/<user>`), поэтому канал не путается со старым
личным диалогом с его владельцем.[^6][^13]

`GET /api/chats/{id}/invites` намеренно возвращает и отозванные ссылки (для
диагностики старых URL), но UI настроек фильтрует `revokedAt == null`.
`DELETE /api/chats/{id}/invites/{token}` отвечает `{"status":"ok"}`; после
отзыва превью и вступление отдают `410 invite revoked`.[^14]

## Поиск каналов

`GET /api/channels/search?q=...` ищет публичные каналы (только с непустым
`username`): локальные, уже подписанные реплики и каналы на известных пирах
федерации. Ответ — карточки с `chatId`, `name`, `username`, `domain`,
`encryptionMode`, `memberCount`, `federated`, `subscribed`; приватные каналы
без ника в поиск не попадают.[^13]

- Обычный запрос (`news`) идёт по локальной БД `Store.SearchChannels` (имя или
  handle, `LIKE` с экранированием) и параллельно рассылается подписанным
  `GET /api/federated/channels/search?q=...` по известным пирам (общие чаты и
  pinned peer keys, не более 16 пиров, общий таймаут 2 с, до 10 карточек с
  пира). Ошибка или недоступность одного пира не ломает выдачу; результаты
  дедуплицируются по `(domain, chatId)`.
- Явный запрос `@handle@domain` (или `handle@domain`) — точечный резолв через
  `GET /api/federated/channels/by-handle/{handle}` без опроса остальных пиров.
- `GET /api/federated/channels/search` на сервере-владельце отдаёт только
  собственные публичные каналы (`RemoteServer == ""`, режим `server`), без
  реплик чужих серверов.
- В `SearchBox` каналы показываются отдельной секцией рядом с пользователями:
  имя, `@handle`, бейджи «федеративный»/«вы подписаны»; клик по неподписанному
  каналу вызывает `POST /api/chats/by-username/{handle}/subscribe`, кладёт
  результат в локальный кэш и открывает маршрут канала. Клавиатура (`↑/↓` +
  `Enter`) работает по объединённому списку пользователей и каналов.[^15]

## Маршрут и отображение канала

`chatTitle()` для любого канала возвращает `chat.name` (fallback «Канал») — и
для публичного, и для приватного, то есть и в списке чатов, и в шапке, и в
пересылке.[^13] Канал получает собственный маршрут `/channel/<id>`:
`chatPath`/`chatFromPath`/`navigateToChat` больше не пропускают `channel`
через `privateChatRef`, иначе канал превращался в личный чат с его владельцем.
В списке канал использует аватар канала (без online-точки и доменного
суффикса) и помечен иконкой; удаление канала доступно только владельцу.[^13]

## Федерация каналов

Канал принадлежит серверу владельца; удалённые пользователи подписываются как
подписчики, админы и постинг остаются на сервере владельца. Публичный канал
адресуется как `handle@domain`: `GET /api/chats/by-username/{handle}` на сервере
подписчика сначала ищет локальную реплику, иначе запрашивает карточку у
владельца (`GET /api/federated/channels/by-handle/{handle}`).[^8]

- `POST /api/chats/by-username/{handle}/subscribe` — локальная подписка на
  локальный или удалённый канал. Для удалённого сервер подписчика вызывает
  подписанный `POST /api/federated/channels/subscribe`; владелец проверяет
  `userId` по домену пира, добавляет подписчика (роль `subscriber`, лимит 500)
  и возвращает снимок канала.
- Реплика создаётся/обновляется с `Type=channel`, `RemoteServer` владельца и
  handle `name@owner`; локали пользователи получают роль `subscriber`.
  Догоняющий `/api/federated/sync` и `POST /api/federated/groups` переносят
  описание, `EncryptionMode` и handle; profile-обновления идут подписанным
  `PATCH /api/federated/groups/{id}`, удаление — `DELETE`.
- Посты, правки, реакции и удаления владелец рассылает через `RelayHolders`
  (канал теперь ведёт себя как группа); реплика принимает их
  `SendFederatedMessage` и маскирует автора подписчикам так же, как локальные
  посты. E2EE-посты v4 несут `crypto_box_seal`-конверт и для удалённого
  подписчика; его публичный ключ владелец получает через федеративный прокси.
- Выход из удалённого канала идёт через существующий
  `RemoveChatMember`/`DELETE /api/federated/groups/{id}/members/{userId}`;
  управление ролями и админами удалённых подписчиков в v1 не поддержано.

## Резервирование старых ников

После переименования канала или очистки ника старый handle не освобождается
сразу: он записывается в `channel_handle_reservations` (`handle`, `chat_id`,
`reserved_at`, миграция `00022`) и держится `30` дней
(`ChannelHandleReservationTTL`).[^11] В это время его не может занять другой
канал или новый пользователь (`ErrHandleTaken` / `ErrNicknameTaken`); сам
исходный канал может вернуть свой старый ник, и тогда резервация снимается.
Просроченная резервация лениво удаляется при проверке и больше не блокирует
ник.[^12]

## Просмотры

`message_read_statuses` не растёт с числом подписчиков: для каналов вместо
per-reader строк и `readBy` используется счётчик `messages.view_count`
(миграция `00021`). При `MarkMessagesRead` подписчика двигается watermark
`chat_members.last_read_at`, а `view_count` увеличивается у постов в диапазоне
`(предыдущий watermark, новый]` (кроме собственных постов и системных карточек);
повтор того же watermark ничего не меняет.[^9] Автор получает SSE
`message_views_updated` с новым `viewCount`; в синке счётчик приходит в самом
сообщении по `updated_at` (строки `readUpdates` для каналов не создаются).
Миграция переносит старые channel-статусы в счётчик и удаляет эти строки.[^10]

## Боты как админы

Бот — обычный участник канала с ролью `admin`. Это главный сценарий
использования: CI-алерт в приватный канал.

- `AddChatMember` пускает бота **только** в канал (в группу по-прежнему
  нельзя) и сразу выдаёт роль `admin`;
- `sendBotMessage` умеет канальный режим: проверяет роль, сверяет режим
  шифрования бота с режимом канала (иначе пост был бы нечитаемым) и рассылает
  пост всем подписчикам — SSE, push и снятие tombstone'а скрытого чата;
- `EditBotMessage` / `DeleteBotMessage` имеют такую же канальную ветку;
- Bot API: `getMyChannels`, `getChannelDeviceKeys` (ключи подписчиков, чтобы
  бот мог зашифровать пост);
- SDK: `get_my_channels`, `get_channel_keys`, `get_channel_device_keys`,
  `send_channel_message`, `edit_channel_message` (Python) и `getMyChannels`,
  `getChannelKeys`, `getChannelDeviceKeys`, `sendChannelMessage`,
  `editChannelMessage` (TypeScript). В веб-интерфейсе владелец/админ канала
  может найти и добавить бота-админа в настройках канала (`ChannelBotAdminsSection`),
  бэкенд сразу выдаёт ему роль `admin`.[^18]

Добавлять бота может только владелец канала. Бот постит, но не меняет роли и
не удаляет канал.

Владелец и админы видят в настройках канала его внутренний `ID` с кнопкой
копирования — он нужен для настройки ботов и интеграций. Подписчикам блок не
показывается.[^19]

## Что осталось за рамками v1

- **Тесты.** Покрыты роли, запрет записи подписчику, создание канала, UI
  создания, инвайты, гонка `max_uses`, бот-админ, уникальность ников и ключи
  канала/анонимный `v = 4`.

[^1]: raw/backend-service-channels-2026-12-14.go L44-70 — `CreateChannel` создаёт канал и сажает владельца первым админом.
[^2]: raw/backend-service-channels-2026-12-14.go L96-130 — `SetMemberRole` разрешает менять роли только владельцу и запрещает трогать его строку.
[^3]: raw/backend-service-channels-2026-12-14.go L221-260 — `UpdateChannelProfile` держит описание в 255 рунах и проверяет ник в общем пространстве.
[^4]: raw/backend-service-channels-2026-12-14.go L96-110 — роль владельца неизменяема, повышение и понижение — только владельцем.
[^5]: raw/backend-service-channel-invites-2026-12-14.go L137-200 — `JoinInvite` проверяет состояние инвайта до инкремента, поэтому уже-участник и полный канал не тратят использование.
[^6]: raw/frontend-channel-settings-2026-12-14.tsx L300-400 — секция инвайтов: создание, копирование ссылки и отзыв.
[^7]: raw/backend-service-channel-keys-2026-12-14.go §PutChannelKey L80-132, §validateChannelMessagePayload L244-280; raw/backend-service-channel-anonymity-2026-12-14.go L19-61; raw/frontend-e2ee-chat-encrypt-2026-12-14.ts §encryptChannelPost L124-205.
[^8]: raw/backend-service-channel-federation-2026-12-14.go §FederatedChannelCard L109-120, §SubscribeFederatedChannel L123-153, §CreateFederatedChannel L156-248, §GetChannelByHandle L326-385, §SubscribeChannelByHandle L388-435; raw/backend-transport-federated-channels-2026-12-14.go §registerFederatedChannels L14-55.
[^9]: raw/backend-store-read_statuses-2026-12-14.go §MarkChannelMessagesRead L64-135 — watermark `last_read_at` и инкремент `view_count` без per-reader строк; raw/backend-service-message_read-2026-12-14.go §markChannelMessagesRead L12-46 — SSE `message_views_updated` автору.
[^10]: raw/backend-store-migrations-00021-2026-12-14.go §upMessageViewCount L18-55 — ADD COLUMN `view_count`, backfill и удаление channel-строк `message_read_statuses`.
[^11]: raw/backend-model-channel-handles-2026-12-14.go §ChannelHandleReservationTTL и §ChannelHandleReservation L6-17 — 30-дневная политика и поле `reserved_at`; raw/backend-store-migrations-00022-2026-12-14.go §upChannelHandleReservations L18-27 — таблица резерваций.
[^12]: raw/backend-service-channel-handle-reservations-2026-12-14.go §channelHandleReserved L15-37 — проверка срока, разрешение своему каналу и ленивое удаление; raw/backend-service-channels-2026-12-14b.go §UpdateChannelProfile L240-275 — резервация старого ника и снятие резервации нового.
[^13]: backend/store/chats.go §SearchChannels; backend/service/channel_search.go §SearchChannels, §SearchFederatedChannels; frontend/src/utils/chat.ts §chatTitle, §chatPath, §chatFromPath; frontend/src/routes/join.$token.tsx; frontend/src/routes/channel.$channelId.tsx; frontend/src/components/chat/ChatList.tsx — имя канала, маршрут `/channel/<id>`, кэш после инвайта и иконка канала.
[^14]: backend/transport/chats.go §revoke-chat-invite; frontend/src/components/chat/ChannelSettingsModal.tsx §listInvites — ответ `okStatus()` и фильтрация отозванных ссылок по `revokedAt`.
[^15]: backend/service/channel_search.go §SearchChannels, §searchPeerChannels; backend/transport/chats.go §registerChannelSearch; backend/transport/federated_channels.go §federated-channel-search; frontend/src/hooks/useMessageSearch.ts; frontend/src/components/chat/SearchBox.tsx; frontend/src/hooks/useChatPageState.ts §selectChannelResult — поиск, подписка и клавиатурная навигация.
[^16]: backend/service/channel_keys.go §validateChannelMessagePayload; backend/service/channels.go §ErrChannelPlaintextRequired; backend/transport/errors.go §sentinelErrors; frontend/src/hooks/useMessageSender.ts §isPlaintextChat — публичный канал plaintext, зашифрованные посты отклоняются, приватный E2EE остаётся v4.
[^17]: backend/service/calls.go §StartCall; backend/service/calls_federated.go §HandleFederatedInvite; backend/service/group_calls.go §JoinGroupCall, §GroupCallForChat, §GroupCallByID, §PutGroupCallKey, §LatestGroupCallKey; backend/service/group_calls_federated.go §JoinFederatedGroupCall, §ApplyFederatedGroupCallEvent — звонки в каналах запрещены; frontend/src/components/chat/ChatHeaderSlot.tsx; frontend/src/calls/groupCallAvailability.ts — кнопка звонка скрыта.
[^18]: frontend/src/components/chat/ChannelBotAdminsSection.tsx; frontend/src/components/chat/ChannelSettingsModal.tsx §onAddMember; backend/service/chat_members.go §AddChatMember; sdk/python/fastchat_bot/client.py §edit_channel_message; sdk/typescript/src/index.ts §getChannelDeviceKeys, §editChannelMessage — добавление бота-админа в UI и правка постов канала в SDK.
[^19]: frontend/src/components/chat/ChannelIdSection.tsx; frontend/src/components/chat/ChannelSettingsModal.tsx §canManage — блок ID канала виден только владельцу и админам.
