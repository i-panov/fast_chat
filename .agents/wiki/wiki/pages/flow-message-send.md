---
title: Flow: send, edit and delete a message
category: Flows
summary: Путь сообщения через сервис — валидация и лимиты, режим бота, блокировки, вложения только свои, идемпотентная вставка по клиентскому id, окна правки и удаления.
tags: [flow, messages, validation, limits, tombstones]
sources: [raw/backend-service-messages-2026-11-30.go, raw/readme-2026-11-30.md]
created: 2026-11-30
updated: 2026-12-06
---

# Flow: send, edit and delete a message

## 1. Валидация перед записью

`ValidateSendInput` срезает пробелы и проверяет четыре вещи: длину клиентского
`id` и `replyToId` (≤128 — id становится глобальным первичным ключом), непустоту
(текст, файлы, хеши файлов или локация), длину текста в рунах и валидность
координат.[^1]

Лимиты домена: страница 30 по умолчанию и 100 максимум, текст 10 000 рун,
шифротекст 100 000, вложений 10, `readBy` 100 участников, payload конвертов
64 КиБ (одна конверт-запись ≈200 байт, так что большие E2EE-группы проходят).[^2]
Отдельно проверяются размеры криптографических полей: nonce 24 байта, box 48,
ключи X25519/Ed25519 по 32, подпись 64.[^3]

## 2. Режим чата

Если чат ботовый, режим берётся у бота (или из чата как fallback): E2EE-бот
требует `encrypted` и запрещает локацию, plaintext-бот запрещает шифротекст.[^4]
Дальше проверяется блокировка между отправителем и чатом.[^5]

## 3. Вложения

`ResolveMessageFiles` оставляет только те файлы, которыми владеет отправитель:
клиент присылает id только что загруженных файлов или хеши уже своих; всё
остальное отбрасывается, а не прикрепляется.[^6] Для E2EE-бота дополнительно
требуется, чтобы все вложения были шифрованными.

## 4. Вставка и идемпотентность

Строка пишется с клиентским `id`. `SendMessageWithResult` возвращает, была ли
строка создана: транспорт по этому флагу не делает второй федеративный POST и
повторный push, когда офлайн-ретрай пришёл с тем же id.[^7] Вложения и markup
дозаписываются идемпотентно — ретрай, успевший вставить строку, но не
прикрепить файлы, чинит их.[^8]

## 5. Уведомления

На созданном сообщении сервис шлёт `new_message` (или `thread_message_new` для
треда), push офлайн-сессиям и, если чат федеративный, ставит операцию в outbox.[^9]

## 6. Правка

`EditMessage` проверяет: сообщение принадлежит этому пользователю, чат не
блокирует его, окно правки не истекло (`editTTL < 0` — правка запрещена вовсе,
`0` — без ограничения, `> 0` — сравнение с `CreatedAt`), payload парсится по сохранённому режиму
шифрования, бот-режим соблюдён, содержимое не пустое, а вложения снова только
свои.[^10] Изменение уходит в SSE как `message_updated` и в федерацию как PATCH.

## 7. Удаление

`DeleteMessage` требует авторства и проверяет окно удаления; неудача хранилища
маппится в `ErrDeleteForbidden`.[^11] Уведомление остаётся возможным всегда, но
если пара в блокировке, событие получает только автор — заблокированный не
должен узнавать об активности.[^12] Удаление пишет tombstone, который потом
уезжает в дельту синхронизации.

## Appearances in Sources

- `raw/backend-service-messages-2026-11-30.go` L321-350 — валидация отправки.
- `raw/backend-service-messages-2026-11-30.go` L496-610 — путь отправки.
- `raw/backend-service-messages-2026-11-30.go` L681-760 — правка.
- `raw/backend-service-messages-2026-11-30.go` L858-895 — удаление.

## Related Concepts

- [[mod-store](pages/mod-store.md)] — таблицы сообщений и tombstone'ов, в которые пишет этот путь.
- [[mod-backend](pages/mod-backend.md)] — слой, в котором живёт этот путь.
- [[dec-sync-page-cursor](pages/dec-sync-page-cursor.md)] — как tombstone'ы и правки доезжают офлайн-клиенту.
- [[mod-reactions](pages/mod-reactions.md)] — соседняя механика сообщений.
- [[dec-offline-conflict-resolution](pages/dec-offline-conflict-resolution.md)] — как клиент применяет tombstone к очереди.
- [[flow-bot-message](pages/flow-bot-message.md)] — тот же путь отправки для ботов.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — как tombstone уезжает в дельту.

[^1]: raw/backend-service-messages-2026-11-30.go §ValidateSendInput L322-327 — "input.Text = strings.TrimSpace(input.Text)" ... "return ErrMessageIDInvalid"
[^2]: raw/backend-service-messages-2026-11-30.go §const L57-65 — "DefaultMessagesLimit = 30" ... "MaxReadByMembers = 100"
[^3]: raw/backend-service-messages-2026-11-30.go §const L76-85 — "xchachaNonceLen = 24" ... "ed25519SigLen = 64"
[^4]: raw/backend-service-messages-2026-11-30.go §SendMessageWithResult L529-542 — "chat.BotID" и "ErrBotEncryptionForbidden"
[^5]: raw/backend-service-messages-2026-11-30.go §SendMessageWithResult L545 — "if err := s.ensureNotBlocked(ctx, chat, fromID); err != nil {"
[^6]: raw/backend-service-messages-2026-11-30.go §SendMessageWithResult L551-552 — "ResolveMessageFiles" ... "anything else is dropped rather than attached."
[^7]: raw/backend-service-messages-2026-11-30.go §SendMessageWithResult L510-512 — "also reports whether the row was newly created" ... "reuses the same message id."
[^8]: raw/backend-service-messages-2026-11-30.go §SendMessageWithResult L585-609 — "The attachments are still repaired" и "the missing links."
[^9]: raw/backend-service-messages-2026-11-30.go §const L90-91 — "eventNewMessage" и "eventThreadMessageNew"
[^10]: raw/backend-service-messages-2026-11-30.go §EditMessage L698-751 — "if msg.FromID != userID {" ... "fileIDs := s.ResolveMessageFiles(ctx, userID, edit.FileIDs, edit.FileHashes)"
[^11]: raw/backend-service-messages-2026-11-30.go §DeleteMessage L864-877 — "if msg.FromID != userID {" ... "return ErrDeleteForbidden"
[^12]: raw/backend-service-messages-2026-11-30.go §DeleteMessage L880-884 — "The delete must stay possible, but a blocked pair must not exchange" ... "members = []string{userID}"
