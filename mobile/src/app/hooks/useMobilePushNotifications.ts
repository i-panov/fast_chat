import { subscribePush } from "@fastchat/shared/api/misc";
import { PushNotificationController } from "@fastchat/shared/notifications/pushSetup";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import {
	subscribeUnifiedPushEndpoint,
	subscribeUnifiedPushMessages,
} from "../../../modules/fastchat-unified-push/index.ts";
import { ensureMessageChannel } from "../../platform/localNotifications.ts";
import {
	ensureUnifiedPushPayloadSecret,
	getStoredUnifiedPushEndpoint,
	refreshUnifiedPushRegistration,
} from "../../platform/push.ts";

// Drives the shared push subscription lifecycle once a native PushPort bridge
// is injected into createMobilePlatform. Endpoint rotation while the app is
// running re-registers the new topic with the backend for the active session.
export function useMobilePushNotifications(token: string | undefined): void {
	const controllerRef = useRef<PushNotificationController | null>(null);
	const tokenRef = useRef<string | undefined>(token);
	tokenRef.current = token;
	if (controllerRef.current === null) {
		controllerRef.current = new PushNotificationController();
	}
	useEffect(() => {
		controllerRef.current?.updateSession(token ?? "");
	}, [token]);
	useEffect(() => {
		const controller = controllerRef.current;
		return () => controller?.dispose();
	}, []);
	useEffect(() => {
		void ensureMessageChannel();
	}, []);
	useEffect(() => {
		const unsubscribeEndpoint = subscribeUnifiedPushEndpoint((endpoint) => {
			const activeToken = tokenRef.current;
			if (activeToken === undefined || activeToken === "") return;
			void ensureUnifiedPushPayloadSecret()
				.then((secret) =>
					subscribePush(
						activeToken,
						endpoint.url,
						endpoint.pubKey ?? "",
						endpoint.auth ?? "",
						secret,
					),
				)
				.catch(() => undefined);
		});
		const unsubscribeMessages = subscribeUnifiedPushMessages(() => {
			scheduleSync();
		});
		const appStateSubscription = AppState.addEventListener("change", (next) => {
			if (next !== "active") return;
			scheduleSync();
			// The user may have installed or re-enabled an ntfy distributor while
			// the app was in the background; retry registration when there is
			// no stored endpoint yet.
			const activeToken = tokenRef.current;
			if (activeToken) {
				if (getStoredUnifiedPushEndpoint() === null) {
					controllerRef.current?.updateSession(activeToken);
				} else {
					void refreshUnifiedPushRegistration();
				}
			}
		});
		return () => {
			unsubscribeEndpoint();
			unsubscribeMessages();
			appStateSubscription.remove();
		};
	}, []);
}
