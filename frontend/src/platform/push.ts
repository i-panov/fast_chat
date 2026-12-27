import type { PushPort } from "@fastchat/shared/ports/platform";
import { encodeBase64Url } from "@fastchat/shared/utils/base64";

const PUSH_SECRET_CACHE = "fastchat-prefs";
const PUSH_SECRET_KEY = "/__push_secret";

async function readOrCreatePushSecret(): Promise<string | undefined> {
	if (typeof caches === "undefined" || typeof crypto === "undefined") {
		return undefined;
	}
	const cache = await caches.open(PUSH_SECRET_CACHE);
	const stored = await cache.match(PUSH_SECRET_KEY);
	if (stored !== undefined) {
		const value = (await stored.text()).trim();
		if (value !== "") return value;
	}
	const secret = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
	await cache.put(PUSH_SECRET_KEY, new Response(secret));
	return secret;
}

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
	getPayloadSecret: readOrCreatePushSecret,
};
