---
title: E2EE primitives (client)
category: Modules
summary: Криптографические примитивы клиента — конверты crypto_box_easy, подпись sender-binding, XChaCha20-Poly1305 для содержимого, crypto_box_seal и формат анонимного channel payload v4.
tags: [module, e2ee, crypto, libsodium, envelopes, channels]
sources: [raw/frontend-e2ee-crypto-2026-11-30.ts, raw/frontend-e2ee-crypto-2026-12-14.ts, packages/shared/src/e2ee/file-crypto.ts, sdk/python/fastchat_bot/crypto.py, sdk/typescript/src/crypto.ts]
created: 2026-11-30
updated: 2026-12-16
---

# E2EE primitives (client)

## Description

`packages/shared/src/e2ee/crypto.ts` — реализация протокола поверх порта
`CryptoPort`; `frontend/src/e2ee/crypto.ts` — её реэкспорт. Веб-адаптер в
`frontend/src/platform/crypto.ts` оборачивает libsodium/WebCrypto: генерация пар,
конверты для ключа сообщения, шифрование содержимого и подпись привязки
отправителя.[^1] См. [[mod-shared](pages/mod-shared.md)]. Всё остальное
(ключевая модель, бэкап, лок) строится на этих примитивах.

## Message payload v3

Снаружи сообщение выглядит как `EncryptedPayload` версии 3: nonce содержимого,
публичный ключ отправителя (`senderKey`), identity-ключ, подпись `identitySig`,
опциональная `identityChain` и массив конвертов.[^2] Конверт — это `keyId`,
`keyVersion`, per-recipient `nonce` и `box` (base64 `crypto_box_easy` ключа
сообщения).[^3]

## Envelope sealing

`sealMessageKey` запечатывает ключ сообщения для каждого участника его публичным
X25519-ключом и **приватным ключом отправителя**: так получатель может открыть
конверт только если автор действительно тот, за кого себя выдаёт.[^4]
`openMessageKeyV2` делает обратное — публичный ключ отправителя плюс приватный
ключ получателя; отсутствие nonce в конверте — явная ошибка, а не тихий откат.[^5]

## Sender binding

Identity-подпись покрывает строку `${aad}|${senderKey}`: она подтверждает, что
владелец identity-ключа ручается именно за этот sender-ключ в этом чате и
сообщении.[^6] Проверка возвращает `false` на любое исключение проверки подписи,
а не бросает наружу.[^7]

## Content encryption

Содержимое — `MessageContent`, сериализованный в JSON и зашифрованный
XChaCha20-Poly1305 с AAD; версия контейнера — 1.[^8] Внутри лежат текст, inline
markup, координаты, превью ответа, `fileKeys` и `fileMeta`.[^9] Метаданные файла
хранятся по ключу **plaintext-хеша**, потому что сервер выдаёт разный `fileId`
одному и тому же содержимому у разных аккаунтов.[^10] Один blob означает, что
сервер не видит ни текст, ни локацию, ни имена файлов.

## File encryption (FCFILE01)

Файлы шифруются отдельно от содержимого сообщения тем же XChaCha20-Poly1305,
но потоковым форматом `FCFILE01`, общим для веба/shared, Python- и
TypeScript-SDK: 8-байтовый magic, затем последовательность записей
`[uint32 BE ciphertext_len][ciphertext]`.[^14] Открытый текст режется на чанки
`FILE_CHUNK_SIZE = 4 МиБ`: все чанки, кроме последнего, ровно 4 МиБ, последний
короче — включая пустой терминальный чанк для пустого файла и файла, кратного
4 МиБ. Nonce чанка `i` — базовый 24-байтовый nonce с XOR `uint64 BE i` в
последние 8 байт, AAD — `MAGIC || uint64 BE i`. Шифрование и расшифровка идут
чанками без загрузки файла целиком; при отсутствии magic decrypt по-прежнему
принимает legacy whole-file AEAD.[^14]

## Channel payload v4

Для приватных каналов добавлен анонимный формат `EncryptedPayloadV4`: вместо
`fromId` в AAD используется `channelAAD` (`chatId|messageId|channel|threadId`),
ключ сообщения запечатывается `crypto_box_seal` под ключ каждого участника, а
подпись канала Ed25519 покрывает `channelPostBinding` (AAD, версия и публичные
ключи канала, nonce, шифротекст). Автор `{authorId, identityKey, identitySig}`
подписан своей identity и запечатан отдельными конвертами только админам.[^12]

## Base64 compatibility

Сервер хранит ключи в padded StdEncoding, а libsodium выдаёт URL-safe unpadded
текст, поэтому `decodeBase64` принимает оба варианта, а `samePublicKey` сравнивает
декодированные байты и при ошибке декодирования откатывается к строковому
сравнению.[^11] Сами функции живут в `packages/shared/src/utils/base64.ts`;
`e2ee/crypto.ts` импортирует и реэкспортирует их, а `frontend/src/utils/base64.ts`
остаётся совместимым реэкспортом — так `utils` не зависит от `e2ee` и не образует
цикл модулей.[^13]

## Appearances in Sources

- `raw/frontend-e2ee-crypto-2026-11-30.ts` L7-24 — формы payload и конверта.
- `raw/frontend-e2ee-crypto-2026-11-30.ts` L129-175 — запечатывание и открытие.
- `raw/frontend-e2ee-crypto-2026-11-30.ts` L177-254 — содержимое и файлы.

## Related Concepts

- [[mod-e2ee-keystore](pages/mod-e2ee-keystore.md)] — откуда берутся пары и как они защищены локально.
- [[mod-e2ee](pages/mod-e2ee.md)] — модель E2EE v3 на уровне системы.
- [[dec-account-master-key](pages/dec-account-master-key.md)] — почему ключ один на аккаунт.

[^12]: raw/frontend-e2ee-crypto-2026-12-14.ts §channelAAD L62-95, §generateChannelKeyPair L216-236, §verifyChannelPost L247-262, §sealChannelBoxBytes L293-310 — примитивы анонимного канала.

[^1]: raw/frontend-e2ee-crypto-2026-11-30.ts §imports L1-5 — "libsodium-wrappers" и "file-crypto"
[^2]: raw/frontend-e2ee-crypto-2026-11-30.ts §EncryptedPayload L14-24 — "export interface EncryptedPayload {" ... "envelopes: Envelope[];"
[^3]: raw/frontend-e2ee-crypto-2026-11-30.ts §Envelope L7-12 — "box: string; // base64 crypto_box_easy(message key)" и "nonce: string; // base64 per-recipient nonce"
[^4]: raw/frontend-e2ee-crypto-2026-11-30.ts §sealMessageKey L129-131 — "sealMessageKey wraps the message key for every participant's master" ... "The sender's private key authenticates the envelope."
[^5]: raw/frontend-e2ee-crypto-2026-11-30.ts §openMessageKeyV2 L157-167 — "openMessageKeyV2" и "missing envelope nonce"
[^6]: raw/frontend-e2ee-crypto-2026-11-30.ts §signSenderBinding L69-71 — "signSenderBinding signs the device key together with the message binding." ... "this particular sender key in this particular chat/message."
[^7]: raw/frontend-e2ee-crypto-2026-11-30.ts §verifySenderBinding L86-101 — "export async function verifySenderBinding(" ... "return false;"
[^8]: raw/frontend-e2ee-crypto-2026-11-30.ts §encryptContent L212-236 — "export async function encryptContent(" ... "v: 1,"
[^9]: raw/frontend-e2ee-crypto-2026-11-30.ts §MessageContent L187-202 — "MessageContent holds every sensitive field of a message." ... "fileMeta?: Record<string, FileMeta>;"
[^10]: raw/frontend-e2ee-crypto-2026-11-30.ts §MessageContent L198-200 — "fileMeta maps the plaintext hash of a file to its metadata." и "content for every account."
[^11]: raw/frontend-e2ee-crypto-2026-11-30.ts §decodeBase64 L117-127 — "Server-stored keys use padded standard base64" ... "Uint8Array.from(binary"
[^13]: packages/shared/src/utils/base64.ts; packages/shared/src/e2ee/crypto.ts; frontend/src/utils/base64.ts — общий leaf-модуль base64 и реэкспорты для веба.

[^14]: packages/shared/src/e2ee/file-crypto.ts §FILE_MAGIC/FILE_CHUNK_SIZE, §hashAndEncryptFileBlob, §decryptFileBlob; sdk/python/fastchat_bot/crypto.py §iter_encrypt_file/iter_decrypt_file; sdk/typescript/src/crypto.ts §encryptFileChunks/decryptFileChunks — общий chunked-формат FCFILE01, AAD/nonce по индексу чанка и legacy fallback.
