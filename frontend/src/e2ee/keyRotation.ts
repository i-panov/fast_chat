import { getKeyBackup, setKeyBackup, uploadPublicKey } from "../api.ts";
import { metaRepo } from "../db/metaRepo.ts";
import {
	decodeServerBackup,
	encodeServerBackup,
	encryptBackupData,
} from "./backup.ts";
import {
	generateIdentityKeyPair,
	generateKeyPair,
	type IdentityKeyPair,
	type KeyPair,
	samePublicKey,
	signSenderBinding,
} from "./crypto.ts";
import {
	getIdentityChain,
	getIdentityHistory,
	getIdentityKeyPair,
	getKeyHistory,
	getMyKeyPair,
	storeIdentityKeyPair,
} from "./identity.ts";
import {
	assertServerKeyMatchesLocal,
	clearServerKeyBackup,
	LOCAL_STALE_STATE,
	readServerKeyState,
	serverBackupState,
	uploadPublicKeyIfNeeded,
	verifyBackupPassword,
} from "./keyBackup.ts";
import {
	ACCOUNT_CHANGED,
	accountScope,
	assertLockEpoch,
	clearLocalKeys,
	clearPendingKeyConfirmations,
	confirmedIdentityReplacement,
	confirmedNewKey,
	confirmNewKey,
	discardingRecovery,
	emitIdentityReplacementNeeded,
	emitNewKeyConfirmation,
	emitRecoveryNeeded,
	forcedVersionByAccount,
	getMyKeyVersion,
	hasLocalLock,
	IDENTITY_CHAIN_META,
	IDENTITY_HISTORY_META,
	IdentityReplacementRequiredError,
	identityChainByAccount,
	identityHistoryByAccount,
	inFlightByAccount,
	inFlightIdByAccount,
	isLocalLockUnlocked,
	KEY_HISTORY_META,
	KEY_VERSION_META,
	KeyBackupCheckFailedError,
	KeyBackupSaveError,
	KeyPublishError,
	keyCacheByAccount,
	keyHistoryByAccount,
	LocalLockEnabledError,
	LocalLockRequiredError,
	lockEpoch,
	MAX_IDENTITY_CHAIN_LENGTH,
	MAX_IDENTITY_HISTORY_LENGTH,
	MAX_KEY_HISTORY_LENGTH,
	NewKeyConfirmationRequiredError,
	notifyKeyMaterialChanged,
	PasskeyBackupEnabledError,
	PRIVATE_KEY_META,
	PUBLIC_KEY_META,
	PUBLIC_KEY_UPLOADED_META,
	RecoveryRequiredError,
	StaleKeyStateError,
	withKeyLock,
} from "./keyLocks.ts";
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

// rotateEncryptionKey appends the current key to history and starts a new
// version. Other devices need the password/passkey backup to fetch it.
export function rotateEncryptionKey(
	token: string,
	password: string,
): Promise<KeyPair> {
	const scope = accountScope();
	return withKeyLock(scope, () =>
		rotateEncryptionKeyLocked(scope, token, password),
	);
}

async function rotateEncryptionKeyLocked(
	scope: string,
	token: string,
	password: string,
): Promise<KeyPair> {
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	if (await hasLocalLock(scope)) {
		throw new LocalLockEnabledError();
	}
	const current = await getMyKeyPair(scope);
	const identity = await getIdentityKeyPair(scope);
	if (current === null || identity === null) {
		throw new LocalLockRequiredError();
	}
	await verifyBackupPassword(token, password);
	const existing = decodeServerBackup((await getKeyBackup(token)).backup);
	if (existing?.passkey !== undefined) {
		throw new PasskeyBackupEnabledError();
	}

	const localVersion = await getMyKeyVersion(scope);
	const server = await assertServerKeyMatchesLocal(
		token,
		current,
		localVersion,
		scope,
	);
	if (
		server.identityPublicKey !== "" &&
		!samePublicKey(server.identityPublicKey, identity.publicKey)
	) {
		const known = await getIdentityHistory(scope);
		if (!known.some((key) => samePublicKey(key, server.identityPublicKey))) {
			throw new StaleKeyStateError();
		}
	}
	const version = localVersion + 1;
	const next = await generateKeyPair();
	const history = [
		...(await getKeyHistory(scope)),
		{ version: localVersion, keyPair: current },
	];
	if (history.length > MAX_KEY_HISTORY_LENGTH) {
		history.splice(0, history.length - MAX_KEY_HISTORY_LENGTH);
	}

	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	// Persist the new key before publishing it: if the upload fails, the key
	// is not lost and the same version/key can be retried later.
	await metaRepo.setNoNotifyFor(scope, KEY_HISTORY_META, history);
	keyHistoryByAccount.set(scope, history);
	await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_META, next.publicKey);
	await metaRepo.setNoNotifyFor(scope, PRIVATE_KEY_META, next.privateKey);
	await metaRepo.setNoNotifyFor(scope, KEY_VERSION_META, version);
	await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, false);
	keyCacheByAccount.set(scope, next);
	notifyKeyMaterialChanged(scope);

	try {
		await uploadPublicKey(token, next.publicKey, identity.publicKey, version);
		await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, true);
	} catch (err) {
		throw new KeyPublishError(err);
	}

	// The server only accepts a backup whose version equals the published
	// key version, so a device that missed this rotation cannot overwrite it.
	const blob = await encryptBackupData(password, {
		keyPair: next,
		identityKeyPair: identity,
		keyVersion: version,
		keyHistory: history,
		identityHistory: await getIdentityHistory(scope),
		identityChain: await getIdentityChain(scope),
	});
	try {
		await setKeyBackup(
			token,
			encodeServerBackup({
				v: 4,
				masterKeyVersion: version,
				password: blob,
			}),
			version,
		);
	} catch (err) {
		throw new KeyBackupSaveError(err);
	}
	return next;
}

// rotateSigningKey creates a new identity signed by the previous one. The
// chain lets contacts that pinned the old key verify the transition.
export function rotateSigningKey(
	token: string,
	password: string,
): Promise<IdentityKeyPair> {
	const scope = accountScope();
	return withKeyLock(scope, () =>
		rotateSigningKeyLocked(scope, token, password),
	);
}

async function rotateSigningKeyLocked(
	scope: string,
	token: string,
	password: string,
): Promise<IdentityKeyPair> {
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	if (await hasLocalLock(scope)) {
		throw new LocalLockEnabledError();
	}
	const keyPair = await getMyKeyPair(scope);
	const identity = await getIdentityKeyPair(scope);
	if (keyPair === null || identity === null) {
		throw new LocalLockRequiredError();
	}
	await verifyBackupPassword(token, password);
	const existing = decodeServerBackup((await getKeyBackup(token)).backup);
	if (existing?.passkey !== undefined) {
		throw new PasskeyBackupEnabledError();
	}
	const localVersion = await getMyKeyVersion(scope);
	const server = await assertServerKeyMatchesLocal(
		token,
		keyPair,
		localVersion,
		scope,
	);
	// Two devices rotating the same identity would create sibling chains;
	// peers pinned to one would reject the other. Treat a server identity
	// that is neither ours nor in our history as a missed rotation.
	if (
		server.identityPublicKey !== "" &&
		!samePublicKey(server.identityPublicKey, identity.publicKey)
	) {
		const identityHistory = await getIdentityHistory(scope);
		if (
			!identityHistory.some((key) =>
				samePublicKey(key, server.identityPublicKey),
			)
		) {
			throw new StaleKeyStateError();
		}
	}
	// Identity rotation also advances the master version, so it is serialized
	// against other devices (and the version can guard the backup write).
	const version = localVersion + 1;
	const next = await generateIdentityKeyPair();
	const chain = [
		...(await getIdentityChain(scope)),
		{
			from: identity.publicKey,
			to: next.publicKey,
			signature: await signSenderBinding(
				identity,
				`identity-rotation:${identity.publicKey}`,
				next.publicKey,
			),
		},
	];
	// Peers need the links from their pinned identity to the current one.
	// Keep the newest links only: an unbounded chain would eventually make
	// every message exceed the server payload limit.
	if (chain.length > MAX_IDENTITY_CHAIN_LENGTH) {
		chain.splice(0, chain.length - MAX_IDENTITY_CHAIN_LENGTH);
	}
	const history = [...(await getIdentityHistory(scope)), identity.publicKey];
	if (history.length > MAX_IDENTITY_HISTORY_LENGTH) {
		history.splice(0, history.length - MAX_IDENTITY_HISTORY_LENGTH);
	}
	const keyHistory = [...(await getKeyHistory(scope))];
	if (!keyHistory.some((entry) => entry.version === localVersion)) {
		keyHistory.push({ version: localVersion, keyPair });
	}
	if (keyHistory.length > MAX_KEY_HISTORY_LENGTH) {
		keyHistory.splice(0, keyHistory.length - MAX_KEY_HISTORY_LENGTH);
	}

	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	await metaRepo.setNoNotifyFor(scope, IDENTITY_CHAIN_META, chain);
	await metaRepo.setNoNotifyFor(scope, IDENTITY_HISTORY_META, history);
	await metaRepo.setNoNotifyFor(scope, KEY_HISTORY_META, keyHistory);
	await metaRepo.setNoNotifyFor(scope, KEY_VERSION_META, version);
	identityChainByAccount.set(scope, chain);
	identityHistoryByAccount.set(scope, history);
	keyHistoryByAccount.set(scope, keyHistory);
	await storeIdentityKeyPair(next, scope);
	notifyKeyMaterialChanged(scope);

	try {
		await uploadPublicKey(token, keyPair.publicKey, next.publicKey, version);
		await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, true);
	} catch (err) {
		throw new KeyPublishError(err);
	}

	const blob = await encryptBackupData(password, {
		keyPair,
		identityKeyPair: next,
		keyVersion: version,
		keyHistory,
		identityHistory: history,
		identityChain: chain,
	});
	try {
		await setKeyBackup(
			token,
			encodeServerBackup({
				v: 4,
				masterKeyVersion: version,
				password: blob,
			}),
			version,
		);
	} catch (err) {
		throw new KeyBackupSaveError(err);
	}
	return next;
}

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
