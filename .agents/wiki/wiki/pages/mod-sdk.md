---
title: Bot SDKs (TypeScript, Python)
category: Modules
summary: Официальные SDK для Bot API — одинаковый метод-сет, long polling, v3-ключи, каналы v4 (отправка и правка постов), потоковые большие файлы FCFILE01 и ограничение «сначала входящее сообщение» для E2EE.
tags: [module, sdk, typescript, python, bots, channels]
sources: [raw/sdk-typescript-readme-2026-11-30.md, raw/sdk-python-readme-2026-11-30.md, raw/sdk-python-client-2026-12-01.py, raw/sdk-typescript-package-2026-12-01.json, raw/sdk-typescript-biome-2026-12-01.json, raw/ci-2026-12-01.yml, raw/ruff-2026-12-01.toml, raw/Makefile-2026-12-01.mk, sdk/typescript/README.md, sdk/python/README.md, sdk/typescript/src/index.ts, sdk/typescript/src/crypto.ts, sdk/python/fastchat_bot/client.py, sdk/python/fastchat_bot/crypto.py]
created: 2026-11-30
updated: 2026-12-16
---

# Bot SDKs (TypeScript, Python)

## Description

Два официальных клиента Bot API: `@fastchat/bot` на TypeScript и `fastchat-bot`
на Python (stdlib HTTP + PyNaCl для E2EE).[^1] Метод-сет совпадает: `getMe`,
`getUpdates`, `sendMessage`, `editMessageText`, `deleteMessage`, `getChat`,
`sendChatAction`, `uploadFile`, `sendFile`, `downloadFile`, `sendLocation`,
`answerCallbackQuery`, `enableE2EE`, `getUserDeviceKeys`, `getMyChannels`,
`getChannelKeys`, `getChannelDeviceKeys`, `sendChannelMessage`,
`editChannelMessage` плюс обработчики сообщений и callbacks.[^2][^13]

## Transport model

SDK поддерживают только long polling — webhook'ов нет.[^3] TypeScript-клиент
запускается `start()`/`stop()` и сам держит цикл опроса, вызывая `onMessage` и
`onCallbackQuery`; Python-клиент делает то же через `run(on_message=…,
on_callback=…)`.[^4]

Python-клиент принимает только абсолютный `http(s)` `base_url`: схема и наличие
хоста проверяются в конструкторе, иначе `urllib` мог бы открыть `file:`-URL.[^10]

## E2EE и ключи

`enableE2EE()` возвращает обе пары — `encryptionKey` и `identityKey`; их нужно
сохранить самому, SDK приватные ключи не персистит.[^5] Без сохранённых ключей
следующий запуск создаст новые, а у получателей останутся старые пины.

**Ограничение, вытекающее из модели ключей:** E2EE-бот может писать проактивно
только в чат, из которого уже получил сообщение — до этого мастер-ключ
собеседника неизвестен. `sendMessage` в такой ситуации отклоняется `BotApiError`,
а не отправляет plaintext.[^6]

Легаси E2EE-бота (без identity) нельзя «обновить» повторным `enableE2EE()`: он
сгенерирует новую пару шифрования. Правильный путь — вручную `PUT
/api/bot-api/encryption-key` с **существующим** `publicKey` и новым
`identityPublicKey`; сервер примет это на той же версии.[^7]

## Файлы и локации

`sendEncryptedFile` загружает шифротекст вместе с plaintext-хешем и отправляет
`fileKeys`/`fileMeta`, ключёванные хешем; `downloadFile` возвращает шифротекст,
который расшифровывается `decryptFileBytes`.[^8] Локации едут внутри
зашифрованного содержимого `sendMessage`.

Единый `send()` выбирает plaintext или E2EE по режиму бота и сам загружает/шифрует
файлы; `sendEncryptedFile` остался совместимой обёрткой, а `sendFile`/
`sendLocation` идут тем же mode-aware путём.[^9]

Файлы обоих SDK используют потоковый формат `FCFILE01` (4 МиБ чанки; legacy
whole-file AEAD принимается при расшифровке) и умеют работать с большими файлами
без буферизации целиком:[^14]

- **Python:** `upload_file_stream`, `upload_file_path`, `upload_encrypted_file`
  (один открытый дескриптор, проверка неизменности файла, cross-check
  `size`/`plaintext_hash`) и `download_file_to` (атомарная замена через временный
  файл, лимит `max_bytes`); `upload_file` и `download_file` остаются
  memory-buffered.
- **TypeScript (Node):** `uploadFileStream` с точным `Content-Length`,
  `uploadFilePath`, `uploadEncryptedFile` и `downloadFileTo`; `node:`-модули
  подгружаются динамически и не попадают в браузерный бандл. В браузере
  convenience-методы (`uploadFile`, `downloadFile`, `send` с `BotFileInput`)
  по-прежнему буферизуют файл в памяти, поэтому большие файлы идут через
  веб-приложение.
- **Ключи и хеши:** одинаковые вложения в одном E2EE-сообщении переиспользуют
  один `fileKey` по plaintext-хешу; переданный вызывающим plaintext hash
  нормализуется в lowercase и проверяется как 64 hex-символа до запроса.[^14]

## Каналы

Бот-админ канала может работать с ним через оба SDK: `getMyChannels()` /
`get_my_channels()` перечисляет каналы бота, `getChannelKeys` /
`get_channel_keys` отдаёт версии канала, `getChannelDeviceKeys` /
`get_channel_device_keys` — ключи подписчиков и админов. `sendChannelMessage` /
`send_channel_message` и `editChannelMessage` / `edit_channel_message`:
- для публичного `server`-канала идут обычным plaintext-путём send/edit;
- для приватного `e2ee`-канала строят анонимный `v4`: SDK собирает админов из
  `getMyChannels`, при необходимости публикует/открывает канальный ключ,
  запечатывает ключ поста всем подписчикам и автор-конверт только админам;
  правка использует тот же `messageId` в binding, что и исходный пост.[^13]

Generic `editMessageText` / `edit_message_text` в E2EE-режиме тоже умеет
править пост канала: если `chat_id` не найден среди личных чатов
(`chat_users`), клиент пробует канальный контекст; для неизвестного личного
чата ошибка остаётся прежней.

## Static checks

TypeScript SDK проходит `biome lint` (конфиг рядом с пакетом), `npm audit
--omit=dev` на runtime-зависимости и CodeQL по JS/TS; сборка `tsc` остаётся
обязательной, потому что `node --test` запускается уже по `dist/`.[^11]

Python-модули проверяются `ruff` с наборами `F`, `B`, `BLE`, `S` (Bandit),
`SIM`, `RUF`; Python SDK дополнительно проходит `mypy` в режиме
`--ignore-missing-imports --check-untyped-defs`.[^12] Hermes-плагин из mypy
исключён: он импортирует `gateway.*` и `hermes_*`, которых нет вне установки
Hermes, но ruff его разбирает и проверяет на security-правила.

## Appearances in Sources

- `raw/sdk-typescript-readme-2026-11-30.md` L11-38 — пример и метод-сет.
- `raw/sdk-typescript-readme-2026-11-30.md` L40-81 — v3, breaking changes, файлы.
- `raw/sdk-python-readme-2026-11-30.md` L17-61 — методы, E2EE, breaking changes.
- `raw/sdk-python-client-2026-12-01.py` L81-97 — конструктор `BotClient` и проверка `base_url`.
- `raw/sdk-typescript-package-2026-12-01.json` L21-31 — скрипт `lint` и `@biomejs/biome`.
- `raw/ruff-2026-12-01.toml` L1-41 — наборы правил и per-file ignores.
- `raw/ci-2026-12-01.yml` L179-207 — lint/audit SDK в CI.

## Related Concepts

- [[api-bot-api](pages/api-bot-api.md)] — серверный контракт, который эти SDK оборачивают.
- [[mod-bots](pages/mod-bots.md)] — бот-платформа и Bot API.
- [[mod-e2ee](pages/mod-e2ee.md)] — модель ключей, из которой следует ограничение проактивной отправки.
- [[flow-bot-message](pages/flow-bot-message.md)] — long-poll цикл на серверной стороне.

[^1]: raw/sdk-typescript-readme-2026-11-30.md L1-3 — "# @fastchat/bot" и "TypeScript SDK for the Fast Chat Bot API."
[^2]: raw/sdk-typescript-readme-2026-11-30.md L20-38 — "## API" и "`start(signal?)`"
[^3]: raw/sdk-typescript-readme-2026-11-30.md L41 — "The SDK only supports long polling."
[^4]: raw/sdk-python-readme-2026-11-30.md L33 — "run(on_message=..., on_callback=..., stop=..., initial_offset=0)"
[^5]: raw/sdk-typescript-readme-2026-11-30.md L33-42 — "Call" ... "`enableE2EE()` once and persist both returned keys"
[^6]: raw/sdk-typescript-readme-2026-11-30.md L14-64 — "An E2EE bot can only send proactively to a chat after it has received a" ... "sendMessage" ... "rejects such an attempt with `BotApiError`"
[^7]: raw/sdk-typescript-readme-2026-11-30.md L57-60 — "A legacy E2EE bot (no identity) cannot be upgraded by calling `enableE2EE()`" ... "the server accepts it at the same version."
[^8]: raw/sdk-typescript-readme-2026-11-30.md L69 — "`sendEncryptedFile` uploads ciphertext with the plaintext hash" ... "decrypt it with `decryptFileBytes`"
[^9]: raw/sdk-typescript-readme-2026-11-30.md L73-85 — "`send()` chooses plaintext or E2EE from the bot mode." ... "delegate to the same mode-aware path."
[^10]: raw/sdk-python-client-2026-12-01.py L91-97 — "parsed_base.scheme not in {"http", "https"} or not parsed_base.netloc" ... "base_url must be an absolute http(s) URL".
[^11]: raw/sdk-typescript-package-2026-12-01.json L21-31 — `"lint": "biome lint"` и devDependency `@biomejs/biome`; raw/ci-2026-12-01.yml L182-193 — lint/audit/test.
[^12]: raw/ruff-2026-12-01.toml L17-33 — `select` включает `B`, `BLE`, `S`, `SIM`, `RUF`; raw/Makefile-2026-12-01.mk L233-239 — `ruff` и `mypy`.
[^13]: sdk/typescript/src/index.ts §getMyChannels, §getChannelKeys, §getChannelDeviceKeys, §sendChannelMessage, §editChannelMessage; sdk/python/fastchat_bot/client.py §get_my_channels, §get_channel_keys, §get_channel_device_keys, §send_channel_message, §edit_channel_message; docs/sdk-conformance.md — канальные методы в обоих SDK.

[^14]: sdk/python/fastchat_bot/client.py §upload_file_stream, §upload_file_path, §upload_encrypted_file, §download_file_to, §_prepare_files, §_normalize_plaintext_hash; sdk/typescript/src/index.ts §uploadFileStream, §uploadFilePath, §uploadEncryptedFile, §downloadFileTo, §send, §normalizePlaintextHash; sdk/python/fastchat_bot/crypto.py §iter_encrypt_file/iter_decrypt_file; sdk/typescript/src/crypto.ts §encryptFileChunks/decryptFileChunks; sdk/typescript/README.md §Large files and memory limits; sdk/python/README.md §Files — потоковые API и FCFILE01.
