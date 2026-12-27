import { getKeyBackup, setKeyBackup, uploadPublicKey } from "../api/index.ts";
import { metaRepo } from "../storage.ts";
import {
	decodeServerBackup,
	encodeServerBackup,
	encryptBackupData,
} from "./backup.ts";
import {
	generateIdentityKeyPair,
	type IdentityKeyPair,
	samePublicKey,
	signAccountKeyBinding,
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
	verifyBackupPassword,
} from "./keyBackup.ts";
import {
	ACCOUNT_CHANGED,
	accountScope,
	getMyKeyVersion,
	hasLocalLock,
	IDENTITY_CHAIN_META,
	IDENTITY_HISTORY_META,
	identityChainByAccount,
	identityHistoryByAccount,
	KEY_HISTORY_META,
	KEY_VERSION_META,
	KeyBackupSaveError,
	KeyPublishError,
	keyHistoryByAccount,
	LocalLockEnabledError,
	LocalLockRequiredError,
	MAX_IDENTITY_CHAIN_LENGTH,
	MAX_IDENTITY_HISTORY_LENGTH,
	MAX_KEY_HISTORY_LENGTH,
	notifyKeyMaterialChanged,
	PasskeyBackupEnabledError,
	PUBLIC_KEY_UPLOADED_META,
	StaleKeyStateError,
	withKeyLock,
} from "./keyLocks.ts";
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
		const keySig = await signAccountKeyBinding(
			next,
			keyPair.publicKey,
			version,
		);
		await uploadPublicKey(
			token,
			keyPair.publicKey,
			next.publicKey,
			version,
			keySig,
		);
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
