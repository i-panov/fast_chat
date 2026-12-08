import { metaRepo } from "../db/metaRepo.ts";
import type { IdentityRotation, KeyHistoryEntry } from "./backup.ts";
import {
	generateIdentityKeyPair,
	type IdentityKeyPair,
	type KeyPair,
} from "./crypto.ts";
import {
	ACCOUNT_CHANGED,
	accountScope,
	assertLockEpoch,
	clearPendingIdentityReplacement,
	getMyKeyVersion,
	hasLocalLock,
	IDENTITY_CHAIN_META,
	IDENTITY_HISTORY_META,
	IDENTITY_PRIVATE_KEY_META,
	IDENTITY_PUBLIC_KEY_META,
	identityCacheByAccount,
	identityChainByAccount,
	identityHistoryByAccount,
	identityInFlightByAccount,
	isLocalLockUnlocked,
	KEY_HISTORY_META,
	keyCacheByAccount,
	keyHistoryByAccount,
	LocalLockRequiredError,
	lockEpoch,
	PRIVATE_KEY_META,
	PUBLIC_KEY_META,
	PUBLIC_KEY_UPLOADED_META,
	withIdentityLock,
} from "./keyLocks.ts";
// getIdentityKeyPair returns this account's long-lived Ed25519 identity.
// Unlike the device key it does not change when the browser creates a new
// X25519 pair: recipients pin it once and accept messages from every device
// restored from the same password backup.
export async function getIdentityKeyPair(
	scope: string = accountScope(),
): Promise<IdentityKeyPair | null> {
	const cached = identityCacheByAccount.get(scope);
	if (cached !== undefined) return cached;

	const [publicKey, privateKey] = await Promise.all([
		metaRepo.getFor(scope, IDENTITY_PUBLIC_KEY_META),
		metaRepo.getFor(scope, IDENTITY_PRIVATE_KEY_META),
	]);
	if (typeof publicKey !== "string" || typeof privateKey !== "string") {
		return null;
	}
	const kp = { publicKey, privateKey };
	identityCacheByAccount.set(scope, kp);
	return kp;
}

// ensureIdentityKeys creates the identity on first use. Single-flight per
// account: two concurrent sends must not generate two different identities.
export function ensureIdentityKeys(
	scope: string = accountScope(),
): Promise<IdentityKeyPair> {
	const inFlight = identityInFlightByAccount.get(scope);
	if (inFlight !== undefined) return inFlight;

	const run = (async () => {
		// A closed lock means the identity lives only in the encrypted blob;
		// generating a new one here would write its private half in plaintext
		// and silently break the backup history.
		if ((await hasLocalLock(scope)) && !isLocalLockUnlocked(scope)) {
			throw new LocalLockRequiredError();
		}
		const existing = await getIdentityKeyPair(scope);
		if (existing !== null) {
			clearPendingIdentityReplacement(scope);
			return existing;
		}

		return withIdentityLock(scope, async () => {
			const epoch = lockEpoch(scope);
			identityCacheByAccount.delete(scope);
			const raced = await getIdentityKeyPair(scope);
			if (raced !== null) {
				clearPendingIdentityReplacement(scope);
				return raced;
			}
			if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
			const generated = await generateIdentityKeyPair();
			if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
			// The lock may have closed while the key was being generated;
			// writing it now would bypass the lock and reopen the session.
			assertLockEpoch(scope, epoch);
			if ((await hasLocalLock(scope)) && !isLocalLockUnlocked(scope)) {
				throw new LocalLockRequiredError();
			}
			await storeIdentityKeyPair(generated, scope);
			return generated;
		});
	})().finally(() => identityInFlightByAccount.delete(scope));

	identityInFlightByAccount.set(scope, run);
	return run;
}

async function storeIdentityKeyPair(
	kp: IdentityKeyPair,
	scope: string,
): Promise<void> {
	await metaRepo.setNoNotifyFor(scope, IDENTITY_PUBLIC_KEY_META, kp.publicKey);
	await metaRepo.setNoNotifyFor(
		scope,
		IDENTITY_PRIVATE_KEY_META,
		kp.privateKey,
	);
	// The server needs the identity half too; force the next upload to carry it.
	await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, false);
	identityCacheByAccount.set(scope, kp);
	clearPendingIdentityReplacement(scope);
}

// getMyKeyPair returns the account's E2E key pair from the local cache
// (per-account IndexedDB). Private keys never leave the device.
// Caches the key pair for the session to avoid repeated IDB reads.
export async function getMyKeyPair(
	scope: string = accountScope(),
): Promise<KeyPair | null> {
	const cached = keyCacheByAccount.get(scope);
	if (cached !== undefined) return cached;

	const [publicKey, privateKey] = await Promise.all([
		metaRepo.getFor(scope, PUBLIC_KEY_META),
		metaRepo.getFor(scope, PRIVATE_KEY_META),
	]);

	if (typeof publicKey !== "string" || typeof privateKey !== "string") {
		return null;
	}

	const kp = { publicKey, privateKey };
	keyCacheByAccount.set(scope, kp);
	return kp;
}

export async function getKeyHistory(
	scope: string = accountScope(),
): Promise<KeyHistoryEntry[]> {
	const cached = keyHistoryByAccount.get(scope);
	if (cached !== undefined) return cached;
	const raw = await metaRepo.getFor(scope, KEY_HISTORY_META);
	const history = Array.isArray(raw)
		? raw.filter(
				(entry): entry is KeyHistoryEntry =>
					typeof entry === "object" &&
					entry !== null &&
					typeof (entry as KeyHistoryEntry).version === "number" &&
					typeof (entry as KeyHistoryEntry).keyPair?.publicKey === "string" &&
					typeof (entry as KeyHistoryEntry).keyPair?.privateKey === "string",
			)
		: [];
	keyHistoryByAccount.set(scope, history);
	return history;
}

export async function getIdentityHistory(
	scope: string = accountScope(),
): Promise<string[]> {
	const cached = identityHistoryByAccount.get(scope);
	if (cached !== undefined) return cached;
	const raw = await metaRepo.getFor(scope, IDENTITY_HISTORY_META);
	const history = Array.isArray(raw)
		? raw.filter((value): value is string => typeof value === "string")
		: [];
	identityHistoryByAccount.set(scope, history);
	return history;
}

export async function getIdentityChain(
	scope: string = accountScope(),
): Promise<IdentityRotation[]> {
	const cached = identityChainByAccount.get(scope);
	if (cached !== undefined) return cached;
	const raw = await metaRepo.getFor(scope, IDENTITY_CHAIN_META);
	const chain = Array.isArray(raw)
		? raw.filter(
				(value): value is IdentityRotation =>
					typeof value === "object" &&
					value !== null &&
					typeof (value as IdentityRotation).from === "string" &&
					typeof (value as IdentityRotation).to === "string" &&
					typeof (value as IdentityRotation).signature === "string",
			)
		: [];
	identityChainByAccount.set(scope, chain);
	return chain;
}

// persistUnlockedHistory writes the in-memory history back to IndexedDB.
// Call it only when no local lock remains, otherwise the old private keys
// would return to plaintext storage.
export async function persistUnlockedHistory(
	scope: string = accountScope(),
): Promise<void> {
	const [keyHistory, identityHistory, identityChain] = await Promise.all([
		getKeyHistory(scope),
		getIdentityHistory(scope),
		getIdentityChain(scope),
	]);
	await Promise.all([
		metaRepo.setNoNotifyFor(scope, KEY_HISTORY_META, keyHistory),
		metaRepo.setNoNotifyFor(scope, IDENTITY_HISTORY_META, identityHistory),
		metaRepo.setNoNotifyFor(scope, IDENTITY_CHAIN_META, identityChain),
	]);
}

export async function getKeyPairForVersion(
	version: number,
): Promise<KeyPair | null> {
	if (version === (await getMyKeyVersion())) return getMyKeyPair();
	const entry = (await getKeyHistory()).find(
		(item) => item.version === version,
	);
	return entry?.keyPair ?? null;
}

// Shared with sibling key modules (keyBackup.ts, keyRotation.ts).
// Not part of the keys.ts public API.
export { storeIdentityKeyPair };
