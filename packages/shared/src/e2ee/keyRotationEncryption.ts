import { getKeyBackup, setKeyBackup, uploadPublicKey } from "../api/index.ts";
import { metaRepo } from "../storage.ts";
import {
	decodeServerBackup,
	encodeServerBackup,
	encryptBackupData,
} from "./backup.ts";
import {
	generateKeyPair,
	type KeyPair,
	samePublicKey,
	signAccountKeyBinding,
} from "./crypto.ts";
import {
	getIdentityChain,
	getIdentityHistory,
	getIdentityKeyPair,
	getKeyHistory,
	getMyKeyPair,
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
	KEY_HISTORY_META,
	KEY_VERSION_META,
	KeyBackupSaveError,
	KeyPublishError,
	keyCacheByAccount,
	keyHistoryByAccount,
	LocalLockEnabledError,
	LocalLockRequiredError,
	MAX_KEY_HISTORY_LENGTH,
	notifyKeyMaterialChanged,
	PasskeyBackupEnabledError,
	PRIVATE_KEY_META,
	PUBLIC_KEY_META,
	PUBLIC_KEY_UPLOADED_META,
	StaleKeyStateError,
	withKeyLock,
} from "./keyLocks.ts";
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
	// Watermark the retired version: messages created after this instant must
	// not be accepted when encrypted with an old (possibly compromised) key.
	await metaRepo.setNoNotifyFor(
		scope,
		`e2ee.keyRetiredAt.${localVersion}`,
		Date.now(),
	);
	keyHistoryByAccount.set(scope, history);
	await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_META, next.publicKey);
	await metaRepo.setNoNotifyFor(scope, PRIVATE_KEY_META, next.privateKey);
	await metaRepo.setNoNotifyFor(scope, KEY_VERSION_META, version);
	await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, false);
	keyCacheByAccount.set(scope, next);
	notifyKeyMaterialChanged(scope);

	try {
		const keySig = await signAccountKeyBinding(
			identity,
			next.publicKey,
			version,
		);
		await uploadPublicKey(
			token,
			next.publicKey,
			identity.publicKey,
			version,
			keySig,
		);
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
