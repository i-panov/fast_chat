---
title: Decision: bots are 1-1 only
category: Decisions
summary: Почему бот не может стать участником группы — у группового бота нет bot_chats, он не читает группу и только открывает доступ к файлам.
tags: [decision, bots, groups, security]
sources: [raw/backend-service-chat-2026-11-30.go, raw/session-state-2026-11-30b.md]
created: 2026-11-30
updated: 2026-12-06
---

# Decision: bots are 1-1 only

**Status:** implemented.
**Type:** reconstructed из комментария в `AddChatMember` и из формы данных.

## Context

Бот — это пользовательская строка плюс профиль, поэтому технически его можно
добавить в групповой чат тем же вызовом, что и человека. Но Bot API работает с
bot-чатами: `bot_chats` связывает бота с конкретным пользователем и чатом 1-1, а
`GetBotChatByChatID` ищет чат именно там.[^1] В группе такой записи нет.

## Decision

`AddChatMember` отклоняет локального бота с `ErrBotGroupMember`: у группового
бота нет записи `bot_chats`, он не может прочитать группу, а единственное, что
такое участие даёт, — доступ к файлам.[^2] Проверка стоит после проверки
федерации и существования пользователя, но до вставки участника.[^3]

## Consequences

- Bot API остаётся двусторонним каналом «бот ↔ один пользователь»; всё, что
  требует группы (упоминания, групповые команды, модерация со стороны бота),
  не поддерживается.
- Файлы бота не утекают в группу через членство: доступ к файлу проверяется по
  членству бота в чате, а группового членства не бывает.[^4]
- Клиент не должен предлагать «добавить бота в группу» — сервер ответит
  `400 bots can only be used in 1-1 chats`.[^5]

## Открытый вопрос

Проверка смотрит только на **локального** бота: для удалённого участника ветка
федерации ограничивается `s.fed != nil`, тип участника не запрашивается.[^6]
Значит, бот с другого сервера теоретически может попасть в группу через
федеративного участника. Это не подтверждено как дыра — у такого бота всё равно
нет локальной записи `bot_chats`, — но и не запрещено явно; нужен либо
удалённый запрос метаданных, либо явное решение, что это допустимо.

## Evidence

- `raw/backend-service-chat-2026-11-30.go` L508-536 — `AddChatMember`, проверки и `ErrBotGroupMember`.
- `raw/backend-service-chat-2026-11-30.go` L525-531 — ветка удалённого участника без проверки типа.
- `raw/session-state-2026-11-30b.md` L239-240 — бот-чаты в UI.

## Related Concepts

- [[mod-chat-domain](pages/mod-chat-domain.md)] — правила членства и репликация групп.
- [[mod-bots](pages/mod-bots.md)] — бот-платформа и bot-чаты.
- [[api-bot-api](pages/api-bot-api.md)] — контракт, который работает только с bot-чатами.
- [[dec-bot-identity-and-storage](pages/dec-bot-identity-and-storage.md)] — почему бот — пользовательская строка плюс профиль.
- [[flow-bot-message](pages/flow-bot-message.md)] — путь сообщения бота, который опирается на `bot_chats`.

[^1]: raw/backend-service-chat-2026-11-30.go §AddChatMember L532-534 — "Bot chats are 1-1 by design: a group bot has no bot_chats row," и "cannot read the group, and only leaks file access."
[^2]: raw/backend-service-chat-2026-11-30.go §AddChatMember L535 — "return ChatView{}, ErrBotGroupMember"
[^3]: raw/backend-service-chat-2026-11-30.go §AddChatMember L525-540 — "remoteServer := s.remoteServerFromID(userID)" ... "if err := s.store.AddChatMember(ctx, chatID, userID, 0); err != nil {"
[^4]: raw/backend-transport-bots-2026-11-30.go L166-168 — "if !svc.UserCanAccessFile(ctx, bot.UserID, input.FileID) {" ... "code: http.StatusForbidden"
[^5]: raw/backend-transport-errors-2026-11-30.go §sentinelErrors L174-177 — "ErrBotGroupMember" и "bots can only be used in 1-1 chats"
[^6]: raw/backend-service-chat-2026-11-30.go §AddChatMember L525-528 — "remoteServer := s.remoteServerFromID(userID)" и "ErrRemoteMember"
