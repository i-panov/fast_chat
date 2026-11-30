---
title: Bot API
category: APIs
summary: Контракт Bot API — идемпотентность по клиентскому id, лимит long-poll, коды 403/409, block-check каналов и E2EE-отправка с federated-прокси.
tags: [api, bot-api, long-poll, idempotency, e2ee]
sources: [raw/session-state-2026-11-30.md, raw/readme-2026-11-30.md]
created: 2026-11-30
updated: 2026-11-30
---

# Bot API

## Description

Bot API — HTTP-контракт для внешних ботов: long-poll вместо webhook, токен как
учётная запись, кнопки и callbacks, плюс отправка в E2EE-чаты.[^1] Он не описан в
README; детали ниже собраны из журнала работ `docs/SESSION-STATE.md`.

## Idempotency

Зашифрованная отправка требует клиентский `id`: повтор с тем же `id` не создаёт
второе сообщение. Если `id` уже занят чужим сообщением, ответ не выдаёт коллизию
за успех — иначе бот считал бы отправку выполненной.[^2]

## Limits and errors

- `getUpdates` ограничен 2 минутами — бот не должен занимать соединение дольше,
  иначе presence и таймауты врут.[^3]
- Ответы 403/409 отделяют «нет прав» от «конфликт состояния» (например,
  повторная попытка с занятым `id`).[^4]
- Каналы ботов проверяются на блокировки (block-check), чтобы бот не мог обойти
  блокировку пользователя.[^5]
- Токен бота не попадает в историю чата.[^6]

## Federated and E2EE

Федеративный прокси принимает пустую identity — это позволяет ботам работать
между серверами, не выдавая себя за локального пользователя.[^7] E2EE-отправка
использует ту же v3-схему конвертов, что и обычные сообщения, а ключи файлов едут
внутри шифрованного сообщения, поэтому «E2EE bot files» работают и в
федеративных бот-чатах.[^8]

## SDKs

Официальные SDK — TypeScript и Python. В v3 у Python появился `identity_key`, у
TypeScript — `keyVersion`; `botID` подгружается лениво, а signing-ключи обоих SDK
совместимы (32-байтовый seed).[^9]

## Appearances in Sources

- `raw/session-state-2026-11-30.md` §Текущая сессия: исправление findings L42-47 — ошибки, лимиты, block-check, токен.
- `raw/session-state-2026-11-30.md` §Текущая сессия: v3 E2EE L135-140 — idempotency, federated proxy, SDK.
- `raw/session-state-2026-11-30.md` §Остаток L229-235 — callbacks, presence, bot-чаты.

## Related Concepts

- [[mod-bots](pages/mod-bots.md)] — сама бот-платформа: root-бот, presence, bot-чаты.
- [[mod-e2ee](pages/mod-e2ee.md)] — конверты и ключи, на которых держится E2EE-отправка.
- [[api-federation-protocol](pages/api-federation-protocol.md)] — почему пустая identity в прокси допустима.

[^1]: raw/session-state-2026-11-30.md §Сделано L167-169 — "Bot API, кнопки, callbacks, federated bot chats, E2EE bot files, Python SDK"
[^2]: raw/session-state-2026-11-30.md §Текущая сессия: v3 E2EE L139-140 — "Bot API: зашифрованная отправка требует клиентский `id`, чужая коллизия id не выдаётся за успех"
[^3]: raw/session-state-2026-11-30.md §Остаток L231-233 — "`getUpdates` ограничен 2 минутами"
[^4]: raw/session-state-2026-11-30.md §Текущая сессия: исправление findings L46-47 — "Bot API 403/409, лимит long-poll, block-check бот-каналов, токен вне истории чата."
[^5]: raw/session-state-2026-11-30.md §Текущая сессия: исправление findings L46-47 — "block-check бот-каналов"
[^6]: raw/session-state-2026-11-30.md §Текущая сессия: исправление findings L46-47 — "токен вне истории чата"
[^7]: raw/session-state-2026-11-30.md §Текущая сессия: v3 E2EE L140 — "федеративный прокси принимает пустую identity."
[^8]: raw/session-state-2026-11-30.md §Сделано L167-169 — "federated bot chats, E2EE bot files"
[^9]: raw/session-state-2026-11-30.md §Текущая сессия: v3 E2EE L135-136 — "SDK: Python `identity_key`, TS `keyVersion`; `botID` подгружается лениво; signing-ключи TS/Python совместимы (32-байтовый seed)."
