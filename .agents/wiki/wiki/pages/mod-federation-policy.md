---
title: Federation peer policy and pinned keys
category: Modules
summary: Кто может федерироваться с этим сервером (open/allowlist/blocklist, настраивается в админке) и где живут TOFU-пины ключей пиров (в БД, с ротацией через админ-API).
tags: [module, federation, security, admin]
sources: [raw/frontend-e2ee-crypto-2026-12-06.ts]
created: 2026-12-14
updated: 2026-12-27
---

# Federation peer policy and pinned keys

## Description

Федерация по умолчанию **открытая**: любой сервер, знающий домен, может
инициировать обмен. Это удобно, но не даёт владельцу инстанса никакого контроля
над тем, с кем он федерируется. Поэтому политика вынесена в настройки, а не в
конфиг-файл: владелец решает её из админки, без рестарта и правки файлов на
сервере.

`FederationPolicy` — единственная строка в БД с фиксированным `id = 1` и полем
`mode`; смена режима перезаписывает ту же строку (раньше строки копились по
`mode` и читался лексикографически меньший режим). Домены и списки
канонизируются (`internal/feddomain`: нижний регистр, без завершающей точки и
`:443`), поэтому `EVIL.com:443` не обходит blocklist; неизвестный режим и
ошибка чтения политики закрывают федерацию (fail-closed). При сохранении режим
валидируется как `open`/`allowlist`/`blocklist`, пустые и повторяющиеся
элементы списков отбрасываются.[^1]

| Режим | Поведение |
|---|---|
| `open` (по умолчанию) | Любой домен допускается. |
| `allowlist` | Только домены из `allowlist` (через запятую). |
| `blocklist` | Все, кроме доменов из `blocklist`. |

Ключ пира при ротации проверяется как PEM RSA и сохраняется под каноническим
доменом; входящий catch-up ограничивает курсор `ServerNow`/`NextSince` часами
этого сервера плюс минута допуска и отстаёт от текущего времени на safety lag
(`service/sync.go`), чтобы поздняя запись не потерялась навсегда.[^1]

Проверка стоит в `Manager.getPublicKey`: заблокированный домен не доходит до
DNS-резолва и HTTP-запроса `.well-known`. Это важно — иначе входящий запрос от
произвольного домена заставлял бы сервер делать сетевой round-trip (усиление
DoS). Отсюда же следствие: смена политики действует на следующий запрос, без
перезапуска.

## Ключи пиров: TOFU-пины в БД

Первый увиденный ключ пира запоминается (TOFU). Раньше пин жил только в памяти
процесса: рестарт его терял, а смена ключа пира требовала рестарта сервера.
Теперь пин лежит в таблице `peer_keys` (`domain`, `public_key`, `pinned_at`,
`rotated_at`) и переживает рестарт. `server.Run` загружает известные пины в
менеджер на старте.

Владение ключом:
- **ротация** — админ вставляет новый PEM; старый ключ заменяется, событие
  пишется в аудит-лог;
- **забыть** — удаляет пин; следующий контакт с пиром снова идёт по TOFU.

Ротация не должна быть автоматической: подмена ключа пира — это ровно то, что
делает атакующий при перехвате домена, поэтому решение принимает человек.

## API

| Метод | Путь | Смысл |
|---|---|---|
| `GET` | `/api/admin/federation/policy` | Текущая политика |
| `PUT` | `/api/admin/federation/policy` | Задать режим и списки |
| `GET` | `/api/admin/federation/peer-keys` | Закреплённые ключи |
| `POST` | `/api/admin/federation/peer-keys/{domain}` | Ротировать ключ |
| `DELETE` | `/api/admin/federation/peer-keys/{domain}` | Удалить пин |

Все — только для админов, изменения пишутся в аудит-лог (`set_federation_policy`,
`rotate_peer_key`, `delete_peer_key`).

## UI

Вкладка «Федерация» в админке: выбор режима, поля списков, таблица пиров с
кнопками «Ротировать» и «Забыть».

## Ограничения

- Списки — это домены, не шаблоны: поддомены перечисляются явно.
- Политика не влияет на уже созданные реплики чатов: она гейтит только новые
  контакты и проверку подписей.
- Ключи в БД — единственный источник истины для пинов; ручная правка таблицы в
  обход админки не поддерживается (только через `DELETE`/`POST`).

[^2]: backend/federation/outbox.go §dispatchOutbox, backend/federation/federation.go §lookupVerifyKey/confirmVerifiedKey, §LoadOrGenerateKeys, §isUnsafeIP; backend/federation/client.go §RequestWithLimit; backend/store/federation.go §ReplayFederationDeadLetter — добор ревью 2026-12-26: TOFU-пин только после проверки подписи, per-peer async outbox, запрет inline retry POST, атомарный replay DLQ, защита от потери ключа и SSRF-диапазоны.

[^1]: backend/internal/feddomain/feddomain.go §Normalize, §NormalizeList; backend/store/federation_policy.go §GetFederationPolicy, §SetFederationPolicy, §PeerAllowed; backend/service/peer_keys.go §AdminSetFederationPolicy; backend/service/sync.go §syncCursorSafetyLag; backend/service/federation_catchup.go §clampPeerCursor.
