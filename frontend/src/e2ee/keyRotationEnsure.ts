import { metaRepo } from "../db/metaRepo.ts";
import { generateKeyPair, type KeyPair } from "./crypto.ts";
import { getIdentityKeyPair, getMyKeyPair } from "./identity.ts";
import {
	LOCAL_STALE_STATE,
	readServerKeyState,
	serverBackupState,
	uploadPublicKeyIfNeeded,
} from "./keyBackup.ts";
import {
	ACCOUNT_CHANGED,
	accountScope,
	assertLockEpoch,
	clearPendingKeyConfirmations,
	confirmedIdentityReplacement,
	confirmedNewKey,
	discardingRecovery,
	emitIdentityReplacementNeeded,
	emitNewKeyConfirmation,
	emitRecoveryNeeded,
	forcedVersionByAccount,
	hasLocalLock,
	IdentityReplacementRequiredError,
	inFlightByAccount,
	inFlightIdByAccount,
	isLocalLockUnlocked,
	KEY_VERSION_META,
	KeyBackupCheckFailedError,
	keyCacheByAccount,
	LocalLockRequiredError,
	lockEpoch,
	NewKeyConfirmationRequiredError,
	notifyKeyMaterialChanged,
	PRIVATE_KEY_META,
	PUBLIC_KEY_META,
	PUBLIC_KEY_UPLOADED_META,
	RecoveryRequiredError,
	withKeyLock,
} from "./keyLocks.ts";
// ensureAccountKeys generates a key pair on first use, uploads the
// public half to the server and persists both halves locally.
// Single-flight: the whole "no local key yet" decision (recovery check and
// generation) for an account is guarded, so concurrent calls share one
// in-flight operation. The server backup is queried and the recovery event
// is emitted at most once per racing burst.
export function ensureAccountKeys(token: string | undefined): Promise<KeyPair> {
	const scope = accountScope();
	const inFlight = inFlightByAccount.get(scope);
	if (inFlight !== undefined) {
		return inFlight;
	}

	const flightId = {};
	const run = (async () => {
		try {
			const existing = await getMyKeyPair(scope);
			if (existing !== null) {
				// The key exists locally. Make sure the server has the
				// public half (retries after a failed upload or a server
				// DB reset).
				if (token !== undefined) {
					await uploadPublicKeyIfNeeded(scope, token);
				}
				clearPendingKeyConfirmations(scope);
				return existing;
			}

			if (token === undefined) {
				throw new Error("cannot generate E2E keys without an active session");
			}
			if (await hasLocalLock(scope)) {
				throw new LocalLockRequiredError();
			}

			// No local key pair. Before generating a brand-new pair, check
			// whether the server holds a backup for this account. If it
			// does, ask the user to recover instead of silently creating
			// divergent keys. The check is skipped only while the user is
			// explicitly discarding that very backup.
			const discarding = discardingRecovery.has(scope);
			if (!discarding) {
				const backupState = await serverBackupState(token, scope);
				if (backupState === "unknown") {
					throw new KeyBackupCheckFailedError();
				}
				if (backupState === "backup" || backupState === LOCAL_STALE_STATE) {
					// On a fresh device localVersion is 1 while the server backup
					// is already at N>1; that is normal recovery, not a reason to
					// create (and later overwrite) a new key.
					emitRecoveryNeeded(token);
					throw new RecoveryRequiredError();
				}
			}
			// The server may still publish an older key without a backup
			// (a failed upload or a deleted backup). A version-1 replacement
			// would be rejected as a rollback, so start above it.
			let serverIdentity = "";
			if (!discarding) {
				try {
					const server = await readServerKeyState(token, scope);
					serverIdentity = server.identityPublicKey;
					if (server.publicKey !== "" && !forcedVersionByAccount.has(scope)) {
						forcedVersionByAccount.set(scope, server.version + 1);
					}
				} catch {
					// Offline: generation below still tries version 1 and the
					// upload will surface a stale-key recovery if needed.
				}
			}

			// Phase B: this device gets its own key. The user still has to
			// confirm, because old messages addressed to the account key (or
			// to another device) will stay unreadable here.
			if (!confirmedNewKey.has(scope)) {
				emitNewKeyConfirmation(token, scope);
				throw new NewKeyConfirmationRequiredError();
			}

			// Replacing a published identity is a second, separate decision:
			// contacts pinned it and would reject every future message while
			// this device looks perfectly healthy to its owner.
			if (
				!discarding &&
				serverIdentity !== "" &&
				(await getIdentityKeyPair(scope)) === null &&
				!confirmedIdentityReplacement.has(scope)
			) {
				emitIdentityReplacementNeeded(token, scope);
				throw new IdentityReplacementRequiredError();
			}
			confirmedIdentityReplacement.delete(scope);
			confirmedNewKey.delete(scope);
			if (accountScope() !== scope) {
				throw new Error(ACCOUNT_CHANGED);
			}

			const kp = await withKeyLock(scope, async () => {
				const epoch = lockEpoch(scope);
				// Another tab may have generated the key while this flight
				// was waiting for the lock. Re-read without the stale cache.
				keyCacheByAccount.delete(scope);
				const raced = await getMyKeyPair(scope);
				if (raced !== null) return raced;
				if (accountScope() !== scope) {
					throw new Error(ACCOUNT_CHANGED);
				}
				const generated = await generateKeyPair();
				if (accountScope() !== scope) {
					throw new Error(ACCOUNT_CHANGED);
				}
				// A lock that closed during generation must win over the new
				// plaintext key.
				assertLockEpoch(scope, epoch);
				if ((await hasLocalLock(scope)) && !isLocalLockUnlocked(scope)) {
					throw new LocalLockRequiredError();
				}
				const version = forcedVersionByAccount.get(scope) ?? 1;
				forcedVersionByAccount.delete(scope);
				// Save locally first so decryption works even if the server
				// is unreachable; the upload is retried on later calls.
				await metaRepo.setNoNotifyFor(
					scope,
					PUBLIC_KEY_META,
					generated.publicKey,
				);
				await metaRepo.setNoNotifyFor(
					scope,
					PRIVATE_KEY_META,
					generated.privateKey,
				);
				await metaRepo.setNoNotifyFor(scope, KEY_VERSION_META, version);
				await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, false);
				keyCacheByAccount.set(scope, generated);
				notifyKeyMaterialChanged(scope);
				await uploadPublicKeyIfNeeded(scope, token);
				return generated;
			});
			clearPendingKeyConfirmations(scope);
			return kp;
		} finally {
			if (inFlightIdByAccount.get(scope) === flightId) {
				inFlightByAccount.delete(scope);
				inFlightIdByAccount.delete(scope);
			}
		}
	})();

	inFlightByAccount.set(scope, run);
	inFlightIdByAccount.set(scope, flightId);
	return run;
}
