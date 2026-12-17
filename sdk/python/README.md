# fastchat-bot (Python)

Python client for the Fast Chat Bot API (standard-library HTTP plus PyNaCl for E2EE).

```python
from fastchat_bot import BotClient

bot = BotClient("fcb_...", "https://chat.example.com")
me = bot.get_me()
print(me.username)

for update in bot.get_updates():
    if update.message:
        bot.send_message(update.message.chat_id, f"echo: {update.message.text}")
```

## Methods

- `get_me()`
- `set_display_name(name)` — rename the bot (1–64 characters)
- `get_updates(offset=0, limit=100, timeout=25)`
- `send_message(chat_id, text, reply_markup=...)`
- `edit_message_text(chat_id, message_id, text, reply_markup=...)`
- `delete_message(chat_id, message_id)`
- `get_chat(chat_id)`
- `send_chat_action(chat_id, action="typing")`
- `answer_callback_query(callback_query_id, text=None, show_alert=False)`
- `upload_file(data, filename, mime_type=...)`
- `upload_file_stream(chunks, size, filename, mime_type=..., encrypted=False, plaintext_hash=...)` — stream an upload without buffering the body
- `upload_file_path(path, filename=..., mime_type=...)` — stream a plaintext file from disk
- `upload_encrypted_file(path_or_stream, filename=..., mime_type=...)` — hash, chunk-encrypt and stream-upload a file; returns `(BotFile, FileKey, plaintext_hash)`
- `send_file(chat_id, file_id, caption=None)`
- `send_location(chat_id, latitude, longitude)`
- `download_file(file_id, max_bytes=None)` — bytes; buffers in memory (set `max_bytes` to cap), intended for small files
- `download_file_to(file_id, path_or_stream, max_bytes=None)` — stream a download to disk/stream; path writes are atomic (temp file + replace)
- `enable_e2ee(*, encryption_key=None, identity_key=None)`
- `get_user_device_keys(user_id)`
- `get_my_channels()` — channels where the bot is an admin
- `get_channel_keys(chat_id)` — published E2EE channel key versions
- `get_channel_device_keys(chat_id)` — subscriber/admin device keys of a channel
- `send_channel_message(chat_id, text, reply_markup=None, files=None, file_keys=None, file_meta=None)` — plaintext or anonymous v4 post; `files` accepts raw file dicts (`data` or `path` plus name/mime type) or already-uploaded file ids
- `edit_channel_message(chat_id, message_id, text, reply_markup=None)` — edit a channel post
- `run(on_message=..., on_callback=..., stop=..., initial_offset=0)`

## E2EE

```python
from fastchat_bot import generate_key_pair
from fastchat_bot.crypto import generate_signing_key_pair

encryption_key = generate_key_pair()
identity_key = generate_signing_key_pair()
persist(encryption_key, identity_key)  # save both private halves first

bot = BotClient(token)
bot.enable_e2ee(encryption_key=encryption_key, identity_key=identity_key)
...

bot = BotClient(
    token,
    encryption_key=encryption_key,
    identity_key=identity_key,
)
```

Passing keys that were persisted before the request makes a lost PUT response
retryable: the server accepts the same public halves again. Calling
`enable_e2ee()` without arguments still works, but the private keys exist only
in memory until the call returns.

### Breaking changes (v3)

`enable_e2ee()` returns an `E2EEKeys` tuple `(encryption_key, identity_key)`;
it also keeps `public_key`/`private_key` aliases for the encryption pair.
`encrypt_content`/`decrypt_content` require `identity_key` and a message
binding. A legacy E2EE bot without identity must be upgraded by sending
`PUT /api/bot-api/encryption-key` manually with its existing `publicKey` and a
new `identityPublicKey`; calling `enable_e2ee()` again would rotate the
encryption key instead.

The wire format matches the TypeScript SDK and browser client. Sending an
E2EE message requires the bot to have already received a message in that chat,
because the user device keys are discovered from updates.

## Install

```bash
uv pip install -e sdk/python
```

## Limits

E2EE is supported for text, inline keyboards, callback data, callback
answers, files and locations (file keys/metadata travel inside the encrypted
content). Pass both saved `EncryptionKeyPair` values (`encryption_key` and
`identity_key`) to `BotClient` after the first `enable_e2ee()` call; the SDK
does not persist private keys. Messages use
payload v3 with one envelope per participant and an Ed25519 identity
signature; legacy v1/v2 payloads are rejected.

## Encrypted files

Files use a chunked AEAD format (`FCFILE01`, 4 MiB `FILE_CHUNK_SIZE`
plaintext chunks, per-chunk nonce/AAD) so large files can be processed with
bounded memory; legacy whole-file ciphertext is still decrypted. The same
format is implemented by the TypeScript SDK and web client.

`send_encrypted_file` uploads ciphertext with the plaintext hash and sends hash-keyed `file_keys`/`file_meta`. `upload_encrypted_file` encodes and uploads a path/seekable stream in one streaming pass without holding the file in RAM. `download_file` returns ciphertext; use `decrypt_file_bytes`/`iter_decrypt_file` with the matching key, or `download_file_to` to stream large downloads to disk. Locations travel in encrypted `send_message` content.

Channel files:

```python
bot.send_channel_message(
    channel_id,
    "build 42",
    files=[{"path": "/tmp/build.tar.gz", "name": "build.tar.gz",
            "mime_type": "application/gzip"}],
)
```

## Unified sending

`send()` chooses plaintext or E2EE from the bot mode and accepts raw files and
location.

```python
bot.send(
    chat_id,
    "caption",
    files=[{"data": data, "name": "photo.jpg", "mime_type": "image/jpeg"}],
    location={"lat": 55.75, "lng": 37.61},
)
```

`send_encrypted_file` is a compatibility wrapper. `send_file`/`send_location`
delegate to the same mode-aware path.
