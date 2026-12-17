export const AndroidImportance = {
	HIGH: 4,
	DEFAULT: 3,
	LOW: 2,
	MIN: 1,
	NONE: 0,
	MAX: 5,
	UNSPECIFIED: -1,
};
export const SchedulableTriggerInputTypes = {
	TIME_INTERVAL: "timeInterval",
	DATE: "date",
	DAILY: "daily",
	WEEKLY: "weekly",
	MONTHLY: "monthly",
	YEARLY: "yearly",
};
export function setNotificationHandler(_handler: unknown): void {}
export async function setNotificationChannelAsync(): Promise<null> {
	return null;
}
export async function getPermissionsAsync() {
	return {
		status: "undetermined",
		granted: false,
		canAskAgain: true,
		expires: "never",
	};
}
export async function requestPermissionsAsync() {
	return {
		status: "granted",
		granted: true,
		canAskAgain: false,
		expires: "never",
	};
}
export function addNotificationResponseReceivedListener(_listener: unknown) {
	return { remove: () => undefined };
}
export function getLastNotificationResponse(): null {
	return null;
}
export function clearLastNotificationResponse(): void {}
export async function scheduleNotificationAsync(): Promise<string> {
	return "test-notification-id";
}
