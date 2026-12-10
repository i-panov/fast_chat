---
title: SSE hub
category: Modules
summary: Реестр SSE-соединений — индексы по пользователю и сессии, привязка сессии, капы и эвикция, доставка событий и cleanup typing.
tags: [module, sse, realtime, concurrency, presence]
sources: [raw/backend-sse-hub-2026-11-30.go]
created: 2026-11-30
updated: 2026-12-06
---

# SSE hub

## Description

`Hub` — реестр живых SSE-потоков одного процесса. Он держит три структуры:
`connections` (id → соединение), `userConns` (пользователь → id соединений) и
`sessionConns` (сессия → id соединений); плюс `sync.Map` для последнего времени
`typing`.[^1] Каждое соединение — это канал на 128 событий, мьютекс и
`Authorized`/`ExpiresAt`, которые меняются при привязке сессии.[^2]

## Limits

| Параметр | Значение | Смысл |
|---|---|---|
| `HeartbeatInterval` | 30 с | как часто транспорт шлёт `ping`/проверяет токен |
| `channelBuffer` | 128 событий | буфер одного потока |
| `maxHubConnections` | 10 000 | граница карты соединений на процесс |
| `maxConnectionsPerUser` | 8 | сколько потоков может держать один аккаунт |
| `hubAuthTimeout` | 30 с | сколько неавторизованный поток держит слот |

Капы появились не для красоты: каждый `Register` аллоцирует канал на 128
событий, поэтому аноним, называющий свежие `connectionId`, не должен растить
карту без предела.[^3] Персональный кап защищает и транспортный бэкап в 1024
потока: один аккаунт не может выключить реалтайм всем.[^4]

## Capacity and eviction policy

Когда карта достигла `maxHubConnections`, хаб сначала пытается освободить
просроченные неавторизованные соединения, затем выселяет самое старое
неавторизованное. Если все слоты авторизованы, он логирует переполнение и всё
равно регистрирует новое — возвращать `nil` нельзя, транспорт разыменовывает
результат.[^5]

При достижении персонального капа хаб, наоборот, **отклоняет новый поток**, а не
выселяет живой: эвикция живого потока заставляла клиента переподключаться и
выселять следующий — то есть лавину переподключений.[^6]

## Dropped events and resync

Переполненный канал (128 событий без читателя) дропает событие и инкрементирует
per-connection счётчик. При следующем успешном `Send` хаб кладёт в тот же канал
маркер `resync` с числом дропов — клиент идёт в `/api/sync`, а не ждёт
heartbeat. Маркер один на серию дропов; если канал снова полон, счётчик
сохраняется до следующего успеха. Неизвестное событие старые клиенты
игнорируют, новых оно не ломает.

## Register / Unregister

`Register` заменяет запись с тем же `connectionId`, если она осталась от прошлого
подключения.[^7] `Unregister` закрывает канал только если зарегистрированное
соединение — всё ещё то же самое: переподключение переиспользует id, и `defer` от
старого обработчика не должен закрыть канал нового.[^8] Обе операции
поддерживают индексы в согласованном состоянии — иначе просроченный id навсегда
считался бы в персональном капе и запирал аккаунт от реалтайма.[^9]

## Binding a session

`BindSession` атомарен и возвращает, создал ли он новую привязку; вызывающий
использует это, чтобы не начислять presence повторно. Повторная привязка того же
пользователя и сессии только обновляет `ExpiresAt` и чинит индекс — поток,
потерявший слот при reap или эвикции, иначе отвечал бы 200 и молча не получал
событий.[^10]

Привязка к другому пользователю или сессии отклоняется `ErrConnectionInUse`:
перепривязка утекла бы учёт presence первой привязки.[^11] Проверка сравнения
идёт по `UserID`/`SessionID`, а не по `Authorized`: гонка с истечением могла
сбросить `Authorized` у той же привязки, и это всё ещё реплей.[^12] Персональный
кап проверяется **до** мутации соединения: отклонённая привязка обязана оставить
поток неавторизованным и не проиндексированным.[^13]

## Delivery

`Send` идёт по индексу пользователя, но перепроверяет привязку: устаревшая
запись не должна отдать события чужому пользователю.[^14] Истёкший токен
переводит `Authorized` в `false`, и поток перестаёт получать события, пока
refresh не вернёт его через `UpdateSessionExpiry` — иначе поток остался бы
«зомби», получающим только `ping`.[^15]

Отправка неблокирующая: если канал полон, событие отбрасывается с логом, а не
тормозит остальных получателей.[^16]

`new_message` несёт само сообщение; `thread_message_new` — обёртку
`{threadId, message}`. Клиент принимает и плоский, и обёрнутый вариант для
`new_message`/`message_updated`, а payload без `id`/`chatId` отбрасывает с
предупреждением, чтобы не писать битую строку в IndexedDB. Это закрывает
live-обновление открытого чата: раньше локальный путь слал `{message}`, клиент
читал его как сообщение, и до sync сообщение не появлялось.[^20]

Событие `user_status_changed` при уходе в офлайн несёт `lastSeenAt` (последнюю
durable-активность из `sessions.last_seen_at`) только получателям личного чата;
шапка открытого чата переключается на «был(а) недавно» без перезапроса, а боты
и участники только общих групп поле не получают.[^19]

## Session lifecycle

`CloseSession` закрывает потоки одной сессии, не трогая другие сессии того же
пользователя, и проверяет привязку перед закрытием — устаревшая запись индекса
не должна убить поток, уже принадлежащий другой сессии.[^17] `CloseUserSessions`
закрывает всё у пользователя. Это те операции, на которые опираются logout,
отзыв устройства и бан.

## Typing bookkeeping

Последнее время `typing` живёт в `sync.Map` и чистится горутиной с интервалом,
переданным в `NewHub`; при `Close()` горутина останавливается через `closeCh`.[^18]

## Appearances in Sources

- `raw/backend-sse-hub-2026-11-30.go` L12-73 — константы, ошибки, структуры.
- `raw/backend-sse-hub-2026-11-30.go` L108-252 — регистрация и привязка.
- `raw/backend-sse-hub-2026-11-30.go` L263-359 — закрытие сессий и доставка.

## Related Concepts

- [[api-rest-conventions](pages/api-rest-conventions.md)] — конвенции SSE, которые реализует хаб.
- [[mod-admin](pages/mod-admin.md)] — бан как причина CloseUserSessions.
- [[flow-request-auth](pages/flow-request-auth.md)] — как поток регистрируется до аутентификации и авторизуется отдельным запросом.
- [[mod-store](pages/mod-store.md)] — счётчики соединений и presence на стороне store.
- [[mod-backend](pages/mod-backend.md)] — место хаба среди слоёв.
- [[mod-chat-domain](pages/mod-chat-domain.md)] — presence и маскировка `lastSeenAt` блокировкой.
- [[mod-frontend](pages/mod-frontend.md)] — потребитель событий: шапка чата и `lastSeenAt`.

[^1]: raw/backend-sse-hub-2026-11-30.go §Hub L64-72 — "connections  map[string]*Connection" ... "lastTyping   sync.Map"
[^2]: raw/backend-sse-hub-2026-11-30.go §Connection L47-59 — "Authorized bool" ... "CreatedAt time.Time"
[^3]: raw/backend-sse-hub-2026-11-30.go §const L15-19 — "maxHubConnections bounds the hub map" ... "under pressure the oldest unauthenticated one is evicted."
[^4]: raw/backend-sse-hub-2026-11-30.go §const L20-24 — "maxConnectionsPerUser stops one account from exhausting the transport's" ... "eviction made every client reconnect and evict the next."
[^5]: raw/backend-sse-hub-2026-11-30.go §Register L119-136 — "No stale slots to reclaim." ... "still register (never return nil: the transport dereferences"
[^6]: raw/backend-sse-hub-2026-11-30.go §const L22-23 — "new stream is rejected with ErrTooManyConnections rather than evicting" и "a live one"
[^7]: raw/backend-sse-hub-2026-11-30.go §Register L112-114 — "if existing, ok := h.connections[connectionID]; ok {" ... "h.dropConnectionLocked(existing)"
[^8]: raw/backend-sse-hub-2026-11-30.go §Unregister L169-176 — "Only tear down if this connection is still the registered one." ... "close the new connection's channel."
[^9]: raw/backend-sse-hub-2026-11-30.go §removeFromIndexesLocked L456-457 — "Stale ids left in" и "were counted against maxConnectionsPerUser forever"
[^10]: raw/backend-sse-hub-2026-11-30.go §BindSession L216-223 — "A retried sse-auth must repair the index" ... "return false, nil"
[^11]: raw/backend-sse-hub-2026-11-30.go §BindSession L190-196 — "BindSession atomically binds a connection to a session." ... "ErrConnectionInUse instead of being rebound."
[^12]: raw/backend-sse-hub-2026-11-30.go §BindSession L207-213 — "Compare the binding, not Authorized" ... "and that is still a replay."
[^13]: raw/backend-sse-hub-2026-11-30.go §BindSession L230-240 — "Check the cap before mutating conn" ... "return false, ErrTooManyConnections"
[^14]: raw/backend-sse-hub-2026-11-30.go §Send L338-344 — "The user index is keyed by userID, but verify the binding anyway" ... "continue"
[^15]: raw/backend-sse-hub-2026-11-30.go §UpdateSessionExpiry L318-321 — "refresh proves the session is valid again and must restore the" и "conn.Authorized = true"
[^16]: raw/backend-sse-hub-2026-11-30.go §Send L353-357 — "select {" ... "SSE channel full, dropping event"
[^17]: raw/backend-sse-hub-2026-11-30.go §CloseSession L275-281 — "A stale index entry from an older binding must not close a stream" ... "continue"
[^18]: raw/backend-sse-hub-2026-11-30.go §cleanupLastTyping L424-446 — "ticker := time.NewTicker(cleanupInterval)" ... "case <-h.closeCh:"
[^19]: raw/chat-header-2026-12-02.md §Last seen L37-40 — "An offline `user_status_changed` event carries `lastSeenAt` to the recipients of a private chat only… a bot never carries it"
[^20]: raw/sse-new-message-payload-2026-12-02.md §The bug L9-14 — "wrapped the local event as `{ \"message\": msg }`… `messagesRepo.upsert` then received an object without `id`/`chatId`… swallowed the rejection"; §Contract L16-24 — "`new_message` carries the message object directly…", "The client accepts both `{ message }` and a flat message…", "drops a payload without `id`/`chatId`"
