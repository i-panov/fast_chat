import {
	ensureAccountKeys,
	KeyBackupCheckFailedError,
	LocalLockRequiredError,
	NewKeyConfirmationRequiredError,
	RecoveryRequiredError,
	StaleKeyStateError,
} from "../e2ee/keys.ts";
import { getNotifications } from "../runtime.ts";
import {
	retryFailedOps,
	scheduleSync,
	setTokenProvider,
} from "../sync/syncEngine.ts";

export function installTokenProvider(token: string | undefined): () => void {
	setTokenProvider(() => token ?? null);
	return () => setTokenProvider(() => null);
}

export async function ensureSessionKeys(token: string): Promise<void> {
	try {
		await ensureAccountKeys(token);
	} catch (err) {
		if (err instanceof KeyBackupCheckFailedError) {
			getNotifications().notify("error.backupCheckFailed");
			return;
		}
		if (
			err instanceof RecoveryRequiredError ||
			err instanceof LocalLockRequiredError ||
			err instanceof NewKeyConfirmationRequiredError ||
			err instanceof StaleKeyStateError
		) {
			return;
		}
		console.error("E2E key generation failed:", err);
	}
}

export async function resumeSyncAfterOnline(): Promise<void> {
	await retryFailedOps();
	scheduleSync();
}

export async function handleTokenExpiringAction(params: {
	userId: string | undefined;
	currentToken: string;
	refreshAccountToken: (
		userId: string,
		oldToken: string,
	) => Promise<{ token: string; expiresAt: string }>;
	sessionExpired: () => void;
}): Promise<void> {
	const { userId, currentToken, refreshAccountToken, sessionExpired } = params;
	if (userId === undefined) {
		sessionExpired();
		return;
	}
	try {
		await refreshAccountToken(userId, currentToken);
	} catch (err) {
		if (err instanceof Error && err.message === "unauthorized") {
			sessionExpired();
		}
	}
}
