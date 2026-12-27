---
title: True author anonymity in channels (variant B)
category: Modules
summary: Настоящая анонимность автора в E2EE-каналах — ключ канала Ed25519+X25519, подпись поста ключом канала, crypto_box_seal для подписчиков, автор отдельным конвертом админам, ротация при смене админов и скрытие автора в API/push для подписчиков.
tags: [module, e2ee, channels, anonymity, crypto_box_seal]
sources: [raw/backend-service-channel-keys-2026-12-14.go, raw/backend-service-channel-anonymity-2026-12-14.go, raw/backend-store-channel-keys-2026-12-14.go, raw/backend-model-channel-keys-2026-12-14.go, raw/frontend-e2ee-chat-encrypt-2026-12-14.ts, raw/frontend-e2ee-channelKeys-2026-12-14.ts, raw/frontend-e2ee-crypto-2026-12-14.ts, raw/sdk-python-crypto-2026-12-14.py, raw/backend-service-messages-2026-12-14.go]
created: 2026-12-14
updated: 2026-12-27
---

# True author anonymity in channels (variant B)

## Status

**Вариант B реализован.** Новые посты в E2EE-каналах уходят в формате payload
`v = 4`: содержимое подписано **ключом канала**, ключ сообщения запечатан
`crypto_box_seal` каждому подписчику, а личность автора лежит отдельным
конвертом только админам.[^1] Сервер отказывается принимать в E2EE-канал
plaintext или старый `v = 3` и требует актуальную версию ключа канала.[^2]

Уже опубликованные `v = 3` посты по-прежнему расшифровываются клиентами (их
нельзя переписать без миграции истории), но новых в `v = 3` в E2EE-канал не
принять. Для подписчика сервер также вырезает `fromId`/`fromNick` (и автора в
превью ответа/треде/синке/SSE), а push для канала подписывается именем канала,
а не автора.[^3]

## Ключ канала

Ключ канала — отдельная на канал пара Ed25519 (подпись постов) + X25519
(идентификатор версии): `version`, `signPublicKey`, `boxPublicKey`, запечатанные
приватные половины `envelopes` для админов и подпись издателя
(`publisherKey`/`publisherIdentityKey`/`publisherIdentitySig`). Хранится в
таблице `channel_keys` (миграция `00020`), версии монотонны.[^4]

- `GET /api/chats/{id}/channel-keys` — все версии; подписчик получает только
  публичные ключи (без `createdBy`/`publisher*`, чтобы не раскрыть активного
  админа), владелец/админ — ещё и конверты.
- `PUT /api/chats/{id}/channel-keys` — публикация новой версии только
  владельцем/админом; все получатели конвертов обязаны быть админами канала.
- При понижении или удалении админа сервер помечает канал
  `key_rotation_required` (миграция `00026`): новые посты с прежней версией
  ключа отклоняются, пока не опубликована новая версия.[^8]

Анонимность в API закрыта на всех путях: `lastMessage` в `GET /api/chats`,
chat-level SSE и sync маскируется для подписчика; typing в E2EE-канале не
рассылается вовсе (ни активный, ни stop, и для федеративного typing);
`create-thread` возвращает замаскированный тред, федеративные
`thread_created` тоже маскируются.[^8]
- Бот-админ использует `POST /api/bot-api/getChannelKeys` и
  `PUT /api/bot-api/channel-key`.

Клиент сам следит за ротацией: `loadOrRotateChannelKey` сверяет список
`keyId` в конвертах с текущим составом админов и публикует новую версию при
повышении/понижении/удалении админа и добавлении бота-админа; те же вызовы
best-effort делаются после смены ролей в настройках канала.[^5] Приватные
половины не покидают конверты админов; подписчику они недоступны.

## Формат поста v4

1. AAD содержимого — `chatId|messageId|channel|threadId`: `fromId` в AAD больше
   не входит, иначе автор был бы привязан к шифротексту.
2. Ключ сообщения (32 байта) запечатывается `crypto_box_seal` под публичный
   ключ каждого участника канала; конверт не требует sender key.
3. Подпись канала Ed25519 покрывает `channelPostBinding`:
   AAD, номер версии ключа, оба публичных ключа канала, nonce и шифротекст.
   Любой подписчик проверяет, что пост принадлежит каналу, но не узнаёт админа.
4. Автор `{authorId, identityKey, identitySig}` подписан своей identity поверх
   того же binding и запечатан `crypto_box_seal` в `authorEnvelopes` только
   админам; админ открывает свой конверт и пиннит identity через TOFU.[^6]
5. Боты-админы используют те же примитивы: SDK получает ключ канала из
   конверта, подписывает им пост и кладёт автора в админский конверт.[^7]

Модерация (`admin-list-messages`) намеренно видит автора анонимного поста: это
решение политики модерации, а не утечка подписчику.

## Что осталось

- Старые `v = 3` посты сохраняют видимого автора в payload; если история канала
  должна быть полностью анонимной, её нужно публиковать заново. Новые посты
  принимаются только в `v = 4`.
- Федерация каналов (`@handle@domain`, реплики) и замена per-reader `readBy` на
  `view_count` уже реализованы; см. [[mod-channels](pages/mod-channels.md)].

## Связанное

- [[mod-channels](pages/mod-channels.md)] — каналы, роли, инвайты и режимы шифрования.
- [[mod-e2ee-crypto](pages/mod-e2ee-crypto.md)] — примитивы v3 и новые channel-обёртки.
- [[mod-group-calls](pages/mod-group-calls.md)] — образец версионированных конвертов ключа.
- [[mod-bots](pages/mod-bots.md)] — боты-админы каналов.
- [[mod-sdk](pages/mod-sdk.md)] — Python/TypeScript SDK.

[^1]: raw/backend-service-channel-keys-2026-12-14.go §PutChannelKey L80-132 — публикация версии ключа канала с конвертами только для админов; raw/frontend-e2ee-chat-encrypt-2026-12-14.ts §encryptChannelPost L124-205 — подпись поста ключом канала, sealed-конверты содержимого и автора.
[^2]: raw/backend-service-channel-keys-2026-12-14.go §validateChannelMessagePayload L244-280 — `ErrChannelPayloadRequired` для `v = 3`, проверка последней версии ключа и совпадения публичных ключей; raw/backend-service-messages-2026-12-14.go §ValidateEncryptedPayload L230-360 — разбор `v = 4`.
[^3]: raw/backend-service-channel-anonymity-2026-12-14.go §maskChannelMessageForViewer L19-39 — подписчику вычищаются `fromId`/`fromNick` и автор превью ответа; §maskChannelThreadForViewer L41-49 и §maskChannelLastMessageForViewer L51-61 — треды и превью чата.
[^4]: raw/backend-model-channel-keys-2026-12-14.go §ChannelKey L8-28 — поля версии, публичных ключей, конвертов и издателя; raw/backend-store-channel-keys-2026-12-14.go §PutChannelKey L18-59 — монотонная версия и транзакционная вставка.
[^5]: raw/frontend-e2ee-channelKeys-2026-12-14.ts §loadOrRotateChannelKey L229-290 — проверка состава админов, ротация при изменении и повтор при 409.
[^6]: raw/frontend-e2ee-crypto-2026-12-14.ts §channelPostBinding L80-102, §generateChannelKeyPair L216-236, §sealChannelBoxBytes L293-310; raw/frontend-e2ee-chat-encrypt-2026-12-14.ts §encryptChannelPost L124-205 — формат `v = 4` и author-конверты.
[^7]: raw/sdk-python-crypto-2026-12-14.py §generate_channel_key L119-127, §open_channel_key L180-227, §encrypt_channel_content L229-310 — те же примитивы в Python SDK; TypeScript SDK экспортирует зеркальные функции.

[^8]: backend/service/channel_keys.go §ChannelKeys, §PutChannelKey, §validateChannelMessagePayload; backend/service/chat_views.go §enrichChatFromNicks; backend/service/typing.go §HandleTyping; backend/service/message_threads.go §CreateThread; backend/model/types.go §Chat.KeyRotationRequired; backend/store/migrations/00026_chat_key_rotation.go.
