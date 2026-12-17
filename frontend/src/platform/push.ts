import type { PushPort } from "@fastchat/shared/ports/platform";

function serviceWorkerRegistration() {
	return navigator.serviceWorker.ready;
}

export const webPush: PushPort = {
	mode: "webpush",
	isAvailable() {
		return typeof Notification !== "undefined";
	},
	permission() {
		return typeof Notification === "undefined"
			? "denied"
			: Notification.permission;
	},
	requestPermission() {
		return Notification.requestPermission();
	},
	async getSubscriptionJSON() {
		const registration = await serviceWorkerRegistration();
		const subscription = await registration.pushManager.getSubscription();
		return subscription === null ? null : subscription.toJSON();
	},
	async subscribe(applicationServerKey) {
		const registration = await serviceWorkerRegistration();
		const subscription = await registration.pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: applicationServerKey as unknown as BufferSource,
		});
		return subscription.toJSON();
	},
	async unsubscribe() {
		const registration = await serviceWorkerRegistration();
		const subscription = await registration.pushManager.getSubscription();
		await subscription?.unsubscribe();
	},
};
