import { getVapidPublicKey, subscribePush } from "../api/index.ts";
import { getPush } from "../runtime.ts";
import { readActiveToken } from "../session/activeToken.ts";
import { decodeBase64 } from "../utils/base64.ts";

export interface PushSubscriptionData {
	endpoint: string;
	p256dh: string;
	auth: string;
}

// parsePushSubscription validates the browser's PushSubscription JSON shape
// and rejects incomplete records before they reach the server.
export function parsePushSubscription(
	json: unknown,
	options: { requireKeys?: boolean } = {},
): PushSubscriptionData | null {
	if (typeof json !== "object" || json === null) return null;
	const record = json as {
		endpoint?: unknown;
		keys?: { p256dh?: unknown; auth?: unknown } | null;
	};
	const endpoint = record.endpoint;
	const p256dh = record.keys?.p256dh;
	const auth = record.keys?.auth;
	if (typeof endpoint !== "string" || endpoint === "") return null;
	const requireKeys = options.requireKeys !== false;
	if (requireKeys) {
		if (
			typeof p256dh !== "string" ||
			p256dh === "" ||
			typeof auth !== "string" ||
			auth === ""
		) {
			return null;
		}
	}
	return {
		endpoint,
		p256dh: typeof p256dh === "string" ? p256dh : "",
		auth: typeof auth === "string" ? auth : "",
	};
}

export function decodeVapidPublicKey(publicKey: string): Uint8Array {
	return decodeBase64(publicKey);
}

// PushNotificationController owns web-push lifecycle decisions: permission
// request, subscription reuse/creation and one-shot unsubscribe on logout.
// The host performs the browser PushManager calls through PushPort.
export class PushNotificationController {
	private generation = 0;
	private didUnsubscribe = false;

	updateSession(token: string): void {
		this.generation += 1;
		const generation = this.generation;
		if (token === "") {
			this.handleSignedOut();
			return;
		}
		this.didUnsubscribe = false;
		void this.setup(token, generation);
	}

	dispose(): void {
		this.generation += 1;
	}

	private isCurrent(generation: number): boolean {
		return this.generation === generation;
	}

	private async setup(token: string, generation: number): Promise<void> {
		const push = getPush();
		const unifiedPush = push.mode === "unifiedpush";
		if (!push.isAvailable()) return;
		if (push.permission() === "denied") return;
		if (push.permission() === "default") {
			const permission = await push.requestPermission();
			if (permission !== "granted") return;
		}
		if (!this.isCurrent(generation)) return;
		try {
			const existingJSON = await push.getSubscriptionJSON();
			if (!this.isCurrent(generation)) return;
			let data: PushSubscriptionData | null;
			if (existingJSON === null) {
				let applicationServerKey: Uint8Array = new Uint8Array(0);
				if (!unifiedPush) {
					const { publicKey } = await getVapidPublicKey();
					if (!this.isCurrent(generation)) return;
					applicationServerKey = decodeVapidPublicKey(publicKey);
				}
				const subscribedJSON = await push.subscribe(applicationServerKey);
				if (!this.isCurrent(generation)) return;
				data = parsePushSubscription(subscribedJSON, {
					requireKeys: !unifiedPush,
				});
				if (data === null) return;
			} else {
				data = parsePushSubscription(existingJSON, {
					requireKeys: !unifiedPush,
				});
				if (data === null) return;
			}
			const payloadSecret = await push.getPayloadSecret?.();
			if (!this.isCurrent(generation)) return;
			if (payloadSecret) {
				await subscribePush(
					token,
					data.endpoint,
					data.p256dh,
					data.auth,
					payloadSecret,
				);
			} else {
				await subscribePush(token, data.endpoint, data.p256dh, data.auth);
			}
		} catch (err) {
			console.warn("push notification setup failed", err);
		}
	}

	private handleSignedOut(): void {
		if (this.didUnsubscribe) return;
		// A tab that lost its session while another account is still stored
		// must not tear down the shared origin subscription.
		if (readActiveToken() !== null) return;
		this.didUnsubscribe = true;
		void (async () => {
			try {
				await getPush().unsubscribe();
			} catch (err) {
				console.warn("push unsubscribe failed on cleanup", err);
			}
		})();
	}
}
