import {
	deleteKeyBackup,
	getKeyBackup,
	getPublicKey,
	setKeyBackup,
	uploadPublicKey,
} from "../api/index.ts";
import { getSession } from "../runtime.ts";
import { metaRepo } from "../storage.ts";
import {
	type BackupData,
	decodeServerBackup,
	decryptBackupData,
	E2EBackupError,
	encodeServerBackup,
	encryptBackupData,
	type PasskeyBackupWrapper,
} from "./backup.ts";
import {
	type KeyPair,
	samePublicKey,
	signAccountKeyBinding,
} from "./crypto.ts";
import {
	ensureIdentityKeys,
	getIdentityChain,
	getIdentityHistory,
	getIdentityKeyPair,
	getKeyHistory,
	getMyKeyPair,
	storeIdentityKeyPair,
} from "./identity.ts";
import {
	ACCOUNT_CHANGED,
	accountScope,
	emitRecoveryNeeded,
	getMyKeyVersion,
	hasLocalLock,
	IDENTITY_CHAIN_META,
	IDENTITY_HISTORY_META,
	identityChainByAccount,
	identityHistoryByAccount,
	isLocalLockUnlocked,
	KEY_HISTORY_META,
	KEY_VERSION_META,
	KeyPublishError,
	keyCacheByAccount,
	keyHistoryByAccount,
	LOCAL_LOCK_META,
	LocalLockEnabledError,
	LocalLockRequiredError,
	MAX_IDENTITY_CHAIN_LENGTH,
	MAX_IDENTITY_HISTORY_LENGTH,
	MAX_KEY_HISTORY_LENGTH,
	notifyKeyMaterialChanged,
	notifyLocalLockRemoved,
	PASSKEY_LOCK_META,
	PRIVATE_KEY_META,
	PUBLIC_KEY_META,
	PUBLIC_KEY_UPLOADED_META,
	StaleKeyStateError,
	withKeyLock,
} from "./keyLocks.ts";
// --- Server key backup (recovery) ---------------------------------------

export type BackupState =
	"none" | "backup" | "legacy" | "stale" | "local-stale" | "unknown";

// Used in several state comparisons; a shared literal keeps sonarjs from
// flagging the repeated string.
const LOCAL_STALE_STATE: BackupState = "local-stale";

// serverBackupState asks whether this account has a backup blob on the
// server. Distinguishes 404 (no backup) from other failures (unknown,
// e.g. offline) so we never clobber an existing backup when we cannot
// tell.
export async function getServerBackupState(
	token: string,
	scope: string = accountScope(),
): Promise<BackupState> {
	try {
		const { backup } = await getKeyBackup(token);
		if (backup === "") return "none";
		const container = decodeServerBackup(backup);
		// A legacy/incompatible blob cannot be opened by this client. Keep it
		// distinct from "no backup" so the UI can say the old one is unusable
		// instead of silently overwriting it.
		if (container === null) return "legacy";
		if (container.password === undefined && container.passkey === undefined) {
			return "legacy";
		}
		// A backup from before/after a rotation on another device is not a
		// usable recovery source for the current key.
		if (container.masterKeyVersion !== undefined) {
			const localVersion = await getMyKeyVersion(scope);
			if (container.masterKeyVersion < localVersion) return "stale";
			if (container.masterKeyVersion > localVersion) return LOCAL_STALE_STATE;
		}
		return "backup";
	} catch (err) {
		if (err instanceof Error && err.message.includes("http 404")) {
			return "none";
		}
		return "unknown";
	}
}

// serverBackupState is the internal name kept for older callers.
const serverBackupState = getServerBackupState;

// uploadPublicKeyIfNeeded uploads the account's public key to the server
// unless it has already been uploaded successfully. This heals cases where
// the server lost the key (DB reset) or the first upload failed.
async function uploadPublicKeyIfNeeded(
	scope: string,
	token: string,
): Promise<void> {
	const uploaded = await metaRepo.getFor(scope, PUBLIC_KEY_UPLOADED_META);
	if (uploaded === true) return;

	try {
		const current = await getMyKeyPair(scope);
		if (current === null) return;
		const identity = await ensureIdentityKeys(scope);
		if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
		const version = await getMyKeyVersion(scope);
		const keySig = await signAccountKeyBinding(
			identity,
			current.publicKey,
			version,
		);
		await uploadPublicKey(
			token,
			current.publicKey,
			identity.publicKey,
			version,
			keySig,
		);
		await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, true);
	} catch (err) {
		if (err instanceof Error && err.message === ACCOUNT_CHANGED) throw err;
		const message = err instanceof Error ? err.message.toLowerCase() : "";
		if (message.includes("409") || message.includes("stale")) {
			// Another device published a newer key. Keeping the local one
			// would encrypt to a key the server no longer advertises.
			emitRecoveryNeeded(token);
			throw new StaleKeyStateError();
		}
		console.warn("E2E public key upload failed, will retry:", err);
	}
}

// uploadKeyBackup encrypts the current local master key under the password
// and stores it for cross-device recovery.
export function uploadKeyBackup(
	token: string,
	password: string,
): Promise<void> {
	const scope = accountScope();
	return withKeyLock(scope, () =>
		uploadKeyBackupLocked(scope, token, password),
	);
}

async function uploadKeyBackupLocked(
	scope: string,
	token: string,
	password: string,
): Promise<void> {
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	const currentKey = await getMyKeyPair(scope);
	if (currentKey === null) throw new LocalLockRequiredError();
	const identityKeyPair = await ensureIdentityKeys(scope);
	const version = await getMyKeyVersion(scope);
	// If a previous rotation persisted the key locally but failed to publish
	// it, retry that publication before writing a backup with the newer
	// version (the server rejects backups for an unpublished version).
	const server = await readServerKeyState(token, scope);
	if (server.version > version) throw new StaleKeyStateError();
	if (
		server.publicKey === "" ||
		server.version < version ||
		server.identityPublicKey === ""
	) {
		try {
			const keySig = await signAccountKeyBinding(
				identityKeyPair,
				currentKey.publicKey,
				version,
			);
			await uploadPublicKey(
				token,
				currentKey.publicKey,
				identityKeyPair.publicKey,
				version,
				keySig,
			);
			await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, true);
		} catch (err) {
			throw new KeyPublishError(err);
		}
	}
	// A matching local version is not enough: the server may publish a
	// different key at that version. Writing the orphan key here would
	// destroy the recovery source of the real one.
	await assertServerKeyMatchesLocal(token, currentKey, version, scope);
	const blob = await encryptBackupData(password, {
		keyPair: currentKey,
		identityKeyPair,
		keyVersion: version,
		keyHistory: await getKeyHistory(scope),
		identityHistory: await getIdentityHistory(scope),
		identityChain: await getIdentityChain(scope),
	});
	// Password changes must not drop the passkey wrapper: the master key is
	// unchanged, so the existing passkey blob stays valid. Prefer the wrapper
	// remembered locally: a malicious server omitting `passkey` from its
	// response must not make the client silently drop the second factor.
	let passkey: PasskeyBackupWrapper | undefined;
	const localPasskeyRaw = await metaRepo.getFor(scope, PASSKEY_LOCK_META);
	if (typeof localPasskeyRaw === "string" && localPasskeyRaw !== "") {
		try {
			const local = JSON.parse(
				localPasskeyRaw,
			) as Partial<PasskeyBackupWrapper>;
			if (
				typeof local.credentialId === "string" &&
				typeof local.salt === "string" &&
				typeof local.blob === "string"
			) {
				passkey = {
					credentialId: local.credentialId,
					salt: local.salt,
					blob: local.blob,
				};
			}
		} catch {
			// Fall back to the cached server wrapper below.
		}
	}
	if (passkey === undefined) {
		const cached = await metaRepo.getFor(scope, "e2ee.serverPasskeyWrapper");
		if (cached !== null && typeof cached === "object") {
			const wrapper = cached as Partial<PasskeyBackupWrapper>;
			if (
				typeof wrapper.credentialId === "string" &&
				typeof wrapper.salt === "string" &&
				typeof wrapper.blob === "string"
			) {
				passkey = {
					credentialId: wrapper.credentialId,
					salt: wrapper.salt,
					blob: wrapper.blob,
				};
			}
		}
	}
	if (passkey === undefined) {
		try {
			const current = await getKeyBackup(token);
			passkey = decodeServerBackup(current.backup)?.passkey;
			if (passkey !== undefined) {
				await metaRepo.setNoNotifyFor(
					scope,
					"e2ee.serverPasskeyWrapper",
					passkey,
				);
			}
		} catch (err) {
			const message = err instanceof Error ? err.message.toLowerCase() : "";
			if (!message.includes("404") && !message.includes("not found")) {
				// A transient read failure must not silently discard the passkey
				// wrapper: leaving the old blob is safer than overwriting it.
				throw err;
			}
		}
	}
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	await setKeyBackup(
		token,
		encodeServerBackup({
			v: 4,
			masterKeyVersion: version,
			password: blob,
			passkey,
		}),
		version,
	);
}

interface ServerKeyState {
	publicKey: string;
	identityPublicKey: string;
	version: number;
}

async function readServerKeyState(
	token: string,
	userId: string,
): Promise<ServerKeyState> {
	try {
		const { publicKey, identityPublicKey, masterKeyVersion } =
			await getPublicKey(token, userId);
		return {
			publicKey: typeof publicKey === "string" ? publicKey : "",
			identityPublicKey:
				typeof identityPublicKey === "string" ? identityPublicKey : "",
			// biome-ignore lint/complexity/useMathMinMax: NaN-safe v1 fallback for an absent field.
			version: masterKeyVersion >= 1 ? masterKeyVersion : 1,
		};
	} catch (err) {
		const message = err instanceof Error ? err.message.toLowerCase() : "";
		// No published key yet: the caller can upload one or restore.
		if (message.includes("404") || message.includes("not found")) {
			return { publicKey: "", identityPublicKey: "", version: 1 };
		}
		throw err;
	}
}

const lastStaleReportByScope = new Map<string, number>();

// reportStaleEnvelopeVersion is called when no local key opens an envelope
// whose version is above ours. If the server has moved on, another device
// rotated the key: tell the UI so the user can recover instead of silently
// seeing "undecryptable" forever. Throttled because decryption runs per row.
export async function reportStaleEnvelopeVersion(
	version: number,
): Promise<void> {
	const scope = accountScope();
	if (version <= (await getMyKeyVersion(scope))) return;
	// With a local lock the recovery prompt could not restore anything
	// (plaintext restore is refused) and has no safe escape; leave the
	// message undecryptable instead of trapping the user in that dialog.
	if ((await hasLocalLock(scope)) && !isLocalLockUnlocked(scope)) return;
	const now = Date.now();
	if (now - (lastStaleReportByScope.get(scope) ?? 0) < 60_000) return;
	lastStaleReportByScope.set(scope, now);
	// A fresh tab may not have written its per-tab token yet; the host port
	// checks both the session and the persistent mirror.
	const token = await getSession().getActiveToken();
	if (token === null) return;
	try {
		const server = await readServerKeyState(token, scope);
		if (server.version > (await getMyKeyVersion(scope))) {
			emitRecoveryNeeded(token);
		}
	} catch {
		// Offline or the peer stopped serving the key: keep the placeholder.
	}
}

// assertServerKeyMatchesLocal rejects a rotation from a device that missed
// another device's rotation. The server may still be one version behind a
// pending upload, but it must know the local key or one from its history.
async function assertServerKeyMatchesLocal(
	token: string,
	local: KeyPair,
	localVersion: number,
	scope: string = accountScope(),
): Promise<ServerKeyState> {
	const server = await readServerKeyState(token, scope);
	if (server.publicKey === "") return server;
	if (server.version > localVersion) throw new StaleKeyStateError();
	if (samePublicKey(server.publicKey, local.publicKey)) return server;
	// A history match only explains a *lagging* server. At the same version
	// a different key is a conflict, not a pending upload.
	if (server.version < localVersion) {
		const history = await getKeyHistory(scope);
		if (
			history.some((entry) =>
				samePublicKey(entry.keyPair.publicKey, server.publicKey),
			)
		) {
			return server;
		}
	}
	throw new StaleKeyStateError();
}

// assertLocalKeyMatchesServer is used before writing any secondary wrapper:
// a device that lost a rotation race must not wrap its orphan key.
export async function assertLocalKeyMatchesServer(
	token: string,
	scope: string = accountScope(),
): Promise<void> {
	const key = await getMyKeyPair(scope);
	if (key === null) throw new LocalLockRequiredError();
	const version = await getMyKeyVersion(scope);
	await assertServerKeyMatchesLocal(token, key, version, scope);
}

async function persistServerBackupData(
	data: BackupData,
	scope: string = accountScope(),
): Promise<void> {
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	if (data.keyVersion < (await getMyKeyVersion(scope))) {
		throw new StaleKeyStateError();
	}
	// Restoring under a closed lock would leave plaintext keys next to the
	// old wrapper. An unlocked session may restore, but the old wrapper no
	// longer matches the restored key and must be dropped. Emit an event so
	// every UI layer (web and mobile) can warn about the removed protection.
	const hadLocalLock = await hasLocalLock(scope);
	if (hadLocalLock) {
		if (!isLocalLockUnlocked(scope)) throw new LocalLockEnabledError();
		await Promise.all([
			metaRepo.setNoNotifyFor(scope, LOCAL_LOCK_META, null),
			metaRepo.setNoNotifyFor(scope, PASSKEY_LOCK_META, null),
		]);
	}
	const keyHistory = (data.keyHistory ?? []).slice(-MAX_KEY_HISTORY_LENGTH);
	const identityHistory = (data.identityHistory ?? []).slice(
		-MAX_IDENTITY_HISTORY_LENGTH,
	);
	const identityChain = (data.identityChain ?? []).slice(
		-MAX_IDENTITY_CHAIN_LENGTH,
	);
	await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_META, data.keyPair.publicKey);
	await metaRepo.setNoNotifyFor(
		scope,
		PRIVATE_KEY_META,
		data.keyPair.privateKey,
	);
	keyCacheByAccount.set(scope, data.keyPair);
	await storeIdentityKeyPair(data.identityKeyPair, scope);
	await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, true);
	await metaRepo.setNoNotifyFor(scope, KEY_VERSION_META, data.keyVersion);
	await metaRepo.setNoNotifyFor(scope, KEY_HISTORY_META, keyHistory);
	await metaRepo.setNoNotifyFor(scope, IDENTITY_HISTORY_META, identityHistory);
	await metaRepo.setNoNotifyFor(scope, IDENTITY_CHAIN_META, identityChain);
	keyHistoryByAccount.set(scope, keyHistory);
	identityHistoryByAccount.set(scope, identityHistory);
	identityChainByAccount.set(scope, identityChain);
	if (hadLocalLock) notifyLocalLockRemoved(scope);
	notifyKeyMaterialChanged(scope);
}

// A restored key must be the one the server currently advertises. Otherwise
// the backup is stale/orphaned and installing it would make incoming vN
// envelopes unreadable forever.
async function assertRestoredKeyMatchesServer(
	token: string,
	data: BackupData,
	scope: string,
): Promise<boolean> {
	const server = await readServerKeyState(token, scope);
	if (server.publicKey === "") return false;
	if (
		server.version !== data.keyVersion ||
		!samePublicKey(server.publicKey, data.keyPair.publicKey)
	) {
		throw new StaleKeyStateError();
	}
	if (
		server.identityPublicKey !== "" &&
		!samePublicKey(server.identityPublicKey, data.identityKeyPair.publicKey)
	) {
		const known = data.identityHistory ?? [];
		if (!known.some((key) => samePublicKey(key, server.identityPublicKey))) {
			throw new StaleKeyStateError();
		}
	}
	return true;
}

// restoreServerBackupData is the server-backup path: unlike the local PIN
// unlock it must persist the keys, because the caller reloads the page.
export async function restoreServerBackupData(
	data: BackupData,
	token?: string,
): Promise<void> {
	const scope = accountScope();
	const published =
		token === undefined
			? true
			: await assertRestoredKeyMatchesServer(token, data, scope);
	await persistServerBackupData(data, scope);
	if (!published) {
		// The server lost the public key: keep the restored private key but
		// let ensureAccountKeys upload it again.
		await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, false);
	}
}

export async function verifyBackupPassword(
	token: string,
	password: string,
): Promise<void> {
	const { backup } = await getKeyBackup(token);
	const container = decodeServerBackup(backup);
	const blob = container?.password ?? (container === null ? backup : "");
	if (blob === "")
		throw new E2EBackupError("password backup is not configured");
	await decryptBackupData(password, blob);
}

// restoreKeyPairFromBackup fetches the server backup and recovers the key
// pair under the provided password. Throws E2EBackupError on a wrong
// password and saves the recovered pair locally on success.
export function restoreKeyPairFromBackup(
	token: string,
	password: string,
): Promise<KeyPair> {
	const scope = accountScope();
	return withKeyLock(scope, () =>
		restoreKeyPairFromBackupLocked(scope, token, password),
	);
}

async function restoreKeyPairFromBackupLocked(
	scope: string,
	token: string,
	password: string,
): Promise<KeyPair> {
	const { backup } = await getKeyBackup(token);
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	const container = decodeServerBackup(backup);
	const passwordBlob =
		container?.password ?? (container === null ? backup : "");
	if (passwordBlob === "") {
		throw new E2EBackupError("password backup is not configured");
	}
	const data = await decryptBackupData(password, passwordBlob);
	// The KDF is deliberately slow: a switch during it must not write this
	// account's private key into another account's database.
	if (accountScope() !== scope) throw new Error(ACCOUNT_CHANGED);
	const published = await assertRestoredKeyMatchesServer(token, data, scope);
	await persistServerBackupData(data, scope);
	if (!published) {
		await metaRepo.setNoNotifyFor(scope, PUBLIC_KEY_UPLOADED_META, false);
	}
	return data.keyPair;
}

// clearServerKeyBackup deletes the tracked user's backup blob (revocation
// or when the user starts fresh with a newly generated key pair). The
// version guards against a stale device deleting the current key's backup.
export async function clearServerKeyBackup(
	token: string,
	version?: number,
): Promise<void> {
	try {
		await deleteKeyBackup(token, version ?? (await getMyKeyVersion()));
	} catch (err) {
		const message = err instanceof Error ? err.message.toLowerCase() : "";
		if (!message.includes("404") && !message.includes("not found")) throw err;
	}
}

// checkIdentityForDiscard lets the recovery dialog choose the explicit
// "contacts will stop trusting you" warning for the cases where discarding
// would actually replace the published identity.
export type DiscardIdentityCheck = "ok" | "missing" | "mismatch" | "unknown";

export async function checkIdentityForDiscard(
	token: string,
	scope: string = accountScope(),
): Promise<DiscardIdentityCheck> {
	const local = await getIdentityKeyPair(scope);
	try {
		const server = await readServerKeyState(token, scope);
		if (server.identityPublicKey === "") return "ok";
		if (local === null) return "missing";
		return samePublicKey(local.publicKey, server.identityPublicKey)
			? "ok"
			: "mismatch";
	} catch {
		return "unknown";
	}
}

export async function hasServerKeyBackup(token: string): Promise<boolean> {
	const state = await serverBackupState(token);
	// "stale"/"legacy" blobs cannot restore the current key, so they must not
	// be advertised as a usable backup (the caller shows its own badge).
	return state === "backup" || state === LOCAL_STALE_STATE;
}

// Shared with sibling key module (keyRotation.ts).
// Not part of the keys.ts public API.
export {
	assertServerKeyMatchesLocal,
	LOCAL_STALE_STATE,
	readServerKeyState,
	serverBackupState,
	uploadPublicKeyIfNeeded,
};
