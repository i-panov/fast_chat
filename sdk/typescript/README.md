# @fastchat/bot

TypeScript SDK for the Fast Chat Bot API.

```ts
import { BotClient } from "@fastchat/bot";

const bot = new BotClient({
  token: process.env.FASTCHAT_BOT_TOKEN!,
  baseUrl: "http://localhost:8080",
});

bot.onMessage(async (message) => {
  await bot.sendMessage(message.chatId, `Эхо: ${message.text}`);
});

await bot.start();
```

## API

- `getMe()`
- `setDisplayName(name)` — rename the bot (1–64 characters)
- `getUpdates({ offset, limit, timeout })`
- `sendMessage(chatId, text, { replyMarkup })`
- `editMessageText(chatId, messageId, text, { replyMarkup })`
- `deleteMessage(chatId, messageId)`
- `getChat(chatId)`
- `sendChatAction(chatId, action)`
- `uploadFile(data, filename, mimeType?)`
- `uploadFileStream(source, filename, mimeType?, { size, encrypted?, hash? })` — Node-only streaming upload with exact `Content-Length`; `source` is an async/sync iterable of `Uint8Array`
- `uploadFilePath(path, filename?, mimeType?)` — Node-only streaming plaintext upload from disk
- `uploadEncryptedFile(pathOrSource, { fileKey?, plaintextHash?, size? })` — Node-only streaming hash + chunked `FCFILE01` encrypt + upload; paths are opened once, generic streams require `plaintextHash` and `size`; returns `{ file, fileKey, plaintextHash }`
- `sendFile(chatId, fileId, caption?)`
- `downloadFile(fileId, maxBytes?)` — buffers the response in memory; optional `maxBytes` rejects larger files (`BotApiError("file is too large")`)
- `downloadFileTo(fileId, destinationPath, maxBytes?)` — Node-only streaming download to disk; writes a temporary file in the destination directory and renames atomically after a complete, within-limit download
- `sendLocation(chatId, latitude, longitude)`
- `answerCallbackQuery(id, text?, showAlert?)`
- `enableE2EE({ encryptionKey?, identityKey? }?)` — returns `{ encryptionKey, identityKey }`; pass pre-generated keys saved by the caller first so a lost `PUT` response is retryable
- `getUserDeviceKeys(userId)` — also checks the returned device key against the pinned recipient key
- `getMyChannels()` — channels where the bot is an admin
- `getChannelKeys(chatId)` — published E2EE channel key versions
- `getChannelDeviceKeys(chatId)` — subscriber/admin device keys of a channel
- `sendChannelMessage(chatId, text, { replyMarkup, files, fileKeys, fileMeta })` — plaintext or anonymous v4 post; `files` may contain raw `BotFileInput` items or uploaded file ids
- `editChannelMessage(chatId, messageId, text, { replyMarkup })` — edit a channel post
- `onMessage(handler)`
- `onCallbackQuery(handler)`
- `start(signal?)`
- `stop()`

The SDK only supports long polling. Bot chats are plaintext by default. Call
`enableE2EE()` once and persist both returned keys (`encryptionKey` and
`identityKey`) to switch existing and new bot chats to encrypted text,
encrypted inline keyboards, encrypted callback data, files and locations
(file keys and metadata travel inside the encrypted content). To save the
private halves before registering them, generate a pair with
`generateEncryptionKeyPair()` / `generateSigningKeyPair()`, persist it, then
call `enableE2EE({ encryptionKey, identityKey })`; retrying the same pair after
a lost response is safe.

### Client options and E2EE trust model

- `timeoutMs` — per-request fetch timeout (default 30000; long polling adds the
  server timeout).
- `onError` — receives polling/handler transport errors (defaults to
  `console.error`).
- `peerIdentityPins` / `onPeerIdentityPins` / `onPeerIdentityChanged` —
  persistent TOFU pinning. The first authenticated v3 message from a peer pins
  its `identityKey` and `senderKey`; later changes fail closed (`undecryptable`
  with a reason and an identity-change callback). Recipient device keys
  returned by `getUserDeviceKeys` are pinned on first send and a mismatch
  rejects the send with `BotApiError` plus an identity-change callback.
  Persist the value passed to `onPeerIdentityPins` yourself (same pattern as
  `onOffset`), keyed by peer user id:
  `{ "user:id": { "identityKey": "...", "senderKey": "..." } }`.
  First contact is still trust-on-first-use: a malicious server can substitute
  a key before the first authenticated contact, and the SDK has no signed
  rotation chain for bot chats, so clearing a changed pin is a manual
  operator action. Channel key helpers accept optional pinned keys
  (`openChannelKey(..., { pinnedPublisherIdentityKey })`,
  `decryptChannelContent(..., { pinnedSignPublicKey, pinnedBoxPublicKey })`),
  but `BotClient` does not persist channel-key pins itself.
- Authenticated callback data uses `fcbenc:v2:` (XChaCha20-Poly1305 with a key
  derived from the bot identity key, AAD bound to `chatId|messageId`). An E2EE
  bot rejects plaintext callbacks and legacy unauthenticated `fcbenc:` callbacks
  from the server (`undecryptable`), and marks plaintext messages in E2EE mode
  with `unencrypted: true`. Standalone `encryptCallbackData` without
  `identityKey`/`binding` still emits the deprecated legacy seal format for
  existing callers; do not use it for privileged callback actions.

Messages use payload v3: one envelope per participant's master key,
`crypto_box_easy`, Ed25519 identity signature and AAD
`chatId|messageId|fromId|threadId`. Legacy v1/v2 payloads are rejected.

### Breaking changes (v3)

- `enableE2EE()` returns `{ encryptionKey, identityKey }`. The deprecated
  `publicKey`/`privateKey` aliases still point at the encryption pair.
- `encryptBotReply`/`decryptBotMessage` require the identity key and message
  binding; callers that pass only the encryption key must be updated.
- A legacy E2EE bot (no identity) cannot be upgraded by calling `enableE2EE()`
  again: it generates a new encryption pair. Send `PUT
  /api/bot-api/encryption-key` manually with the **existing** `publicKey` and a
  new `identityPublicKey`; the server accepts it at the same version.

An E2EE bot can only send proactively to a chat after it has received a
message from that chat: the recipient's master key is unknown before that.
`sendMessage` rejects such an attempt with `BotApiError` instead of sending
plaintext.

## Encrypted files

Files use the chunked `FCFILE01` AEAD format (4 MiB plaintext chunks) shared with the Python SDK and web client; legacy whole-file ciphertext is still accepted by `decryptFileBytes`. Streaming decryption of legacy whole-file ciphertext is bounded by `maxLegacyBytes` (64 MiB by default) because the legacy format must be verified in one piece.

`sendEncryptedFile` uploads ciphertext with the plaintext hash and sends hash-keyed `fileKeys`/`fileMeta`. `downloadFile` returns ciphertext and buffers the whole response in memory (no default size limit); pass `maxBytes` to cap it, decrypt with `decryptFileBytes` and the matching key, or use Node-only `downloadFileTo` for large files. Locations travel in encrypted `sendMessage` content.

### Large files and memory limits

The convenience helpers `send`, `sendEncryptedFile`, `sendChannelMessage` with
raw `BotFileInput` items, and `downloadFile` read/process whole files in
memory. Browser `fetch` and `Blob` APIs also buffer the request body, so a
multi-gigabyte file does not fit in browser memory; use the web application's
file download/upload path there.

In Node (v26+), stream large files instead:

```ts
import { statSync } from "node:fs";

const path = "/path/build.tar.gz";
const size = statSync(path).size;
const { file, fileKey, plaintextHash } = await bot.uploadEncryptedFile(path);
await bot.sendChannelMessage(channelId, "build", {
  files: [file.id],
  fileKeys: { [plaintextHash]: fileKey },
  fileMeta: {
    [plaintextHash]: { mimeType: "application/gzip", name: "build.tar.gz", size },
  },
});
await bot.downloadFileTo(file.id, "/tmp/downloaded.encrypted", size + 10 * 1024 * 1024);
```

The streaming helpers dynamically import `node:` modules only when called;
bundling the SDK for a browser does not pull them in.

## Unified sending

`send()` chooses plaintext or E2EE from the bot mode. Pass raw file bytes and
optional location; the SDK uploads/encrypts and builds the content.

```ts
await bot.send(chatId, {
  text: "caption",
  files: [{ data, name: "photo.jpg", mimeType: "image/jpeg" }],
  location: { lat: 55.75, lng: 37.61 },
});
```

`sendEncryptedFile` is a compatibility wrapper. `sendFile`/`sendLocation`
delegate to the same mode-aware path.
