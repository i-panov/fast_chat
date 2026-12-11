---
title: Chat domain
category: Modules
summary: Чаты fast_chat — приватные, групповые и «Избранное»; обогащение представления, маскировка presence при блокировке, правила членства и репликация групп между серверами.
tags: [module, chats, groups, membership, federation, presence]
sources: [raw/backend-service-chat-2026-11-30.go, raw/readme-2026-11-30.md]
created: 2026-11-30
updated: 2026-12-06
---

# Chat domain

## Description

Сервис чатов держит три вида контейнеров: приватный чат двух пользователей,
групповой чат с владельцем и названием, и «Избранное» (`self`), которое нельзя
удалить.[^1] Наружу чат отдаётся как `ChatView`: участники с username, display
name, аватаром и онлайн-статусом, закреплённые сообщения, метаданные бота и дата
создания.[^2] Профили участников загружаются одной пакетной выборкой, а не
запросом на участника.[^3]

## Presence и блокировки

Presence — живой канал, который блокировка обязана закрывать: в приватном чате
онлайн-статус заблокированного собеседника маскируется в `false`, хотя сам
профиль остаётся — строку чата всё равно надо отрисовать.[^4] Рассылка
`user_status_changed` тоже пропускает пары, находящиеся в блокировке.[^5]

## Приватный чат

Создание проверяет четыре вещи по порядку: обязательный `withUserId`, запрет
чата с самим собой, блокировку в любую сторону и существование адресата.[^6] Если
адресат — локальный бот, вызов уходит в `OpenBotChat`, а не в обычное создание
чата.[^7]

Открытие снимает tombstone только у инициатора: вторая сторона продолжает не
видеть чат, пока не придёт реальное сообщение — простое открытие диалога не
должно воскрешать его в чужом списке.[^8]

Клиентский флаг `isBot` не считается доказательством для удалённого собеседника:
режим шифрования подтверждается отдельным запросом метаданных, иначе вызывающий
мог бы понизить обычный E2EE-диалог до plaintext, объявив собеседника
server-ботом.[^9]

## Групповой чат

Создание валидирует название (1–60 рун), режет список участников до 1000 на
запрос, убирает пустые id и дубликаты и проверяет блокировку владельца с каждым
участником.[^10] Участники с другого сервера разрешены, если федерация настроена;
локальные обязаны существовать.[^11] После создания всем участникам уходит
`chat_created`, а каждому удалённому домену — реплика
`POST /api/federated/groups`.[^12]

Переименование и смена аватара уведомляют участников; переименование локально
владеемой группы реплицируется на домены участников.[^13] Удаление чата
реплицируется всем пирам и рассылает `chat_deleted`.[^14]

## Членство

Добавление участника проверяет блокировку владельца с приглашённым — группа не
должна становиться обходом блокировки, — разрешает удалённого участника при
настроенной федерации и требует существования локального.[^15] Локальный бот
отклоняется: bot-чаты по замыслу 1-1, у группового бота нет записи `bot_chats`,
он не может читать группу и лишь открывает доступ к файлам.[^16]

Реплика группы сообщает владельцу только факт добавления, а не полный снимок
участников: иначе реплика могла бы удалять участников у владельца.[^17] Владелец
же рассылает изменение всем пирам, потому что локально добавленный участник
должен быть виден и им.[^18]

Удаление/выход уведомляет участников `chat_member_removed` с флагом `isLeave` и
шлёт удалённому `chat_deleted`.[^19] Реплика сообщает владельцу `DELETE`, иначе
владелец продолжит федератить группу ушедшему и следующая синхронизация вернёт
его обратно.[^20]

## Список чатов

К `ChatView` добавлены три поля для списка: `lastMessage` (id, автор, время, тип;
текст — только для plaintext), `unreadCount` и `pinnedAt`.[^24]
`chat_members.last_read_at` двигается при mark-read **на время последнего
прочитанного сообщения** (не на `now`); пустой набор id отметку не двигает.
Миграция заполняет существующие отметки, чтобы архив не стал непрочитанным;
`ReplaceChatMembers` ставит отметку и участникам из catch-up. Последние
сообщения и счётчики читаются батчем (`ROW_NUMBER` и join), а не запросом на
чат; превью обрезается до 120 рун и чистится от control/bidi, `kind` выбирается
по приоритету `photo > video > audio > file`.

`MemberView.LastSeenAt` заполняется только для личных чатов: store берёт
максимум `sessions.last_seen_at` (обновляется запросами и SSE, переживает
дисконнект), группы и боты поле не получают, а блок обнуляет его вместе с
`Online` и в live-событии, и в sync. Поле заполняют `ChatViewFor` и sync
(`buildChats`), поэтому старый клиент получает его на ближайшем синке, не
дожидаясь переименования чата; offline-событие `user_status_changed` несёт
`lastSeenAt` только получателям личного чата. На клиенте — грубые корзины
(недавно, сегодня, вчера, на днях, давно), без точного времени; подпись
обновляется раз в минуту, пока видна.[^26]

Закрепление чатов — per-user (`pinned_chats`, лимит 5), `PUT`/`DELETE`
`/api/chats/{id}/pin`. Лимит проверяется в одной транзакции (`PinChatLimited`),
скрытый чат закрепить нельзя, а скрытие и снятие пина идут одной транзакцией.
«Избранное» больше не форсируется сверху: порядок клиентский — закреплённые по
дате закрепления, затем по последнему сообщению. `EnrichChat` больше не
принимает viewer: broadcast-путь и `ChatViewFor` разделены.[^25]

## Удаление и «Избранное»

Группа удаляется для всех, приватный чат — только для конкретного пользователя:
`DeleteChatForUser` скрывает его через `deleted_chats` и уведомляет этого
пользователя.[^21] «Избранное» удалить нельзя, группа — нельзя удалить «для
себя».[^22]

## Проверка удалённых доменов

Идентификатор `nick:domain` разбирается в домен только после проверки: loopback,
private и link-local адреса отклоняются, если не включён
`federation.Allow_private_addresses`; числовые формы IP (октал, hex, inet_aton)
нормализуются до проверки, а `user@host` и многоточия в authority не проходят.[^23]

## Appearances in Sources

- `raw/backend-service-chat-2026-11-30.go` L281-413 — создание приватного и группового чата.
- `raw/backend-service-chat-2026-11-30.go` L508-641 — членство и репликация.
- `raw/backend-service-chat-2026-11-30.go` L703-915 — валидация удалённых доменов.

## Related Concepts

- [[dec-bots-are-1-1-only](pages/dec-bots-are-1-1-only.md)] — почему бот не может быть участником группы.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — контракт репликации групп.
- [[mod-backend](pages/mod-backend.md)] — место сервисного слоя среди слоёв.
- [[dec-user-id-scheme](pages/dec-user-id-scheme.md)] — формат `nick:domain`, который проверяет членство.
- [[mod-bots](pages/mod-bots.md)] — бот как участник bot-чата.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — presence и `user_status_changed` для участников.
- [[mod-frontend](pages/mod-frontend.md)] — как список чатов и пины доходят до клиента.

[^1]: raw/backend-service-chat-2026-11-30.go §const L21-24 — "groupNameMaxLen = 60" и "chatTypeGroup"
[^2]: raw/backend-service-chat-2026-11-30.go §ChatView L85-100 — "ChatView is the transport-neutral enriched chat descriptor." и "CreatedAt"
[^3]: raw/backend-service-chat-2026-11-30.go §EnrichChatFromNicks L122-125 — "the member profiles themselves are loaded in one" ... "batched query, not per member."
[^4]: raw/backend-service-chat-2026-11-30.go §ChatViewFor L188-192 — "the presence of a blocked private peer masked" ... "or the blocker keeps leaking activity to the blocked user."
[^5]: raw/backend-service-chat-2026-11-30.go §BroadcastUserStatus L249-252 — "Partners in a block with the user are skipped" ... "someone who asked for no contact."
[^6]: raw/backend-service-chat-2026-11-30.go §CreatePrivateChat L281-301 — "ErrWithUserRequired" и "IsBlockedBetween"
[^7]: raw/backend-service-chat-2026-11-30.go §CreatePrivateChat L303-305 — "if target.IsBot {" ... "return s.OpenBotChat(ctx, userID, target.Username)"
[^8]: raw/backend-service-chat-2026-11-30.go §CreatePrivateChat L313-318 — "Only the opener's own tombstone is cleared." ... "must" ... "not resurrect it in their list."
[^9]: raw/backend-service-chat-2026-11-30.go §CreatePrivateChat L320-323 — "isBot is a client hint, not proof" ... "plaintext by claiming the peer is a server-mode bot."
[^10]: raw/backend-service-chat-2026-11-30.go §CreateGroupChat L346-355 — "groupNameMaxLen" и "MaxGroupMembers"
[^11]: raw/backend-service-chat-2026-11-30.go §CreateGroupChat L377-391 — "remoteDomains := make(map[string]struct{})" ... "return ChatView{}, &GroupMemberNotFoundError{ID: memberID}"
[^12]: raw/backend-service-chat-2026-11-30.go §CreateGroupChat L398-410 — "queueFederation" и "/api/federated/groups"
[^13]: raw/backend-service-chat-2026-11-30.go §UpdateChatName L432-446 — "remoteServerFromID" и "queueFederation"
[^14]: raw/backend-service-chat-2026-11-30.go §DeleteChat L451-471 — "DeleteChat removes a chat and notifies all former members."
[^15]: raw/backend-service-chat-2026-11-30.go §AddChatMember L518-531 — "Adding is the same reach as creating" ... "return ChatView{}, ErrUserNotFound"
[^16]: raw/backend-service-chat-2026-11-30.go §AddChatMember L532-536 — "Bot chats are 1-1 by design" ... "return ChatView{}, ErrBotGroupMember"
[^17]: raw/backend-service-chat-2026-11-30.go §AddChatMember L557-561 — "A replica must tell the owner" и "only the addition is reported"
[^18]: raw/backend-service-chat-2026-11-30.go §AddChatMember L565-568 — "Any membership change on a locally owned group goes to every" ... "peer, not only when the added user is remote"
[^19]: raw/backend-service-chat-2026-11-30.go §RemoveChatMember L605-615 — "view := s.EnrichChat(ctx, updated)" ... "s.sendEvent(targetUserID, sse.Event{Event: eventChatDeleted"
[^20]: raw/backend-service-chat-2026-11-30.go §RemoveChatMember L617-622 — "A replica has to tell the owner about a leave/removal too" и "queueFederation"
[^21]: raw/backend-service-chat-2026-11-30.go §DeleteChatForUser L476-499 — "DeleteChatForUser hides a private chat for one member" ... "s.store.HideChatForUser(ctx, chatID, userID)"
[^22]: raw/backend-service-chat-2026-11-30.go §DeleteChatForUser L485-491 — "if chat.Type == chatTypeGroup {" ... "return ErrDeleteSelfChat"
[^23]: raw/backend-service-chat-2026-11-30.go §IsValidRemoteDomainFor L724-764 — "rejects loopback, private and link-local targets" ... "return allowPrivate"
[^24]: raw/backend-chat-list-2026-12-02.md §Read marker L9-16 — "`chat_members.last_read_at`… `backfillChatLastReadAt`"; §View fields L18-32 — "`lastMessage`… `unreadCount`… `pinnedAt`"; §Pins L34-44 — "`pinned_chats`… `MaxPinnedChats = 5`… `PUT/DELETE /api/chats/{id}/pin`"
[^25]: raw/chat-list-review-fixes-2026-12-02.md §Read marker and unread L8-24 — "ReplaceChatMembers sets last_read_at… newest read message timestamp… setUnread… mergeServerChat"; §Pins L26-32 — "`PinChatLimited`… one write transaction… hidden"; §Preview payload L34-38 — "truncates `text` to 120 runes"; §Service API L40-44 — "`ChatViewFor`"
[^26]: raw/chat-header-2026-12-02.md §Last seen L26-42 — "`MemberView.LastSeenAt` is filled for private chats only…", "newest `sessions.last_seen_at`… survives a disconnect", "A block nils `LastSeenAt` together with `Online`, including the periodic sync response", "`buildChats` fill the field", "to the recipients of a private chat only", "coarse buckets only"
