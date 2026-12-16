import {
	ensureSessionKeys,
	handleTokenExpiringAction,
	installTokenProvider,
	resumeSyncAfterOnline,
} from "@fastchat/shared/chat/lifecycle";
import { useCallback, useEffect } from "react";
import type { CallManager } from "../calls/callManager.ts";
import type { TypingPayload } from "../types/api.ts";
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
		return installTokenProvider(token);
	}, [token]);

	// E2E: make sure the account has a key pair and its public key is
	// uploaded before any message is sent.
	useEffect(() => {
		if (token === undefined) return;
		void ensureSessionKeys(token);
	}, [token]);

	const handleBackOnline = useCallback(() => {
		void resumeSyncAfterOnline();
	}, []);
	useOnlineNotifications(handleBackOnline);

	useSseEvents({
		token: token ?? "",
		userId,
		addTypingUser,
		clearTyping,
		onTokenExpiring: async (currentToken: string) => {
			await handleTokenExpiringAction({
				userId,
				currentToken,
				refreshAccountToken,
				sessionExpired,
			});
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
