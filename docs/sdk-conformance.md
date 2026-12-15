# SDK conformance: TypeScript vs Python

> Задача 5B.4, вариант **(а)**: публичные поверхности SDK в основном совпадают
> (один транспорт — Bot API по HTTP, одно назначение — боты, общие E2EE
> wire-форматы v3 и анонимного канала v4). Этот документ — таблица соответствия, а
> `sdk/typescript/test/conformance.test.ts` — лёгкий тест, падающий при
> рассинхроне. Источники: `sdk/typescript/src/index.ts`, `src/crypto.ts`,
> `sdk/python/fastchat_bot/client.py`, `crypto.py`, `types.py`, `__init__.py`.

## Вывод разведки

Поверхности совпадают на ~95%: все endpoint-методы Bot API присутствуют в
обоих SDK 1:1 с точностью до соглашения об именовании
(camelCase TS ↔ snake_case Python). E2EE-примитивы и формат payload v3
идентичны. Расхождения — только стилистические (подписка на события vs
blocking-цикл, инжекция fetch vs timeout) и три мелкие функциональные
дельты, перечисленные в «Известные гэпы» ниже. Выдумывать общий API не
нужно — вариант (б) отклонён по фактам.

## Таблица соответствия: BotClient

| TypeScript (`BotClient`) | Python (`BotClient`) | Статус |
|---|---|---|
| `constructor({token, baseUrl, fetch, encryptionKey, identityKey, initialOffset, onOffset, mode})` | `__init__(token, base_url, timeout, encryption_key, identity_key)` | ⚠️ опции различаются (см. гэп 3) |
| `onMessage(handler)` / `onCallbackQuery(handler)` + `start()` / `stop()` | `run(on_message, on_callback, stop, initial_offset)` | ⚠️ стиль отличается, функции те же (гэп 4) |
| `getMe()` | `get_me()` | ✅ |
| `setDisplayName(name)` | `set_display_name(name)` | ✅ |
| `getUpdates({offset, limit, timeout, signal})` | `get_updates(offset, limit, timeout)` | ✅ (сигнал отмены только в TS) |
| `send(chatId, input)` | `send(chat_id, text, files, location, reply_markup)` | ✅ (форма `files` отличается: `BotFileInput[]` vs `list[dict]`) |
| `sendMessage(chatId, text, options?)` | `send_message(chat_id, text, ...)` | ✅ |
| `editMessageText(chatId, messageId, text, options?)` | `edit_message_text(...)` | ✅ |
| `sendEncryptedFile(chatId, data, filename, mimeType, caption)` | `send_encrypted_file(chat_id, data, filename, mime_type, caption)` | ✅ |
| `deleteMessage(chatId, messageId)` | `delete_message(chat_id, message_id)` | ✅ |
| `uploadFile(data, filename, mimeType, {encrypted, hash}?)` | `upload_file(data, filename, mime_type, encrypted, plaintext_hash)` | ✅ |
| `downloadFile(fileId, maxBytes?)` | `download_file(file_id, max_bytes)` | ✅ |
| `sendFile(chatId, file \| BotFileInput, caption?)` | `send_file(chat_id, file: str \| bytes, caption, filename, mime_type)` | ✅ |
| `sendLocation(chatId, lat, lng)` | `send_location(chat_id, latitude, longitude)` | ✅ |
| `getChat(chatId)` | `get_chat(chat_id)` | ✅ |
| `sendChatAction(chatId, action?)` | `send_chat_action(chat_id, action)` | ✅ |
| `answerCallbackQuery(id, text?, showAlert?)` | `answer_callback_query(callback_query_id, text, show_alert)` | ✅ |
| `enableE2EE()` | `enable_e2ee(encryption_key?, identity_key?)` | ✅ (Python принимает готовые ключи — идемпотентный ретрай; TS генерирует внутри) |
| `getUserDeviceKeys(userID)` | `get_user_device_keys(user_id)` | ⚠️ форма ответа (гэп 1) |
| `getMyChannels()` | `get_my_channels()` | ✅ (каналы, где бот — админ) |
| `getChannelKeys(chatId)` | `get_channel_keys(chat_id)` | ✅ (ключи канала v4) |
| `getChannelDeviceKeys(chatId)` | `get_channel_device_keys(chat_id)` | ✅ (ключи подписчиков канала) |
| `sendChannelMessage(chatId, text, options?)` | `send_channel_message(chat_id, text, reply_markup=None)` | ✅ (анонимный v4-пост / plaintext) |
| `editChannelMessage(chatId, messageId, text, options?)` | `edit_channel_message(chat_id, message_id, text, reply_markup=None)` | ✅ (правка v4-поста канала с тем же binding) |
| `BotApiError(message, status, code)` | `BotAPIError(message, status)` | ⚠️ поле `code` только в TS (гэп 2) |

## Таблица соответствия: crypto

| TypeScript (`src/crypto.ts`, реэкспорт в `index.ts`) | Python (`crypto.py`) | Статус |
|---|---|---|
| `generateEncryptionKeyPair()` | `generate_key_pair()` | ✅ (имя отличается) |
| `generateSigningKeyPair()` | `generate_signing_key_pair()` | ✅ (имя отличается) |
| `encryptBotReply(...)` | `encrypt_content(...)` | ✅ (имена отличаются, формат v3 общий) |
| `decryptBotMessage(...)` | `decrypt_content(...)` | ✅ |
| `encryptCallbackData()` / `decryptCallbackData()` | `encrypt_callback_data()` / `decrypt_callback_data()` | ✅ |
| `generateFileKey()` | `generate_file_key()` | ✅ |
| `encryptFileBytes()` / `decryptFileBytes()` | `encrypt_file_bytes()` / `decrypt_file_bytes()` | ✅ |
| `messageAAD(binding)` | `message_aad(...)` | ✅ |
| `channelAAD(...)` / `channelPostBinding(...)` / `channelKeyBinding(...)` | `channel_aad(...)` / `channel_post_binding(...)` / `channel_key_binding(...)` | ✅ (формат канала v4) |
| `generateChannelKey()` / `sealChannelKey()` / `openChannelKey()` | `generate_channel_key()` / `seal_channel_key()` / `open_channel_key()` | ✅ |
| `encryptChannelContent(...)` / `decryptChannelContent(...)` | `encrypt_channel_content(...)` / `decrypt_channel_content(...)` | ✅ |
| `hashBytes(data)` | — (встроенный `hashlib.sha256` в `send()`) | ⚠️ гэп 5, только хелпер |
| (приватный `encryptedMarkup`) | `encrypt_reply_markup(markup, bot_public_key)` (публичная) | ℹ️ Python шире; не гэп |

## Таблица соответствия: типы

| TypeScript | Python | Статус |
|---|---|---|
| `BotUser` / `BotChat` / `BotFile` / `BotLocation` | `BotUser` / `BotChat` / `BotFile` / `BotLocation` | ✅ |
| `BotMessage` / `BotCallbackQuery` / `BotUpdate` | `BotMessage` / `BotCallbackQuery` / `BotUpdate` | ✅ |
| `BotE2EEKeys` (deprecated-алиасы `publicKey`/`privateKey`) | `E2EEKeys` (алиасы `public_key`/`private_key`) | ✅ |
| `EncryptionKeyPair` / `FileKey` / `FileMeta` | `EncryptionKeyPair` / `FileKey` / `file_meta: dict` | ✅ |
| `UserDeviceKey` | `DeviceKey` | ✅ (имя отличается) |

## Известные гэпы (осознанные, не чинить в этой задаче)

1. **`getUserDeviceKeys` принимает `{devices: [...]}` только в TS.** Python
   возвращает `[]` для не-списка. Общий контракт — массив; конформанс-тест
   сверяет только его.
2. **У `BotAPIError` нет поля `code` в Python** (только `status`). Общий
   контракт — поле статуса; тест сверяет только его.
3. **Опции конструктора различаются осознанно:** TS — инжекция `fetch`,
   `initialOffset`/`onOffset`, `mode`; Python — `timeout` и валидация
   `base_url` (только абсолютный http(s)). Не унифицировать: разные рантаймы.
4. **Polling-стиль различается осознанно:** TS — подписка
   `onMessage`/`onCallbackQuery` + `start()`/`stop()`; Python — блокирующий
   `run(on_message, on_callback, stop, initial_offset)`. Функционально
   эквивалентно; тест сверяет наличие обеих сторон, а не единый API.
5. **TS-хелпер `hashBytes` не экспортируется из Python** — там используется
   `hashlib.sha256` напрямую в `send()`. Только хелпер, не контракт.

## Раннеры тестов

- **TypeScript:** `npm run build && node --test dist/test/*.test.js`
  (`node:test`, не vitest), `tsc -p tsconfig.json`, `biome lint` — всё
  запускается в этом окружении. Конформанс-тест
  `test/conformance.test.ts` входит в этот раннер.
- **Python:** тесты — `unittest` через `uv` (`sdk/python/pyproject.toml`,
  зависимость `PyNaCl`). **`uv` в этом окружении НЕДОСТУПЕН**
  (`which uv` → exit 1), `pytest`/`nacl` в системном `python3` отсутствуют,
  поэтому прогнать Python-тесты здесь нельзя — пропуск зафиксирован, а не
  замолчан. Конформанс-тест со стороны TS читает исходники Python как текст
  (имена `def ...`), что не требует интерпретатора Python.
