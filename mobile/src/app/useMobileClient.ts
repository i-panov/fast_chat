import { getMyProfile } from "@fastchat/shared/api/misc";
import { handleCallEvent } from "@fastchat/shared/calls/handleCallEvent";
import { handleTokenExpiringAction } from "@fastchat/shared/chat/lifecycle";
import {
	ensureAccountKeys,
	RecoveryRequiredError,
} from "@fastchat/shared/e2ee/keys";
import { createSseEventProcessor } from "@fastchat/shared/realtime/sseEvents";
import { SseTransportController } from "@fastchat/shared/realtime/sseTransport";
import { refreshDue } from "@fastchat/shared/session/refresh";
import {
	getSyncState,
	type SyncState,
	scheduleSync,
	setTokenProvider,
	subscribeSyncState,
} from "@fastchat/shared/sync/syncEngine";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import type { MobilePlatform } from "../platform/runtime.ts";
import { applyAppStateToSse } from "../platform/sse.ts";
import { GroupCallBus } from "./hooks/call/groupCallBus.ts";
import { useMobileCall } from "./hooks/call/useMobileCall.ts";
import { useMobileGroupCall } from "./hooks/call/useMobileGroupCall.ts";
import { useMobilePushNotifications } from "./hooks/useMobilePushNotifications.ts";
import { useMobileTyping } from "./hooks/useMobileTyping.ts";
import { MobileSessionController } from "./MobileSession.ts";

export function useMobileClient(platform: MobilePlatform): {
	session: MobileSessionController;
	snapshot: ReturnType<MobileSessionController["getSnapshot"]>;
	syncState: SyncState;
	online: boolean;
	typingUsers: ReturnType<typeof useMobileTyping>["typingUsers"];
	handleTyping: ReturnType<typeof useMobileTyping>["handleTyping"];
	call: ReturnType<typeof useMobileCall>;
	groupCall: ReturnType<typeof useMobileGroupCall>;
	groupCallBus: GroupCallBus;
} {
	const [session] = useState(() => new MobileSessionController(platform));
	const snapshot = useSyncExternalStore(
		session.subscribe,
		session.getSnapshot,
		session.getSnapshot,
	);
	const syncState = useSyncExternalStore(subscribeSyncState, getSyncState);
	const subscribeNetwork = useCallback(
		(listener: () => void) => {
			const unsubscribe = platform.network.onStatusChange(listener);
			return unsubscribe ?? (() => undefined);
		},
		[platform],
	);
	const getOnline = useCallback(() => platform.network.isOnline(), [platform]);
	const online = useSyncExternalStore(subscribeNetwork, getOnline, getOnline);

	const activeToken = snapshot.activeAccount?.token;
	const activeUserId = snapshot.activeAccount?.user.id;
	const typing = useMobileTyping(activeToken);
	const call = useMobileCall(activeToken, activeUserId);
	const [groupCallBus] = useState(() => new GroupCallBus());
	const groupCall = useMobileGroupCall({
		token: activeToken,
		userId: activeUserId,
		bus: groupCallBus,
	});
	useMobilePushNotifications(activeToken);

	useEffect(() => {
		platform.storage.setActiveAccountKey(activeUserId ?? null);
		if (activeToken === undefined || activeUserId === undefined) {
			platform.storage.setBackgroundSession(null);
			setTokenProvider(() => null);
			return;
		}
		platform.storage.setBackgroundSession({
			token: activeToken,
			accountKey: activeUserId,
		});
		setTokenProvider(() => activeToken);
		// Refresh the stored profile (nick/avatar/role) from the server so a
		// web-set avatar or a grant/revoke in the admin panel reaches the UI
		// without re-login.
		const refreshProfile = () => {
			void getMyProfile(activeToken)
				.then(({ user }) => {
					session.updateAccountUser({
						id: activeUserId,
						nick: user.displayName ?? user.nick,
						isAdmin: user.isAdmin === true,
						isBot: user.isBot === true,
						...(user.avatarUrl === undefined
							? {}
							: { avatarUrl: user.avatarUrl }),
					});
				})
				.catch(() => undefined);
		};
		refreshProfile();
		void ensureAccountKeys(activeToken).catch((error: unknown) => {
			if (error instanceof RecoveryRequiredError) {
				// Shared already emitted recovery-needed; useKeyRecovery in
				// App shows the password prompt. Do not warn as a generic
				// failure — the user action is recovery, not a bug.
				return;
			}
			console.warn("mobile E2E key setup failed", error);
		});
		if (refreshDue(snapshot.activeAccount?.expiresAt ?? "")) {
			void session
				.refreshAccountToken(activeUserId, activeToken)
				.catch(() => undefined);
		}
		scheduleSync();

		const processor = createSseEventProcessor({
			updateAccountUser: (user) => session.updateAccountUser(user),
			addTypingUser: typing.addTypingUser,
			clearTyping: typing.clearTyping,
			onTokenExpiring: async (currentToken) => {
				await handleTokenExpiringAction({
					userId: activeUserId,
					currentToken,
					refreshAccountToken: (id, old) =>
						session.refreshAccountToken(id, old),
					sessionExpired: () => session.sessionExpired(),
				});
			},
			onTokenExpired: () => session.sessionExpired(),
			onCallEvent: (event, data) => {
				if (call.manager !== null) {
					handleCallEvent(call.manager, event, data);
				}
			},
			onGroupCallKey: (payload) => groupCallBus.emitKey(payload),
			onGroupCallUpdated: (callUpdate, event) =>
				groupCallBus.emitUpdated(callUpdate, event),
			showNotice: (notice) => console.warn(notice.message),
		});
		const transport = new SseTransportController((event, data) => {
			void processor.handle(event, data, {
				token: activeToken,
				userId: activeUserId,
			});
		});
		transport.start(activeToken);

		const onAppState = (next: string) => {
			applyAppStateToSse(next, transport, activeToken, scheduleSync);
			if (next === "active") refreshProfile();
		};
		const appStateSub = AppState.addEventListener("change", onAppState);
		return () => {
			appStateSub.remove();
			transport.stop();
		};
	}, [
		platform,
		session,
		activeToken,
		activeUserId,
		snapshot.activeAccount?.expiresAt,
		typing.addTypingUser,
		typing.clearTyping,
		call.manager,
		groupCallBus,
	]);

	return {
		session,
		snapshot,
		syncState,
		online,
		typingUsers: typing.typingUsers,
		handleTyping: typing.handleTyping,
		call,
		groupCall,
		groupCallBus,
	};
}
