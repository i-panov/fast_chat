---
title: E2EE keystore (client)
category: Modules
summary: Хранилище ключей на клиенте — мета-ключи IndexedDB на аккаунт, Web Locks с fallback-лизом, epoch лока, состояние серверного бэкапа и правила локального PIN.
tags: [module, e2ee, keystore, indexeddb, web-locks, backup]
sources: [raw/frontend-e2ee-keys-2026-11-30.ts, raw/frontend-e2ee-keys-2026-12-03.ts, raw/frontend-e2ee-localLock-2026-11-30.ts, raw/frontend-identity-trust-2026-12-06.ts]
created: 2026-11-30
updated: 2026-12-06
---

# E2EE keystore (client)

## Description

`packages/shared/src/e2ee/keys.ts` управляет жизненным циклом ключей аккаунта (`frontend/src/e2ee/keys.ts` — реэкспорт); браузерные адаптеры портов лежат в `frontend/src/platform/` (см. [[mod-shared](pages/mod-shared.md)]):
хранением в мета-записях IndexedDB, кэшами в памяти, сериализацией операций
между вкладками и состоянием серверного бэкапа.[^1] `localLock.ts` добавляет
локальный PIN, троттлинг неверных попыток и стирание plaintext-ключей при
блокировке.[^2]

## Storage layout

Ключи и история лежат в мета-записях по scope аккаунта: приватный и публичный
X25519-ключ, identity-ключи Ed25519, версия ключа, история ключей, история
identity, подписанная цепочка ротаций, а также блобы локального PIN и
passkey.[^3] Профиль аккаунта в scope важен: все операции чтения и записи
привязаны к захваченному аккаунту, а не к «текущему».[^4]

## Serialization between tabs

Операции с ключами идут под именованным Web Lock на аккаунт
(`e2ee-key:<scope>`), поэтому создание, ротация и восстановление не могут
пересечься между вкладками.[^5] Если Web Locks нет, используется более слабый
лиз в `localStorage` с TTL и предупреждением: приложение работает, но
предупреждает, что вкладку лучше держать одну.[^6]

Отдельный `epoch` лока позволяет асинхронной расшифровке заметить, что замок
закрылся до того, как React успел обновить состояние: несовпадение epoch бросает
`LocalLockRequiredError`.[^7]

Identity генерируется под отдельным локом (`e2ee-identity:<scope>`), потому что
первый upload включает обе публичные половины и может выполняться, пока лок
device-ключа уже занят.[^8]

## Contact identity pins

Пины чужих identity лежат в мета-записях `e2ee.identity.<userId>` и
`e2ee.identityTrust.<userId>` в scope аккаунта. Подписанная ротация обновляет пин
автоматически; неподписанную замену можно подтвердить вручную — тогда новый ключ
становится пином, а старая identity остаётся в списке доверенных, чтобы старые
подписи проверялись. Подтверждение принимает все накопленные ключи отправителя, не откатывает пин на уже доверенный ключ, пишет мета-записи под ключевым локом без live-query уведомления,
затем явно будит превью чатов и рассылает `e2ee:identity-trusted` (окно +
`BroadcastChannel`), по которому кэш расшифровки перечитывает сообщения.[^20]

## Backup state machine

`getServerBackupState` различает шесть состояний: `none`, `backup`, `legacy`,
`stale`, `local-stale`, `unknown`.[^9] 404 означает подтверждённое отсутствие,
любая другая ошибка — `unknown`, чтобы клиент **никогда не затёр** существующий
бэкап, когда не может его прочитать.[^10] Несовместимый или незапароленный blob
помечается `legacy` отдельно от «нет бэкапа», чтобы UI сказал «старый
непригоден», а не перезаписал его молча.[^11] Версии сравниваются: бэкап старее
локального ключа — `stale`, новее — `local-stale`.[^12]

Требование восстановления появляется, когда локальных ключей нет, а бэкап
есть.[^13] Если серверный ключ не совпадает с локальным, генерация нового ключа
требует явного подтверждения пользователя; замена опубликованной identity —
второго, отдельного подтверждения.[^14]

Запросы подтверждения запоминаются вместе со scope аккаунта до подписки UI:
поздний подписчик получает сохранённый prompt, а ротация токена того же
аккаунта не теряет его. Событие чужого scope отклоняется, хотя содержит
активный токен. Закрытие диалога, выход из аккаунта и фактическое появление
ключа или identity очищают pending, чтобы prompt не всплыл повторно и не держал
старый bearer-токен в памяти.[^19]

## Local PIN

PIN — ровно 6 цифр; слабые и монотонные последовательности отклоняются до
обёртки ключа, потому что 6 цифр дают около 20 бит даже без офлайн-KDF.[^15]
После трёх неверных попыток включается экспоненциальный троттлинг: 5 секунд,
удвоение, максимум 5 минут; это не защищает от копирования IndexedDB, но
останавливает подбор на чужом устройстве.[^16]

При включении лока ключи шифруются в blob через `encryptBackupData`, а
plaintext-ключи стираются из мета-записей; после этого для работы нужен
unlock.[^17] Включение и выключение лока идут под тем же ключевым локом, что и
ротация, — иначе blob мог бы обернуть ключ, который в этот момент заменяют.[^18]

## Appearances in Sources

- `raw/frontend-e2ee-keys-2026-11-30.ts` L31-49 — имена мета-записей и каналов.
- `raw/frontend-e2ee-keys-2026-11-30.ts` L543-588 — состояние бэкапа.
- `raw/frontend-e2ee-localLock-2026-11-30.ts` L36-135 — PIN, троттлинг, стирание.

## Related Concepts

- [[mod-e2ee-crypto](pages/mod-e2ee-crypto.md)] — примитивы, которыми оперирует это хранилище.
- [[dec-account-master-key](pages/dec-account-master-key.md)] — почему бэкап и ротация устроены именно так.
- [[mod-e2ee](pages/mod-e2ee.md)] — E2EE v3 на уровне системы и модели угроз.
- [[mod-client-storage](pages/mod-client-storage.md)] — остальные сторы IndexedDB и кэш расшифрованных файлов.
- [[mod-frontend](pages/mod-frontend.md)] — RecoveryModal и подтверждение смены ключа подписи.

[^1]: raw/frontend-e2ee-keys-2026-11-30.ts §imports L10-31 — "metaRepo" и "e2ee.privateKey"
[^2]: raw/frontend-e2ee-localLock-2026-11-30.ts §imports L1-32 — "metaRepo" и "keys.ts"
[^3]: raw/frontend-e2ee-keys-2026-11-30.ts §meta constants L31-41 — "e2ee.privateKey" и "e2ee.passkeyLock"
[^4]: raw/frontend-e2ee-keys-2026-11-30.ts §getAccountScope L459-460 — "export function getAccountScope(): string {" ... "return accountScope();"
[^5]: raw/frontend-e2ee-keys-2026-11-30.ts §withKeyLock L415-425 — "function withKeyLock<T>(scope: string, callback: () => Promise<T>): Promise<T> {" ... "return withKeyLock(scope, callback);"
[^6]: raw/frontend-e2ee-keys-2026-11-30.ts §warnWebLocksMissing L313 — "Web Locks API is unavailable: cross-tab key operations fall back to a weaker localStorage lease."
[^7]: raw/frontend-e2ee-keys-2026-11-30.ts §assertLockEpoch L432-439 — "getLockEpoch lets async decryption detect a lock that closed before React" ... "throw new LocalLockRequiredError();"
[^8]: raw/frontend-e2ee-keys-2026-11-30.ts §withIdentityLock L442-443 — "Identity generation may happen while the device-key lock is already held" ... "so it uses its own lock."
[^9]: raw/frontend-e2ee-keys-2026-11-30.ts §BackupState L167-544 — "none" и "unknown"
[^10]: raw/frontend-e2ee-keys-2026-11-30.ts §getServerBackupState L556-558 — "Distinguishes 404 (no backup) from other failures (unknown," ... "tell."
[^11]: raw/frontend-e2ee-keys-2026-11-30.ts §getServerBackupState L546-570 — "legacy" и "container === null"
[^12]: raw/frontend-e2ee-keys-2026-11-30.ts §getServerBackupState L574-579 — "A backup from before/after a rotation on another device is not a" ... "if (container.masterKeyVersion > localVersion) return LOCAL_STALE_STATE;"
[^13]: raw/frontend-e2ee-keys-2026-11-30.ts §emitRecoveryNeeded L601-602 — "Emitted when the active account has no local keys but a backup exists on" ... "the server."
[^14]: raw/frontend-e2ee-keys-2026-11-30.ts §confirmIdentityReplacement L639 — "second, explicit confirmation" и "confirmIdentityReplacement"
[^15]: raw/frontend-e2ee-localLock-2026-11-30.ts §WEAK_PINS L41-43 — "A 6-digit PIN carries ~20 bits, so an obvious one is guessable even" ... "const WEAK_PINS = new Set(["
[^16]: raw/frontend-e2ee-localLock-2026-11-30.ts §throttle L77-82 — "Repeated wrong PINs are throttled in the local store." ... "THROTTLE_MAX_MS = 5 * 60_000;"
[^17]: raw/frontend-e2ee-localLock-2026-11-30.ts §removePlaintextKeys L137-142 — "async function removePlaintextKeys(scope: string): Promise<void> {" ... "metaRepo.setNoNotifyFor(scope, IDENTITY_PRIVATE_KEY_META, null),"
[^18]: raw/frontend-e2ee-keys-2026-11-30.ts §withAccountKeyLock L419-425 — "Lock operations (PIN/passkey enable/disable/unlock) share this lock with" ... "return withKeyLock(scope, callback);"
[^19]: raw/frontend-e2ee-keys-2026-12-03.ts §clearPendingKeyConfirmations L632-676 — "pendingNewKey" и "pendingIdentityReplacement" несут scope; §onNewKeyConfirmationNeeded L641-651 — replay позднему подписчику; §ensureIdentityKeys L500-545 — pending identity очищается после появления; §ensureAccountKeys L1630-1750 — pending new key очищается после появления; §clearLocalKeysLocked L1943-1947 — pending очищается при выходе.
[^20]: raw/frontend-identity-trust-2026-12-06.ts §identityPin L12-13, §trustSenderIdentity L204-291, §subscribeIdentityTrust L293-326 — пины `e2ee.identity.<id>`/`e2ee.identityTrust.<id>`, старая identity остаётся в доверенных, `notify()` и `e2ee:identity-trusted` через окно и `BroadcastChannel`.
