import { PushNotificationController } from "@fastchat/shared/notifications/pushSetup";
import { useEffect, useRef } from "react";

export function usePushNotifications(token: string) {
	const controllerRef = useRef<PushNotificationController | null>(null);
	if (controllerRef.current === null) {
		controllerRef.current = new PushNotificationController();
	}

	useEffect(() => {
		controllerRef.current?.updateSession(token);
	}, [token]);

	useEffect(() => {
		const controller = controllerRef.current;
		return () => controller?.dispose();
	}, []);
}
