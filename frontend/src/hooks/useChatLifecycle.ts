import { useCallback, useEffect } from "react";
import type { CallManager } from "../calls/callManager.ts";
import {
	ensureAccountKeys,
	KeyBackupCheckFailedError,
	LocalLockRequiredError,
	NewKeyConfirmationRequiredError,
	RecoveryRequiredError,
	StaleKeyStateError,
} from "../e2ee/keys.ts";
import i18n from "../i18n.ts";
import {
	retryFailedOps,
	scheduleSync,
	setTokenProvider,
} from "../sync/syncEngine.ts";
import type { TypingPayload } from "../types/api.ts";
import { emitNotification } from "../utils/notify.ts";
import { useOnlineNotifications } from "./useNetworkStatus";
import { useSseEvents } from "./useSseEvents";

interface ChatLifecycleDeps {
	token: string | undefined;
	userId: string | undefined;
	addTypingUser: (payload: TypingPayload) => void;
	clearTyping: (chatId: string, userId: string) => void;
	refreshAccountToken: (
		userId: string,
		oldToken: string,
	) => Promise<{ token: string; expiresAt: string }>;
	sessionExpired: () => void;
	// callManager receives the signaling events of the call domain.
	callManager?: CallManager;
	onGroupCallKey?: (
		payload: import("../types/api.ts").GroupCallKeyEvent,
	) => void;
	onGroupCallUpdated?: (
		call: import("../types/api.ts").GroupCall,
		event: string,
	) => void;
}

export function useChatLifecycle({
	token,
	userId,
	addTypingUser,
	clearTyping,
	refreshAccountToken,
	sessionExpired,
	callManager,
	onGroupCallKey,
	onGroupCallUpdated,
}: ChatLifecycleDeps) {
	useEffect(() => {
		setTokenProvider(() => token ?? null);
		// Logout/unmount must stop later ticks from using a token that no
		// longer belongs to an account; otherwise a pending sync can write
		// the signed-out history into the shared pre-account database.
		return () => setTokenProvider(() => null);
	}, [token]);

	// E2E: make sure the account has a key pair and its public key is
	// uploaded before any message is sent.
	useEffect(() => {
		if (token === undefined) return;
		void ensureAccountKeys(token).catch((err) => {
			if (err instanceof KeyBackupCheckFailedError) {
				emitNotification(i18n.t("error.backupCheckFailed"));
				return;
			}
			// Expected key states are surfaced by the UI through their events;
			// they are not failures worth logging.
			if (
				err instanceof RecoveryRequiredError ||
				err instanceof LocalLockRequiredError ||
				err instanceof NewKeyConfirmationRequiredError ||
				err instanceof StaleKeyStateError
			) {
				return;
			}
			console.error("E2E key generation failed:", err);
		});
	}, [token]);

	const handleBackOnline = useCallback(() => {
		void retryFailedOps().then(() => scheduleSync());
	}, []);
	useOnlineNotifications(handleBackOnline);

	useSseEvents({
		token: token ?? "",
		userId,
		addTypingUser,
		clearTyping,
		onTokenExpiring: async (currentToken: string) => {
			if (userId === undefined) {
				sessionExpired();
				return;
			}
			try {
				await refreshAccountToken(userId, currentToken);
			} catch (err) {
				// A 401 already went through the unauthorized handler, which
				// dropped the token. A transient failure must not erase local
				// data or force a logout; the next request retries or 401s.
				if (err instanceof Error && err.message === "unauthorized") {
					sessionExpired();
				}
			}
		},
		onTokenExpired: () => {
			// The session is dead, but the account database and its E2EE key
			// stay: a fresh login on this device must be able to resume.
			sessionExpired();
		},
		callManager,
		onGroupCallKey,
		onGroupCallUpdated,
	});
}
