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
		if (token !== undefined && token !== "") {
			// If an endpoint was already stored before this session, make
			// sure the backend has it for the new token even if the shared
			// controller's getSubscriptionJSON raced the native cache.
			subscribeUnifiedPushEndpoint((endpoint) => {
				void subscribePush(
					token,
					endpoint.url,
					endpoint.pubKey ?? "",
					endpoint.auth ?? "",
				).catch(() => undefined);
			});
		}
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
			void subscribePush(
				activeToken,
				endpoint.url,
				endpoint.pubKey ?? "",
				endpoint.auth ?? "",
			).catch(() => undefined);
		});
		const unsubscribeMessages = subscribeUnifiedPushMessages(() => {
			scheduleSync();
		});
		const appStateSubscription = AppState.addEventListener("change", (next) => {
			if (next === "active") scheduleSync();
		});
		return () => {
			unsubscribeEndpoint();
			unsubscribeMessages();
			appStateSubscription.remove();
		};
	}, []);
}
