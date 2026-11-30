---
title: Bot SDKs (TypeScript, Python)
category: Modules
summary: Официальные SDK для Bot API — одинаковый метод-сет, long polling, v3-ключи и ограничение «сначала входящее сообщение» для E2EE.
tags: [module, sdk, typescript, python, bots]
sources: [raw/sdk-typescript-readme-2026-11-30.md, raw/sdk-python-readme-2026-11-30.md]
created: 2026-11-30
updated: 2026-11-30
---

# Bot SDKs (TypeScript, Python)

## Description

Два официальных клиента Bot API: `@fastchat/bot` на TypeScript и `fastchat-bot`
на Python (stdlib HTTP + PyNaCl для E2EE).[^1] Метод-сет совпадает: `getMe`,
`getUpdates`, `sendMessage`, `editMessageText`, `deleteMessage`, `getChat`,
`sendChatAction`, `uploadFile`, `sendFile`, `downloadFile`, `sendLocation`,
`answerCallbackQuery`, `enableE2EE`, `getUserDeviceKeys` плюс обработчики
сообщений и callbacks.[^2]

## Transport model

SDK поддерживают только long polling — webhook'ов нет.[^3] TypeScript-клиент
запускается `start()`/`stop()` и сам держит цикл опроса, вызывая `onMessage` и
`onCallbackQuery`; Python-клиент делает то же через `run(on_message=…,
on_callback=…)`.[^4]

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

## Appearances in Sources

- `raw/sdk-typescript-readme-2026-11-30.md` L11-38 — пример и метод-сет.
- `raw/sdk-typescript-readme-2026-11-30.md` L40-81 — v3, breaking changes, файлы.
- `raw/sdk-python-readme-2026-11-30.md` L17-61 — методы, E2EE, breaking changes.

## Related Concepts

- [[api-bot-api](pages/api-bot-api.md)] — серверный контракт, который эти SDK оборачивают.
- [[mod-bots](pages/mod-bots.md)] — бот-платформа и Bot API.
- [[mod-e2ee](pages/mod-e2ee.md)] — модель ключей, из которой следует ограничение проактивной отправки.

[^1]: raw/sdk-typescript-readme-2026-11-30.md L1-3 — "# @fastchat/bot" и "TypeScript SDK for the Fast Chat Bot API."
[^2]: raw/sdk-typescript-readme-2026-11-30.md L20-38 — "## API" и "`start(signal?)`"
[^3]: raw/sdk-typescript-readme-2026-11-30.md L41 — "The SDK only supports long polling."
[^4]: raw/sdk-python-readme-2026-11-30.md L33 — "run(on_message=..., on_callback=..., stop=..., initial_offset=0)"
[^5]: raw/sdk-typescript-readme-2026-11-30.md L33-42 — "Call" ... "`enableE2EE()` once and persist both returned keys"
[^6]: raw/sdk-typescript-readme-2026-11-30.md L14-64 — "An E2EE bot can only send proactively to a chat after it has received a" ... "sendMessage" ... "rejects such an attempt with `BotApiError`"
[^7]: raw/sdk-typescript-readme-2026-11-30.md L57-60 — "A legacy E2EE bot (no identity) cannot be upgraded by calling `enableE2EE()`" ... "the server accepts it at the same version."
[^8]: raw/sdk-typescript-readme-2026-11-30.md L69 — "`sendEncryptedFile` uploads ciphertext with the plaintext hash" ... "decrypt it with `decryptFileBytes`"
[^9]: raw/sdk-typescript-readme-2026-11-30.md L73-85 — "`send()` chooses plaintext or E2EE from the bot mode." ... "delegate to the same mode-aware path."
