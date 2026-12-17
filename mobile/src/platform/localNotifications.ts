import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import {
	type NotificationTapTarget,
	notificationTapTarget,
} from "./notificationTarget.ts";

export const MESSAGE_CHANNEL_ID = "fastchat_messages";

export interface LocalNotificationInput {
	title: string;
	body?: string;
	tag?: string;
	data?: Record<string, unknown>;
}

let handlerInstalled = false;

export function ensureNotificationHandler(): void {
	if (handlerInstalled) return;
	handlerInstalled = true;
	Notifications.setNotificationHandler({
		handleNotification: async () => ({
			shouldShowBanner: true,
			shouldShowList: true,
			shouldPlaySound: true,
			shouldSetBadge: false,
		}),
	});
}

export async function ensureMessageChannel(): Promise<void> {
	if (Platform.OS !== "android") return;
	await Notifications.setNotificationChannelAsync(MESSAGE_CHANNEL_ID, {
		name: "Messages",
		importance: Notifications.AndroidImportance.HIGH,
		vibrationPattern: [0, 250, 250, 250],
	}).catch(() => undefined);
}

// Local notifications are the in-app surface for shared events that today go
// through Alert. They never replace the background PushService rendering:
// push payloads are displayed natively even when the process is killed,
// while this helper covers foreground/background local events.
export async function presentLocalNotification(
	input: LocalNotificationInput,
): Promise<string | null> {
	ensureNotificationHandler();
	await ensureMessageChannel();
	try {
		return await Notifications.scheduleNotificationAsync({
			content: {
				title: input.title,
				body: input.body ?? "",
				data: input.data ?? {},
				...(input.tag !== undefined ? { threadIdentifier: input.tag } : {}),
			},
			trigger:
				Platform.OS === "android"
					? {
							type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
							seconds: 1,
							channelId: MESSAGE_CHANNEL_ID,
						}
					: null,
		});
	} catch {
		return null;
	}
}

export type { NotificationTapTarget };
export { notificationTapTarget };

export function subscribeNotificationTaps(
	listener: (target: NotificationTapTarget) => void,
): () => void {
	const subscription = Notifications.addNotificationResponseReceivedListener(
		(response) => {
			const data = response.notification.request.content.data;
			listener(notificationTapTarget(data));
		},
	);
	// Cold start from a notification tap: the response listener above may
	// miss it, so also check the last response once on subscribe. Native
	// UnifiedPush notifications additionally arrive as Linking URLs
	// (fastchat://chat/<id>), handled separately in App.tsx.
	const last = Notifications.getLastNotificationResponse();
	if (last !== null) {
		listener(notificationTapTarget(last.notification.request.content.data));
		Notifications.clearLastNotificationResponse();
	}
	return () => subscription.remove();
}
