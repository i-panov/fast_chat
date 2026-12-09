import { metaRepo } from "../db/metaRepo.ts";
import { type KeyPair, samePublicKey } from "./crypto.ts";
import { getIdentityKeyPair, storeIdentityKeyPair } from "./identity.ts";
import { clearServerKeyBackup, readServerKeyState } from "./keyBackup.ts";
import {
	ACCOUNT_CHANGED,
	accountScope,
	clearLocalKeys,
	confirmNewKey,
	discardingRecovery,
	forcedVersionByAccount,
	getMyKeyVersion,
	hasLocalLock,
	IDENTITY_CHAIN_META,
	IDENTITY_HISTORY_META,
	identityChainByAccount,
	identityHistoryByAccount,
	inFlightByAccount,
	KEY_HISTORY_META,
	KeyBackupCheckFailedError,
	KeyPublishError,
	keyHistoryByAccount,
	LocalLockEnabledError,
	NewKeyConfirmationRequiredError,
	PUBLIC_KEY_UPLOADED_META,
	StaleKeyStateError,
} from "./keyLocks.ts";
import { ensureAccountKeys } from "./keyRotationEnsure.ts";
// createNewKey performs the explicit "create a new key" action as one
// operation instead of confirm-then-retry racing with an old in-flight call.
export async function createNewKey(token: string): Promise<KeyPair> {
	const scope = accountScope();
	confirmNewKey();
	const pending = inFlightByAccount.get(scope);
	if (pending !== undefined) {
		// Let the already-running flight observe the confirmation. Do not
		// drop it: a second flight could generate a divergent key pair.
		await pending.catch(() => undefined);
	}
	if (accountScope() !== scope) {
		throw new Error(ACCOUNT_CHANGED);
	}

	try {
		return await ensureAccountKeys(token);
	} catch (err) {
		if (!(err instanceof NewKeyConfirmationRequiredError)) throw err;
		// A concurrent caller claimed the confirmation between the click and
		// this flight. The user already confirmed, so ask once more instead
		// of leaving the dialog open as if the button did nothing.
		confirmNewKey();

		return ensureAccountKeys(token);
	}
}

// discardRecoveryAndGenerate is chosen when the user declines to recover
// a server backup. The stale backup (which holds an older private key) is
// removed and a brand-new key pair is generated in its place.
export async function discardRecoveryAndGenerate(
	token: string,
	options?: {
		resetLocalLock?: boolean;
		allowIdentityRollback?: boolean;
	},
): Promise<KeyPair> {
	const scope = accountScope();
	// No outer withKeyLock here: this path calls clearLocalKeys and
	// ensureAccountKeys, which take the same non-reentrant Web Lock.
	// Clearing the account also removes the PIN/passkey wrappers. That must be
	// an explicit action, not a side effect of declining recovery.
	if ((await hasLocalLock(scope)) && options?.resetLocalLock !== true) {
		throw new LocalLockEnabledError();
	}
	// Keep the existing identity when it is still on this device: contacts
	// pinned it and a fresh unsigned identity would make every new message
	// unreadable for them.
	const previousIdentity = await getIdentityKeyPair(scope);
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	// The server keeps its old public key (now unusable). The replacement
	// must be published above that version: a version-1 key would be
	// rejected as a rollback and the server would keep handing out the old
	// key forever.
	let nextVersion = 1;
	let serverIdentity = "";
	try {
		const server = await readServerKeyState(token, scope);
		if (server.publicKey !== "") nextVersion = server.version + 1;
		serverIdentity = server.identityPublicKey;
	} catch (err) {
		const message = err instanceof Error ? err.message.toLowerCase() : "";
		if (!message.includes("404") && !message.includes("not found")) {
			throw new KeyBackupCheckFailedError();
		}
	}
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	if (options?.allowIdentityRollback !== true) {
		if (previousIdentity === null && serverIdentity !== "") {
			// Without the old identity there is no signed chain; a fresh
			// identity would make every contact reject future messages.
			throw new StaleKeyStateError();
		}
		if (
			previousIdentity !== null &&
			serverIdentity !== "" &&
			!samePublicKey(previousIdentity.publicKey, serverIdentity)
		) {
			// This device missed a signing rotation. Re-publishing its older
			// identity with a higher version would be an identity rollback;
			// the user must recover the current key instead.
			throw new StaleKeyStateError();
		}
	}
	// Start over means a full local reset: keeping an old local key would
	// make ensureAccountKeys return it unchanged. Lock wrappers are reset too,
	// because they wrap the discarded key. The old server backup is deleted
	// only after the replacement has been generated and published, so a
	// failure halfway through leaves a usable recovery source behind.
	await clearLocalKeys(scope, { strict: true });
	if (previousIdentity !== null) {
		await storeIdentityKeyPair(previousIdentity, scope);
	}
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	await metaRepo.setNoNotifyFor(scope, KEY_HISTORY_META, []);
	await metaRepo.setNoNotifyFor(scope, IDENTITY_HISTORY_META, []);
	await metaRepo.setNoNotifyFor(scope, IDENTITY_CHAIN_META, []);
	keyHistoryByAccount.set(scope, []);
	identityHistoryByAccount.set(scope, []);
	identityChainByAccount.set(scope, []);
	forcedVersionByAccount.set(scope, nextVersion);
	discardingRecovery.add(scope);
	if (accountScope() !== scope) {
		forcedVersionByAccount.delete(scope);
		discardingRecovery.delete(scope);
		throw new Error(ACCOUNT_CHANGED);
	}
	confirmNewKey();
	try {
		const fresh = await ensureAccountKeys(token);
		if (
			(await getMyKeyVersion(scope)) !== nextVersion ||
			(await metaRepo.getFor(scope, PUBLIC_KEY_UPLOADED_META)) !== true
		) {
			throw new KeyPublishError();
		}
		// The replacement is live; a failed delete only leaves a stale blob
		// behind (settings shows it as stale), so it must not push the user
		// into repeating the destructive "start fresh" flow.
		try {
			await clearServerKeyBackup(token, Math.max(1, nextVersion - 1));
		} catch (err) {
			console.warn("old key backup could not be removed after discard", err);
		}
		return fresh;
	} finally {
		forcedVersionByAccount.delete(scope);
		discardingRecovery.delete(scope);
	}
}
