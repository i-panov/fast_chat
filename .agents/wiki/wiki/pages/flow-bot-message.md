---
title: Flow: message to and from a bot
category: Flows
summary: Сквозной путь сообщения бота — постановка update, long-poll, валидация отправки, идемпотентный ретрай, SSE/push и федеративная пересылка, callbacks и retention.
tags: [flow, bots, long-poll, idempotency, federation]
sources: [raw/backend-service-bots-2026-11-30.go, raw/backend-transport-bots-2026-11-30.go]
created: 2026-11-30
updated: 2026-12-06
---

# Flow: message to and from a bot

## 1. Пользователь → бот: постановка update

Когда пользователь пишет в bot-чат, сервис кладёт в таблицу обновлений запись
`message` с `update_id: 0` (реальный id присваивается при вставке) и полями
`message_id`, `chat_id`, `from`, `text`, `encrypted`, `encrypted_payload`,
`location`, `files`, `date`.[^1] Автор берётся из `msg.FromID`: для реального
пользователя подставляются его username и display name, для бота — `is_bot:
true`.[^2]

## 2. Бот забирает обновления long-poll'ом

`GetBotUpdates` вызывается в цикле с шагом 100 мс до появления записей или
дедлайна.[^3] `offset > 0` означает подтверждение: всё, что раньше offset,
удаляется, поэтому бот не получит одно обновление дважды.[^4] `limit`
зажимается в 1..100 (по умолчанию 100), `timeout` — в `MaxBotPollTimeout`.[^5]
Один активный поллинг на бота обеспечивает транспорт: второй запрос получает
409 (см. страницу решения).

## 3. Бот → пользователь: путь отправки

Один `sendBotMessage` обслуживает текст, файлы, локацию и шифротекст, и проверки
идут в фиксированном порядке:[^6]

1. бот существует и активен;
2. для федеративного чата запрещены `reply_markup` (и позже `location`);
3. режим шифрования: E2EE-бот требует `encrypted` и валидный payload и запрещает
   markup/location, plaintext-бот запрещает `encrypted`;
4. чат должен принадлежать именно этому боту;
5. блокировка: если пользователь заблокировал бота, отправка отклоняется;
6. длина текста (`EncryptedMaxLen` для шифрованного), вложения — не больше
   `MaxMessageFiles` и все шифрованные в E2EE-режиме;
7. пустое сообщение и невалидные координаты отклоняются;
8. inline-keyboard валидируется (см. ниже).

## 4. Идемпотентность ретрая

Строка сообщения добавляется с id, который передал клиент. Если первая попытка
успела вставить строку, но не успела прикрепить файлы, повтор дозаписывает
вложения, а ошибку «файл не найден» глотает только на уже созданной строке.[^7]
Reply-markup ставится только при создании: повтор не должен затирать разметку,
которую уже поменял edit.[^8]

## 5. Побочные эффекты создания

На новом сообщении сервис снимает скрытие чата (иначе push придёт, а чат останется
невидимым), отправляет `new_message` по SSE, ставит push и, если чат федеративный,
кладёт POST в outbox федерации.[^9] Outbox-вставка выполняется с
`context.WithoutCancel`, чтобы обрыв соединения клиента не отменил durable-часть
доставки.[^10]

## 6. Edit и delete

`EditBotMessage` проверяет, что сообщение написано этим ботом и чат его, повторяет
режимные проверки, чистит payload в plaintext-режиме, пишет через
`EditRawMessage`, ставит markup, шлёт `message_updated` и PATCH в федерацию.[^11]
`DeleteBotMessage` удаляет строку, шлёт `message_deleted` и DELETE в федерацию.[^12]

## 7. Callbacks

Нажатие кнопки проверяет, что чат принадлежит пользователю, а сообщение — боту.
Для шифрованного сообщения сервер не может проверить markup: `data` обязан быть
≤256 байт и начинаться с `fcbenc:`; для plaintext `data` ≤64 и должен совпадать с
одной из кнопок.[^13] Root-бот обрабатывает нажатие в процессе: у него нет
внешнего поллера, и поставленный в очередь update остался бы без ответа. Ответ
бота ограничен 200 рунами и уходит пользователю по `bot_callback_answer`.[^14]

## 8. Retention

Обновления старше 7 дней удаляются; чистка запускается не чаще раза в час при
первом поллинге.[^15]

## Appearances in Sources

- `raw/backend-service-bots-2026-11-30.go` L228-265 — prune и long-poll.
- `raw/backend-service-bots-2026-11-30.go` L399-515 — общий путь отправки.
- `raw/backend-service-bots-2026-11-30.go` L597-726 — callbacks.

## Related Concepts

- [[mod-bots](pages/mod-bots.md)] — бот-платформа: root-бот и bot-чаты.
- [[api-bot-api](pages/api-bot-api.md)] — контракт эндпоинтов, которые дёргают эти функции.
- [[dec-bot-api-invariants](pages/dec-bot-api-invariants.md)] — один поллер, клиентский id, песочница файлов.
- [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)] — как заводится бот и где лежит токен.
- [[flow-offline-sync](pages/flow-offline-sync.md)] — как update-очередь соотносится с клиентским outbox.
- [[mod-sdk](pages/mod-sdk.md)] — клиентские SDK, которые крутят этот long-poll.
- [[flow-message-send](pages/flow-message-send.md)] — общий путь отправки, который переиспользует бот.
- [[dec-bots-are-1-1-only](pages/dec-bots-are-1-1-only.md)] — почему `bot_chats` существует только для 1-1.

[^1]: raw/backend-service-bots-2026-11-30.go §AppendBotMessageUpdate L542-555 — "update_id" и "msg.CreatedAt"
[^2]: raw/backend-service-bots-2026-11-30.go §AppendBotMessageUpdate L537-541 — "msg.FromID" и "is_bot"
[^3]: raw/backend-service-bots-2026-11-30.go §PollBotUpdates L247-263 — "deadline := time.Now().Add(timeout)" ... "case <-ticker.C:"
[^4]: raw/backend-service-bots-2026-11-30.go §PollBotUpdates L236-239 — "offset" и "DeleteBotUpdatesBefore"
[^5]: raw/backend-service-bots-2026-11-30.go §PollBotUpdates L241-246 — "if limit <= 0 || limit > 100 {" ... "if timeout > MaxBotPollTimeout {"
[^6]: raw/backend-service-bots-2026-11-30.go §sendBotMessage [synthesis] L399-515 — один путь с проверками режима, чата, блокировки, лимитов, вложений и markup
[^7]: raw/backend-service-bots-2026-11-30.go §sendBotMessage L481-488 — "Attachments and markup are idempotent" ... "(created || !errors.Is(err, store.ErrFileNotFound)) {"
[^8]: raw/backend-service-bots-2026-11-30.go §sendBotMessage L492-493 — "Never overwrite a markup that a later edit may have set on a replay." ... "if markup != nil && created {"
[^9]: raw/backend-service-bots-2026-11-30.go §sendBotMessage L499-513 — "ClearChatDeletes" и "SendPushForMessage"
[^10]: raw/backend-service-bots-2026-11-30.go §queueFederation L376-378 — "The outbox INSERT must survive a dropped client connection" ... "ctx = context.WithoutCancel(ctx)"
[^11]: raw/backend-service-bots-2026-11-30.go §EditBotMessage L807-825 — "EditRawMessage" и "queueFederation"
[^12]: raw/backend-service-bots-2026-11-30.go §DeleteBotMessage L838-844 — "DeleteRawMessage" и "eventMessageDeleted"
[^13]: raw/backend-service-bots-2026-11-30.go §CreateBotCallback L609-632 — "if msg.Encrypted {" ... "if !valid {" ... "return nil, ErrBotMarkupInvalid"
[^14]: raw/backend-service-bots-2026-11-30.go §AnswerBotCallback L693-695 — "if utf8.RuneCountInString(text) > maxBotCallbackAnswerRunes {" ... "return ErrBotAnswerTooLong"
[^15]: raw/backend-service-bots-2026-11-30.go §PruneBotData L228-230 — "return s.store.PruneBotData(ctx, time.Now().UTC().Add(-7*24*time.Hour))"
