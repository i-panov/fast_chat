/* eslint-disable max-lines -- the key lifecycle, backup and local-lock API share one module boundary. */
import { getPublicKey } from "../api/index.ts";
import { getEvents, getFileCache, getLocks } from "../runtime.ts";
import { getActiveAccountKey, metaRepo } from "../storage.ts";
import type {
	BackupData,
	IdentityRotation,
	KeyHistoryEntry,
} from "./backup.ts";
import {
	type IdentityKeyPair,
	type KeyPair,
	samePublicKey,
	verifySenderBinding,
} from "./crypto.ts";
import { KEY_TAB_ID } from "./tabId.ts";
export const PRIVATE_KEY_META = "e2ee.privateKey";
export const PUBLIC_KEY_META = "e2ee.publicKey";
export const PUBLIC_KEY_UPLOADED_META = "e2ee.publicKeyUploaded";
export const IDENTITY_PRIVATE_KEY_META = "e2ee.identityPrivateKey";
export const IDENTITY_PUBLIC_KEY_META = "e2ee.identityPublicKey";
export const KEY_VERSION_META = "e2ee.keyVersion";
export const KEY_HISTORY_META = "e2ee.keyHistory";
export const IDENTITY_HISTORY_META = "e2ee.identityHistory";
export const IDENTITY_CHAIN_META = "e2ee.identityChain";
export const LOCAL_LOCK_META = "e2ee.localLock";
export const PASSKEY_LOCK_META = "e2ee.passkeyLock";
export const LOCAL_LOCK_CHANGED_EVENT = "fastchat-local-lock-changed";

// Key material changes (lock/unlock, creation, restore, rotation) invalidate
// cached decryption results, so every such transition emits one event.
export const KEY_MATERIAL_CHANNEL = "fastchat-key-material";
// BroadcastChannel delivers to other objects in the same tab as well; a
// per-tab id lets the listener ignore its own notifications.
export { KEY_TAB_ID } from "./tabId.ts";

function notifyLocalKeyMaterialChanged(): void {
	keyVersionCache.clear();
	getEvents().emit(LOCAL_LOCK_CHANGED_EVENT);
}

export function notifyKeyMaterialChanged(scope: string = accountScope()): void {
	notifyLocalKeyMaterialChanged();
	getEvents().broadcast(KEY_MATERIAL_CHANNEL, { scope, tabId: KEY_TAB_ID });
}

// invalidateKeyMaterialCaches drops this tab's in-memory mirrors after
// another tab rotated/created/restored the key.
export function invalidateKeyMaterialCaches(
	scope: string = accountScope(),
): void {
	keyCacheByAccount.delete(scope);
	identityCacheByAccount.delete(scope);
	keyHistoryByAccount.delete(scope);
	identityHistoryByAccount.delete(scope);
	identityChainByAccount.delete(scope);
	inFlightByAccount.delete(scope);
	keyVersionCache.delete(scope);
	getEvents().emit(LOCAL_LOCK_CHANGED_EVENT);
}

// Security trade-off: the private key is stored in plaintext in the
// per-account IndexedDB (meta store) so messages stay decryptable across
// reloads without asking for a password every time. IndexedDB is
// same-origin: any XSS in the app can read it and with it the message
// history. Mitigations in place: the DB is per-account (no cross-account
// leak on switch), the in-memory mirror is scoped by account, and logout /
// "clear all data" must delete the account's database (see resetAllDBs and
// clearLocalKeys below). A stronger envelope (password-wrapped or
// non-extractable CryptoKey) would remove offline decryption; documented
// here instead of silently assuming IDB is safe.

// Throw when the account has no local key pair but a backup exists on the
// server, so the client asks the user to recover instead of silently
// generating a divergent key pair (which would orphan their old messages).
export class RecoveryRequiredError extends Error {
	constructor() {
		super("account keys are recoverable from a server backup");
	}
}

// Raised for the first key on a single-device account. Generating it makes
// old history unreadable, so the UI must ask before doing it.
export class KeyBackupCheckFailedError extends Error {
	constructor() {
		super("could not check the server key backup");
	}
}

export class NewKeyConfirmationRequiredError extends Error {
	constructor() {
		super("creating a new key pair needs an explicit confirmation");
	}
}

// Raised when generating a key would replace the identity the server still
// publishes. Contacts pin that identity, so without an explicit confirmation
// they would reject every future message from this account while the user
// keeps reading their own messages without noticing.
export class IdentityReplacementRequiredError extends Error {
	constructor() {
		super("creating a new key would replace the account identity");
	}
}

// Raised before any key access when the account has a local PIN lock and the
// keys have not been unlocked in this session.
export class LocalLockRequiredError extends Error {
	constructor() {
		super("local key lock is closed");
	}
}

// Raised when a key operation cannot run while a local unlock factor is
// configured, instead of silently bypassing that factor.
export class LocalLockEnabledError extends Error {
	constructor() {
		super("disable PIN/passkey before rotating the key");
	}
}

// Raised when a rotation would orphan the passkey wrapper of the server
// backup: without the password the new key would be unrecoverable.
export class PasskeyBackupEnabledError extends Error {
	constructor() {
		super("disable passkey backup before rotating the key");
	}
}

// Raised when this device's local key does not correspond to the key the
// server currently publishes (another device rotated or the backup is
// newer). Rotating or saving a backup in this state would overwrite the
// current master key, so the user has to recover first.
export class StaleKeyStateError extends Error {
	constructor() {
		super("local key state is behind the server; restore the backup first");
	}
}

// Raised when the server advertises a different encryption key for a contact
// whose key was already pinned. The pin is not overwritten silently: the user
// must confirm the change (see confirmRecipientKeyChange) before the client
// encrypts anything to the new key.
export class RecipientKeyChangedError extends Error {
	readonly userId: string;
	readonly previousKey: string;
	readonly receivedKey: string;

	constructor(userId: string, previousKey: string, receivedKey: string) {
		super("recipient encryption key changed");
		this.name = "RecipientKeyChangedError";
		this.userId = userId;
		this.previousKey = previousKey;
		this.receivedKey = receivedKey;
	}
}

// Raised when the new public key could not be published. The local key is
// already persisted so a later retry can publish the same version.
export class KeyPublishError extends Error {
	readonly code: string | undefined;

	constructor(cause?: unknown) {
		super("could not publish the new public key");
		this.code =
			typeof cause === "object" && cause !== null && "code" in cause
				? (cause as { code?: string }).code
				: undefined;
	}
}

// Raised when the key was published but its backup was not written. The
// rotation itself succeeded; the user must save the backup again so another
// device can recover the current key.
export class KeyBackupSaveError extends Error {
	readonly code: string | undefined;

	constructor(cause?: unknown) {
		super("key was rotated but the backup could not be saved");
		this.code =
			typeof cause === "object" && cause !== null && "code" in cause
				? (cause as { code?: string }).code
				: undefined;
	}
}

// Identity rotations embedded in every message must stay bounded. Each link
// adds to the payload; an unbounded chain eventually exceeds the server's
// encrypted-payload limit and makes sending fail.
const MAX_IDENTITY_CHAIN_LENGTH = 32;
// Bound the recoverable history so the encrypted backup stays under the
// server's 128 KiB limit even with password and passkey wrappers.
const MAX_KEY_HISTORY_LENGTH = 64;
const MAX_IDENTITY_HISTORY_LENGTH = 64;

function pubKeyCacheKey(userId: string): string {
	return `e2ee.pubkey.${userId}`;
}

// First-seen encryption key of a contact (TOFU). Separate from the TTL cache
// so an expiring cache entry does not erase the pin.
function recipientKeyPinKey(userId: string): string {
	return `e2ee.pinnedRecipientKey.${userId}`;
}

function recipientKeyTrustKey(userId: string): string {
	return `e2ee.recipientKeyTrust.${userId}`;
}

function recipientKeyPendingKey(userId: string): string {
	return `e2ee.recipientKeyPending.${userId}`;
}

interface PendingRecipientKeyChange {
	previousKey: string;
	receivedKey: string;
	keyVersion: number;
	detectedAt: number;
}

// Cached recipient public keys live at most this long before they are
// re-fetched, so a changed key on the server is picked up and the cache
// is refreshed instead of silently encrypting to a stale key forever.
const PUBKEY_CACHE_TTL_MS = 5 * 60 * 1000;

interface CachedPubKey {
	publicKey: string;
	keyVersion: number;
	fetchedAt: number;
}

function isFreshCachedPubKey(value: unknown): value is CachedPubKey {
	if (value === null || typeof value !== "object") return false;
	const c = value as CachedPubKey;
	return (
		typeof c.publicKey === "string" &&
		c.publicKey !== "" &&
		typeof c.keyVersion === "number" &&
		typeof c.fetchedAt === "number" &&
		Date.now() - c.fetchedAt < PUBKEY_CACHE_TTL_MS
	);
}

// Per-account in-memory caches. The active account key scopes them so
// switching accounts (a pure SPA transition, no reload) never leaks one
// account's key pair into another's requests. IndexedDB is already
// per-account; these mirrors keep repeated reads off the DB.
const keyCacheByAccount = new Map<string, KeyPair>();
const identityCacheByAccount = new Map<string, IdentityKeyPair>();
// Key and identity history is secret (old private keys). When a local lock is
// enabled it lives only inside the encrypted blob, so the decrypted copy is
// kept in memory instead of being written back to IndexedDB.
const keyHistoryByAccount = new Map<string, KeyHistoryEntry[]>();
const identityHistoryByAccount = new Map<string, string[]>();
const identityChainByAccount = new Map<string, IdentityRotation[]>();
const keyVersionCache = new Map<string, number>();
// A discarded recovery keeps the server's old version, so the replacement
// key must start above it instead of colliding at version 1.
const forcedVersionByAccount = new Map<string, number>();
// Incremented when the lock closes (or local keys are cleared). A generation
// started before that point must not write plaintext keys afterwards.
const lockEpochByAccount = new Map<string, number>();
const identityInFlightByAccount = new Map<string, Promise<IdentityKeyPair>>();
const ACCOUNT_CHANGED = "account changed while creating the key";

export function hasWebLocks(): boolean {
	return getLocks().hasNativeLocks();
}

function withNamedLock<T>(
	name: string,
	callback: () => Promise<T>,
): Promise<T> {
	return getLocks().withLock(name, callback);
}

function withKeyLock<T>(scope: string, callback: () => Promise<T>): Promise<T> {
	return withNamedLock(`e2ee-key:${scope}`, callback);
}

// Lock operations (PIN/passkey enable/disable/unlock) share this lock with
// rotations so a blob cannot wrap a key that is being replaced concurrently.
export function withAccountKeyLock<T>(
	scope: string,
	callback: () => Promise<T>,
): Promise<T> {
	return withKeyLock(scope, callback);
}

function lockEpoch(scope: string): number {
	return lockEpochByAccount.get(scope) ?? 0;
}

// getLockEpoch lets async decryption detect a lock that closed before React
// committed the state update.
export function getLockEpoch(scope: string = accountScope()): number {
	return lockEpoch(scope);
}

function assertLockEpoch(scope: string, epoch: number): void {
	if (lockEpoch(scope) !== epoch) throw new LocalLockRequiredError();
}

// Identity generation may happen while the device-key lock is already held
// (the first upload includes both public halves), so it uses its own lock.
function withIdentityLock<T>(
	scope: string,
	callback: () => Promise<T>,
): Promise<T> {
	return withNamedLock(`e2ee-identity:${scope}`, callback);
}
const inFlightByAccount = new Map<string, Promise<KeyPair>>();
const inFlightIdByAccount = new Map<string, object>();

function accountScope(): string {
	return getActiveAccountKey() ?? "";
}

// getAccountScope exposes the captured scope for modules that must pin
// destructive lock operations to one account.
export function getAccountScope(): string {
	return accountScope();
}

const RECOVERY_NEEDED_EVENT = "e2ee:recovery-needed";
const NEW_KEY_EVENT = "e2ee:new-key-confirmation-needed";
const IDENTITY_REPLACEMENT_EVENT = "e2ee:identity-replacement-needed";
const SERVER_BACKUP_CHANGED_EVENT = "e2ee:server-backup-changed";
const RECIPIENT_KEY_CHANGED_EVENT = "e2ee:recipient-key-changed";
const LOCAL_LOCK_REMOVED_EVENT = "e2ee:local-lock-removed";
const confirmedNewKey = new Set<string>();
const confirmedIdentityReplacement = new Set<string>();
// Scopes where the user explicitly declined the existing backup: the
// generation path must not mistake that backup for a reason to stop.
const discardingRecovery = new Set<string>();

// Emitted when the active account has no local keys but a backup exists on
// the server. The UI listens and shows a recovery prompt. Like the new-key
// confirmations, keep the last request replayable: ensureAccountKeys can
// fire before the recovery UI subscribes (mobile mounts the listener from a
// hook after the session effect already ran), and losing it leaves the
// user staring at undecryptable history with no prompt.
let pendingRecoveryToken: string | null = null;

function emitRecoveryNeeded(token: string) {
	pendingRecoveryToken = token;
	getEvents().emit(RECOVERY_NEEDED_EVENT, token);
}

export function onRecoveryNeeded(fn: (token: string) => void): () => void {
	const off = getEvents().on(RECOVERY_NEEDED_EVENT, (detail) => {
		fn(detail as string);
	});
	if (pendingRecoveryToken !== null) fn(pendingRecoveryToken);
	return off;
}

export function clearPendingRecovery(token?: string): void {
	if (token === undefined || pendingRecoveryToken === token) {
		pendingRecoveryToken = null;
	}
}

// The confirmation can be requested before the modal mounts (the key check
// runs from a hook, the modal subscribes from the render tree). Keep the last
// request so a late subscriber still sees it instead of losing the prompt.
interface KeyConfirmation {
	token: string;
	scope: string;
}

let pendingNewKey: KeyConfirmation | null = null;
let pendingIdentityReplacement: KeyConfirmation | null = null;

function emitNewKeyConfirmation(token: string, scope: string) {
	pendingNewKey = { token, scope };
	getEvents().emit(NEW_KEY_EVENT, pendingNewKey);
}

export function onNewKeyConfirmationNeeded(
	fn: (token: string, scope?: string) => void,
): () => void {
	const off = getEvents().on(NEW_KEY_EVENT, (raw) => {
		const detail = raw as KeyConfirmation;
		fn(detail.token, detail.scope);
	});
	if (pendingNewKey !== null) fn(pendingNewKey.token, pendingNewKey.scope);
	return off;
}

function clearPendingNewKey(scope: string): void {
	if (pendingNewKey !== null && pendingNewKey.scope === scope) {
		pendingNewKey = null;
	}
}

function clearPendingIdentityReplacement(scope: string): void {
	if (
		pendingIdentityReplacement !== null &&
		pendingIdentityReplacement.scope === scope
	) {
		pendingIdentityReplacement = null;
	}
}

// clearPendingKeyConfirmations drops replayable prompts and their tokens.
// With no scope it clears the currently shown modal's prompt.
export function clearPendingKeyConfirmations(scope?: string): void {
	if (scope === undefined) {
		pendingNewKey = null;
		pendingIdentityReplacement = null;
		return;
	}
	clearPendingNewKey(scope);
	clearPendingIdentityReplacement(scope);
}

// confirmNewKey records the user's explicit choice for the active account.
// The next ensureAccountKeys call may generate the pair.
export function confirmNewKey() {
	const scope = accountScope();
	confirmedNewKey.add(scope);
	clearPendingNewKey(scope);
}

// confirmIdentityReplacement records a second, explicit confirmation for the
// destructive case where a new key also replaces the published identity.
export function confirmIdentityReplacement() {
	const scope = accountScope();
	confirmedIdentityReplacement.add(scope);
	clearPendingIdentityReplacement(scope);
}

export function onIdentityReplacementNeeded(
	fn: (token: string, scope?: string) => void,
): () => void {
	const off = getEvents().on(IDENTITY_REPLACEMENT_EVENT, (raw) => {
		const detail = raw as KeyConfirmation;
		fn(detail.token, detail.scope);
	});
	if (pendingIdentityReplacement !== null) {
		fn(pendingIdentityReplacement.token, pendingIdentityReplacement.scope);
	}
	return off;
}

function emitIdentityReplacementNeeded(token: string, scope: string) {
	pendingIdentityReplacement = { token, scope };
	getEvents().emit(IDENTITY_REPLACEMENT_EVENT, pendingIdentityReplacement);
}

// Server-backup state changes (saved, deleted, passkey wrapper added or
// removed) are separate from key-material changes: they must refresh the
// settings panels without dropping the in-memory master key.
export function notifyServerBackupChanged(): void {
	getEvents().emit(SERVER_BACKUP_CHANGED_EVENT);
}

export function onServerBackupChanged(listener: () => void): () => void {
	return getEvents().on(SERVER_BACKUP_CHANGED_EVENT, () => listener());
}

export interface RecipientKeyChange {
	userId: string;
	previousKey?: string;
	receivedKey?: string;
	confirmed?: boolean;
}

export function onRecipientKeyChanged(
	fn: (change: RecipientKeyChange) => void,
): () => void {
	return getEvents().on(RECIPIENT_KEY_CHANGED_EVENT, (detail) => {
		fn(detail as RecipientKeyChange);
	});
}

// Emitted when restoring a backup removes an existing local PIN/passkey
// wrapper. The shared key layer cannot warn on its own (headless callers and
// the mobile client have no dialog here), so the UI subscribes to this event.
export function notifyLocalLockRemoved(scope: string): void {
	getEvents().emit(LOCAL_LOCK_REMOVED_EVENT, { scope });
}

export function onLocalLockRemoved(fn: (scope: string) => void): () => void {
	return getEvents().on(LOCAL_LOCK_REMOVED_EVENT, (detail) => {
		const scope = (detail as { scope?: unknown } | undefined)?.scope;
		fn(typeof scope === "string" ? scope : "");
	});
}

// getMyKeyVersion returns the local master key version. Older state without
// the marker is version 1.
export async function getMyKeyVersion(
	scope: string = accountScope(),
): Promise<number> {
	const cached = keyVersionCache.get(scope);
	if (cached !== undefined) return cached;
	const value = await metaRepo.getFor(scope, KEY_VERSION_META);
	const version = typeof value === "number" && value >= 1 ? value : 1;
	keyVersionCache.set(scope, version);
	return version;
}

// getRecipientPublicKey returns another user's public key, fetching and
// caching it from the server (transparently proxying federated users).
// The cache expires after a few minutes so key changes are picked up.
async function getRecipientPublicKey(
	token: string,
	userId: string,
): Promise<{ publicKey: string; keyVersion: number }> {
	const scope = accountScope();
	const cached = await metaRepo.getFor(scope, pubKeyCacheKey(userId));
	if (isFreshCachedPubKey(cached)) {
		return { publicKey: cached.publicKey, keyVersion: cached.keyVersion };
	}
	const stale =
		typeof cached === "object" &&
		cached !== null &&
		typeof (cached as CachedPubKey).publicKey === "string" &&
		typeof (cached as CachedPubKey).keyVersion === "number"
			? (cached as CachedPubKey)
			: null;

	let publicKey: string;
	let masterKeyVersion: number;
	let keyIdentityKey: string | undefined;
	let keyIdentitySig: string | undefined;
	try {
		const fetched = await getPublicKey(token, userId);
		publicKey = fetched.publicKey;
		masterKeyVersion = fetched.masterKeyVersion;
		keyIdentityKey = (fetched as { keyIdentityKey?: unknown }).keyIdentityKey as
			| string
			| undefined;
		keyIdentitySig = (fetched as { keyIdentitySig?: unknown }).keyIdentitySig as
			| string
			| undefined;
	} catch (err) {
		// Offline/5xx: a slightly stale key is better than dropping the
		// message as "no key". A 4xx means the server answered (404: user has
		// no key, 401: session is invalid) and the stale key may be wrong.
		const status =
			typeof err === "object" && err !== null && "status" in err
				? (err as { status?: unknown }).status
				: undefined;
		const transient = typeof status !== "number" || status >= 500;
		if (stale !== null && transient) {
			return {
				publicKey: stale.publicKey,
				keyVersion: stale.keyVersion,
			};
		}
		throw err;
	}
	// biome-ignore lint/complexity/useMathMinMax: NaN-safe v1 fallback for an absent field.
	const keyVersion = masterKeyVersion >= 1 ? masterKeyVersion : 1;
	// Optional identity signature of the account key: when a server publishes
	// it, verify it against the sender identity before trusting the directory
	// entry. Older servers omit it and the TOFU confirmation below remains the
	// binding.
	if (keyIdentityKey !== undefined && keyIdentitySig !== undefined) {
		const valid = await verifySenderBinding(
			keyIdentityKey,
			`account-key:${keyVersion}`,
			publicKey,
			keyIdentitySig,
		);
		if (!valid) {
			throw new Error("recipient encryption key identity signature is invalid");
		}
	}
	// The directory is served by the same server that could swap the key, so
	// pin the first key seen for this contact. A later change is not
	// overwritten silently: it raises RecipientKeyChangedError until the user
	// explicitly confirms the new key.
	const pinKey = recipientKeyPinKey(userId);
	const pinnedRaw = await metaRepo.getFor(scope, pinKey);
	const pinned = typeof pinnedRaw === "string" ? pinnedRaw : "";
	const trustedRaw = await metaRepo.getFor(scope, recipientKeyTrustKey(userId));
	const trustedKeys = Array.isArray(trustedRaw)
		? trustedRaw.filter((item): item is string => typeof item === "string")
		: [];
	const trusted =
		trustedKeys.some((key) => samePublicKey(key, publicKey)) ||
		(pinned !== "" && samePublicKey(pinned, publicKey));
	if (pinned !== "" && !trusted) {
		const pending: PendingRecipientKeyChange = {
			previousKey: pinned,
			receivedKey: publicKey,
			keyVersion,
			detectedAt: Date.now(),
		};
		const previousPending = (await metaRepo.getFor(
			scope,
			recipientKeyPendingKey(userId),
		)) as Partial<PendingRecipientKeyChange> | null;
		const alreadyPending =
			previousPending !== null &&
			typeof previousPending === "object" &&
			typeof previousPending.receivedKey === "string" &&
			samePublicKey(previousPending.receivedKey, publicKey);
		if (!alreadyPending) {
			await metaRepo.setNoNotifyFor(
				scope,
				recipientKeyPendingKey(userId),
				pending,
			);
		}
		console.warn("recipient encryption key changed", userId);
		getEvents().emit(RECIPIENT_KEY_CHANGED_EVENT, {
			userId,
			previousKey: pinned,
			receivedKey: publicKey,
		} satisfies RecipientKeyChange);
		throw new RecipientKeyChangedError(userId, pinned, publicKey);
	}
	if (pinned === "") {
		await metaRepo.setNoNotifyFor(scope, pinKey, publicKey);
	}
	// Do not cache an unconfirmed key under the pin; a trusted key (pin or
	// previously confirmed historical key) may be used normally.
	await metaRepo.setNoNotifyFor(scope, pubKeyCacheKey(userId), {
		publicKey,
		keyVersion,
		fetchedAt: Date.now(),
	});

	return { publicKey, keyVersion };
}

// confirmRecipientKeyChange records the user's explicit acceptance of a
// rotated encryption key. expectedKey guards against confirming a different
// key than the one the dialog displayed.
export function confirmRecipientKeyChange(
	userId: string,
	expectedKey: string,
): Promise<void> {
	const scope = accountScope();
	return withKeyLock(`recipient-key:${scope}`, async () => {
		const pendingRaw = await metaRepo.getFor(
			scope,
			recipientKeyPendingKey(userId),
		);
		const pending = pendingRaw as Partial<PendingRecipientKeyChange> | null;
		if (
			pending === null ||
			typeof pending !== "object" ||
			typeof pending.receivedKey !== "string" ||
			!samePublicKey(pending.receivedKey, expectedKey)
		) {
			throw new Error("recipient key confirmation is stale");
		}
		const pinKey = recipientKeyPinKey(userId);
		const pinnedRaw = await metaRepo.getFor(scope, pinKey);
		const pinned = typeof pinnedRaw === "string" ? pinnedRaw : "";
		const trustedRaw = await metaRepo.getFor(
			scope,
			recipientKeyTrustKey(userId),
		);
		const trusted = Array.isArray(trustedRaw)
			? trustedRaw.filter((item): item is string => typeof item === "string")
			: [];
		const merged = [...trusted];
		for (const key of [pinned, pending.receivedKey]) {
			if (key !== "" && !merged.some((known) => samePublicKey(known, key))) {
				merged.push(key);
			}
		}
		await metaRepo.setNoNotifyFor(scope, pinKey, pending.receivedKey);
		await metaRepo.setNoNotifyFor(scope, recipientKeyTrustKey(userId), merged);
		await metaRepo.setNoNotifyFor(scope, recipientKeyPendingKey(userId), null);
		const keyVersion =
			typeof pending.keyVersion === "number" ? pending.keyVersion : 1;
		await metaRepo.setNoNotifyFor(scope, pubKeyCacheKey(userId), {
			publicKey: pending.receivedKey,
			keyVersion,
			fetchedAt: Date.now(),
		});
		getEvents().emit(RECIPIENT_KEY_CHANGED_EVENT, {
			userId,
			previousKey: pinned,
			receivedKey: pending.receivedKey,
			confirmed: true,
		} satisfies RecipientKeyChange & { confirmed: boolean });
	});
}

export function pendingRecipientKeyChange(
	userId: string,
	scope: string = accountScope(),
): Promise<PendingRecipientKeyChange | null> {
	return metaRepo
		.getFor(scope, recipientKeyPendingKey(userId))
		.then((raw) =>
			raw === null || raw === undefined
				? null
				: (raw as PendingRecipientKeyChange),
		);
}

// hasPinLock reports whether this account's keys are wrapped by a PIN.
export async function hasPinLock(
	scope: string = accountScope(),
): Promise<boolean> {
	const blob = await metaRepo.getFor(scope, LOCAL_LOCK_META);
	return typeof blob === "string" && blob !== "";
}

// Cached lock presence lets synchronous callers (media rendering) avoid an
// IndexedDB read per attachment. hasLocalLock fills it on mount/events.
const localLockConfiguredByScope = new Map<string, boolean>();

export function isLocalLockConfigured(
	scope: string = accountScope(),
): boolean | undefined {
	return localLockConfiguredByScope.get(scope);
}

// hasLocalLock reports whether any local unlock factor protects the keys.
export async function hasLocalLock(
	scope: string = accountScope(),
): Promise<boolean> {
	const passkey = await metaRepo.getFor(scope, PASSKEY_LOCK_META);
	const configured =
		(await hasPinLock(scope)) ||
		(typeof passkey === "string" && passkey !== "");
	localLockConfiguredByScope.set(scope, configured);
	return configured;
}

// setUnlockedMasterKeys installs keys decrypted from the local lock. They
// stay in memory only; nothing is written back to IndexedDB. expectedEpoch
// makes a slow decrypt that finished after a remote/"lock now" request lose
// to the lock instead of silently reopening the session.
export async function setUnlockedMasterKeys(
	data: BackupData,
	scope: string = accountScope(),
	expectedEpoch?: number,
): Promise<void> {
	if (expectedEpoch !== undefined) assertLockEpoch(scope, expectedEpoch);
	if (data.keyVersion < (await getMyKeyVersion(scope))) {
		throw new StaleKeyStateError();
	}
	if (expectedEpoch !== undefined) assertLockEpoch(scope, expectedEpoch);
	keyCacheByAccount.set(scope, data.keyPair);
	identityCacheByAccount.set(scope, data.identityKeyPair);
	keyHistoryByAccount.set(scope, data.keyHistory ?? []);
	identityHistoryByAccount.set(scope, data.identityHistory ?? []);
	identityChainByAccount.set(scope, data.identityChain ?? []);
	await metaRepo.setNoNotifyFor(scope, KEY_VERSION_META, data.keyVersion);
	keyVersionCache.set(scope, data.keyVersion);
	// History is secret: it stays in memory while the lock is closed and must
	// not remain in plaintext IndexedDB.
	await Promise.all([
		metaRepo.setNoNotifyFor(scope, KEY_HISTORY_META, null),
		metaRepo.setNoNotifyFor(scope, IDENTITY_HISTORY_META, null),
		metaRepo.setNoNotifyFor(scope, IDENTITY_CHAIN_META, null),
	]);
}

// isLocalLockUnlocked reports whether the keys are available in this session.
export function isLocalLockUnlocked(scope: string = accountScope()): boolean {
	return keyCacheByAccount.has(scope) && identityCacheByAccount.has(scope);
}

// lockLocalKeys forgets the in-memory master key without touching the lock.
export function lockLocalKeys(scope: string = accountScope()): void {
	lockEpochByAccount.set(scope, lockEpoch(scope) + 1);
	keyCacheByAccount.delete(scope);
	identityCacheByAccount.delete(scope);
	keyHistoryByAccount.delete(scope);
	identityHistoryByAccount.delete(scope);
	identityChainByAccount.delete(scope);
	identityInFlightByAccount.delete(scope);
	inFlightByAccount.delete(scope);
	void getFileCache().clearDecryptedFileCache(scope === "" ? null : scope);
	notifyLocalKeyMaterialChanged();
}

export function requestRecoveryAfterForgotPin(token: string): void {
	emitRecoveryNeeded(token);
}

// clearLocalKeys drops the cached key pair and removes both halves from the
// active account's IndexedDB. Call it on logout / account removal so the next
// user of the device cannot recover the previous account's private key from
// the local database. strict makes a failed delete fatal: destructive paths
// (discard recovery) must not continue with a half-wiped account.
export function clearLocalKeys(
	scope: string = accountScope(),
	options?: { strict?: boolean },
): Promise<void> {
	return withKeyLock(scope, () => clearLocalKeysLocked(scope, options));
}

async function clearLocalKeysLocked(
	scope: string,
	options?: { strict?: boolean },
): Promise<void> {
	lockEpochByAccount.set(scope, lockEpoch(scope) + 1);
	keyCacheByAccount.delete(scope);
	keyVersionCache.delete(scope);
	keyHistoryByAccount.delete(scope);
	identityHistoryByAccount.delete(scope);
	identityChainByAccount.delete(scope);
	identityInFlightByAccount.delete(scope);
	inFlightByAccount.delete(scope);
	inFlightIdByAccount.delete(scope);
	confirmedNewKey.delete(scope);
	confirmedIdentityReplacement.delete(scope);
	discardingRecovery.delete(scope);
	clearPendingKeyConfirmations(scope);
	const wipe = metaRepo.deleteManyFor(scope, [
		PUBLIC_KEY_META,
		PRIVATE_KEY_META,
		PUBLIC_KEY_UPLOADED_META,
		IDENTITY_PUBLIC_KEY_META,
		IDENTITY_PRIVATE_KEY_META,
		KEY_VERSION_META,
		LOCAL_LOCK_META,
		PASSKEY_LOCK_META,
		KEY_HISTORY_META,
		IDENTITY_HISTORY_META,
		IDENTITY_CHAIN_META,
	]);
	// Logout is best-effort (the account database is deleted right after);
	// a destructive reset must report a failed wipe instead of leaving
	// wrappers around keys that are already gone.
	if (options?.strict === true) await wipe;
	else await wipe.catch(() => {});
	identityCacheByAccount.delete(scope);
}

// getRecipientDeviceKeys returns the master key of every member. v3 keys a
// message to the account, not to an individual browser session.
export interface RecipientDeviceKey {
	keyId: string;
	publicKey: string;
	keyVersion: number;
}

export async function getRecipientDeviceKeys(
	token: string,
	userIds: string[],
): Promise<Map<string, RecipientDeviceKey[]>> {
	const out = new Map<string, RecipientDeviceKey[]>();
	await Promise.all(
		userIds.map(async (userId) => {
			try {
				const { publicKey, keyVersion } = await getRecipientPublicKey(
					token,
					userId,
				);
				if (publicKey !== "") {
					out.set(userId, [{ keyId: userId, publicKey, keyVersion }]);
				}
			} catch (err) {
				if (err instanceof RecipientKeyChangedError) throw err;
				// The caller reports the missing key.
			}
		}),
	);
	return out;
}

// Shared with sibling key modules (identity.ts, keyBackup.ts, keyRotation.ts).
// Not part of the keys.ts public API.
export {
	ACCOUNT_CHANGED,
	accountScope,
	assertLockEpoch,
	clearPendingIdentityReplacement,
	confirmedIdentityReplacement,
	confirmedNewKey,
	discardingRecovery,
	emitIdentityReplacementNeeded,
	emitNewKeyConfirmation,
	emitRecoveryNeeded,
	forcedVersionByAccount,
	identityCacheByAccount,
	identityChainByAccount,
	identityHistoryByAccount,
	identityInFlightByAccount,
	inFlightByAccount,
	inFlightIdByAccount,
	keyCacheByAccount,
	keyHistoryByAccount,
	lockEpoch,
	lockEpochByAccount,
	MAX_IDENTITY_CHAIN_LENGTH,
	MAX_IDENTITY_HISTORY_LENGTH,
	MAX_KEY_HISTORY_LENGTH,
	withIdentityLock,
	withKeyLock,
};
