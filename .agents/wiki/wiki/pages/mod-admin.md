---
title: Admin and bans
category: Modules
summary: Админка fast_chat — server.admins с подтверждением e-mail, audit log в транзакции, /api/admin/*, UI /admin (ленивый web-чанк), настройки TTL сообщений в БД и семантика бана.
tags: [module, admin, ban, audit]
sources: [raw/session-state-2026-11-30b.md]
created: 2026-11-30
updated: 2026-12-29
---

# Admin and bans

## Description

Админка держится на трёх вещах: флаги `users.is_admin`/`users.banned`, список
админов в конфиге (`server.admins` — e-mail, подтверждённый кодом) плюс переменная
`FASTCHAT_ADMINS`, и audit log, который пишется в той же транзакции, что и само
изменение.[^1] Наружу это выставлено эндпоинтами `/api/admin/*` и страницей
`/admin`.[^2]

Источник — журнал работ (снапшоты `raw/session-state-*.md`): в README админка не описана.

## Ban semantics

Бан — не просто флаг: он ревокирует сессии, push-подписки и device keys, закрывает
SSE-поток, выключает ботов владельца и запрещает повторный вход.[^3] То есть бан
разрывает все каналы, через которые забаненный аккаунт мог бы продолжить получать
или отправлять данные, а не только блокирует новый логин.

## Audit log

Audit log пишется в той же транзакции, что и изменение состояния. Это осознанно:
иначе при откате транзакции в логе осталась бы запись о действии, которого не
было, — журнал перестал бы быть доказательством.[^4]

## Federation dead letters

`GET /api/admin/federation/dead-letters` показывает операции, от которых
отказался федеративный outbox: peer, method, path, число попыток, причину, время
дропа и `id` строки, плюс счётчик вытесненных in-memory записей. Очередь durable:
строки `federation_dead_letters` переживают рестарт, ретенция — новейшие 1000
(старые вытесняются при вставке).

`POST /api/admin/federation/dead-letters/{id}/replay` возвращает операцию в
outbox как есть (тело уже сериализовано — `EnqueueRaw`) и удаляет строку; вторый
replay той же строки — 404. Повторная отправка — решение оператора, поэтому
действие пишется в audit log (`federation.dead_letter.replay`) отдельной
вставкой: локальной строки, в транзакции которой жил бы аудит, у этого действия
нет.[^8]

## Server settings (message TTL)

Администратор меняет окна редактирования и удаления сообщений в `/admin` → «Настройки» (`GET/PUT /api/admin/settings`, audit `settings.update`). Значения хранятся в singleton-таблице `server_settings` (миграция `00032`): NULL-поля означают отсутствие override, тогда эффективное значение берётся из `message_edit_ttl`/`message_delete_ttl`, а если ключа нет в конфиге — дефолт 300 секунд. Семантика: `> 0` — окно в секундах, `0` — без ограничения, `-1` — действие запрещено. Сервис кеширует эффективные значения на 2 секунды и сбрасывает кеш при сохранении; `/api/config`, обычные и федеративные edit/delete используют их. UI админки web-only и подгружается отдельным lazy-чанком на `/admin` вместе с admin-локалями; в мобильном приложении админки нет.[^9]

## Hardening notes

Первый круг ревью нашёл Critical именно в бан-пути: `verify-code`, `sse-auth` и
закрытие SSE/push, плюс bootstrap админа по username.[^5] Второй круг добавил
проверки на `last-admin` (нельзя остаться без админов) и на аудит.[^6] Отдельно
упомянут durable admin fan-out — рассылка админских событий переживает рестарт.[^7]

## Appearances in Sources

- `raw/session-state-2026-11-30b.md` §Остаток L208-223 — админка, бан, findings ревью.
- `raw/session-state-2026-11-30b.md` §Текущая сессия: исправление findings L47-52 — durable admin fan-out.

## Related Concepts

- [[flow-request-auth](pages/flow-request-auth.md)] — как авторизуется вызов `/api/admin/*`.
- [[mod-sse-hub](pages/mod-sse-hub.md)] — закрытие потоков при бане.
- [[mod-bots](pages/mod-bots.md)] — бан выключает ботов владельца.
- [[mod-backend](pages/mod-backend.md)] — где живут `/api/admin/*` и общие middleware.
- [[mod-e2ee](pages/mod-e2ee.md)] — что именно отзывается вместе с устройством.
- [[mod-frontend](pages/mod-frontend.md)] — `/admin` UI и клиентская реакция на `user_role_updated`.

[^1]: raw/session-state-2026-11-30b.md §Остаток L208-210 — "Админка: `users.is_admin`/`users.banned`, `server.admins` (e-mail, проверенный кодом) + `FASTCHAT_ADMINS`, audit log в той же транзакции, endpoints `/api/admin/*`, UI `/admin`."
[^2]: raw/session-state-2026-11-30b.md §Остаток L210 — "endpoints `/api/admin/*`, UI `/admin`"
[^3]: raw/session-state-2026-11-30b.md §Остаток L210-211 — "Бан ревокирует сессии/push/device keys, закрывает SSE и выключает ботов владельца; повторный вход запрещён."
[^4]: raw/session-state-2026-11-30b.md §Остаток L209 — "audit log в той же транзакции"
[^5]: raw/session-state-2026-11-30b.md §Остаток L216-217 — "Первый — Critical по бану (verify-code, sse-auth, закрытие SSE/push) и bootstrap админа по username"
[^6]: raw/session-state-2026-11-30b.md §Остаток L219-220 — "Minor по pin/unpin, кэшу расшифрованных файлов, SW navigation, last-admin и аудиту."
[^7]: raw/session-state-2026-11-30b.md §Текущая сессия: исправление findings L50 — "durable admin fan-out"

[^8]: backend/transport/admin.go §admin-replay-federation-dead-letter; backend/service/admin.go §AdminReplayFederationDeadLetter; backend/store/federation.go §AddFederationDeadLetter; backend/store/admin.go §AddAdminAudit.
[^9]: backend/service/server_settings.go §AdminSetServerSettings, §EffectiveMessageTTLs; backend/store/server_settings.go §GetServerSettings; backend/store/migrations/00032_server_settings.go; frontend/src/components/admin/SettingsTab.tsx; frontend/src/routes/admin.tsx §loadAdminTranslations; mobile/App.tsx (admin screens removed).
