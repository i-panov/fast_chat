import type { PushPermission, PushPort } from "@fastchat/shared/ports/platform";
import { encodeBase64Url } from "@fastchat/shared/utils/base64";
import { getRandomBytesAsync } from "expo-crypto";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import type { NativePushEndpoint } from "../../modules/fastchat-unified-push/index.ts";
import {
	FastChatUnifiedPushNative,
	isUnifiedPushNativeAvailable,
	subscribeUnifiedPushEndpoint,
	subscribeUnifiedPushRegistrations,
} from "../../modules/fastchat-unified-push/index.ts";

export interface UnifiedPushBridge {
	isAvailable(): boolean;
	permission(): PushPermission;
	requestPermission(): Promise<PushPermission>;
	getSubscriptionJSON(): Promise<unknown>;
	subscribe(applicationServerKey: Uint8Array): Promise<unknown>;
	unsubscribe(): Promise<void>;
}

export interface UnifiedPushDiagnostics {
	available: boolean;
	distributors: string[];
	savedDistributor: string | null;
	ackDistributor: string | null;
	storedDistributor: string | null;
	permission: PushPermission;
	storedEndpoint: string | null;
	storedPubKey: string | null;
	storedAuth: string | null;
}

function expoPermissionStatus(status: string): PushPermission {
	if (status === "granted") return "granted";
	if (status === "denied") return "denied";
	return "default";
}

const MESSAGE_CHANNEL_ID = "fastchat_messages";
const ENDPOINT_WAIT_MS = 15000;

let cachedEndpoint: {
	endpoint: string;
	p256dh: string;
	auth: string;
} | null = null;

let cachedPayloadSecret: string | null = null;

// ensureUnifiedPushPayloadSecret returns the per-device HMAC key used by the
// server to sign push payloads. It is cached in the native preferences (which
// are excluded from OS backups) so the PushService process can verify an
// incoming notification while the app is killed.
export async function ensureUnifiedPushPayloadSecret(): Promise<string> {
	const native = FastChatUnifiedPushNative;
	const fromNative = native?.getPayloadSecret?.() ?? null;
	if (fromNative !== null && fromNative !== "") {
		cachedPayloadSecret = fromNative;
		return fromNative;
	}
	if (cachedPayloadSecret !== null && cachedPayloadSecret !== "") {
		return cachedPayloadSecret;
	}
	const secret = encodeBase64Url(await getRandomBytesAsync(32));
	cachedPayloadSecret = secret;
	native?.setPayloadSecret?.(secret);
	return secret;
}

let cachedPermission: PushPermission = "default";
let endpointSubscriptionStarted = false;
let endpointWaiters: Array<(endpoint: NativePushEndpoint) => void> = [];

function cacheNativeEndpoint(endpoint: NativePushEndpoint): void {
	cachedEndpoint = {
		endpoint: endpoint.url,
		p256dh: endpoint.pubKey ?? "",
		auth: endpoint.auth ?? "",
	};
	const waiters = endpointWaiters;
	endpointWaiters = [];
	for (const resolve of waiters) resolve(endpoint);
}

function ensureEndpointSubscription(
	onEndpoint?: (endpoint: NativePushEndpoint) => void,
): void {
	if (endpointSubscriptionStarted) return;
	endpointSubscriptionStarted = true;
	subscribeUnifiedPushEndpoint((endpoint) => {
		cacheNativeEndpoint(endpoint);
		onEndpoint?.(endpoint);
	});
	subscribeUnifiedPushRegistrations((event) => {
		if (
			event.type === "registrationFailed" &&
			event.reason === "VAPID_REQUIRED"
		) {
			void retryRegisterWithVapid().catch(() => undefined);
		}
		if (event.type === "unregistered") {
			cachedEndpoint = null;
		}
	});
}

async function retryRegisterWithVapid(): Promise<void> {
	const native = FastChatUnifiedPushNative;
	if (native === null) return;
	const { getVapidPublicKey } = await import("@fastchat/shared/api/misc");
	const { publicKey } = await getVapidPublicKey();
	const vapid = publicKeyToBase64Url(publicKey);
	const saved = native.getSavedDistributor();
	await native.register(saved, vapid);
}

function publicKeyToBase64Url(publicKey: string): string {
	// The backend serves a base64url VAPID key; re-encode defensively so a
	// padded/standard variant still satisfies the connector's 87-char form.
	try {
		const bytes = decodeBase64Loose(publicKey);
		return encodeBase64Url(bytes);
	} catch {
		return publicKey.replace(/=+$/, "");
	}
}

function decodeBase64Loose(value: string): Uint8Array {
	const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	const alphabet =
		"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	const lookup = new Int16Array(128).fill(-1);
	for (let i = 0; i < alphabet.length; i += 1)
		lookup[alphabet.charCodeAt(i)] = i;
	const clean = padded.replace(/=+$/, "");
	const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
	let buffer = 0;
	let bits = 0;
	let index = 0;
	for (const ch of clean) {
		const code = ch.charCodeAt(0);
		const value6 = code < 128 ? (lookup[code] ?? -1) : -1;
		if (value6 < 0) throw new Error("invalid base64");
		buffer = (buffer << 6) | value6;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[index] = (buffer >> bits) & 0xff;
			index += 1;
		}
	}
	return out.slice(0, index);
}

function waitForEndpoint(
	timeoutMs: number,
): Promise<NativePushEndpoint | null> {
	const stored = FastChatUnifiedPushNative?.getStoredEndpoint() ?? null;
	if (stored !== null && stored.url !== "") {
		cacheNativeEndpoint(stored);
		return Promise.resolve(stored);
	}
	if (cachedEndpoint !== null && cachedEndpoint.endpoint !== "") {
		return Promise.resolve({
			url: cachedEndpoint.endpoint,
			pubKey: cachedEndpoint.p256dh || null,
			auth: cachedEndpoint.auth || null,
		});
	}
	return new Promise((resolve) => {
		let settled = false;
		const onEndpoint = (endpoint: NativePushEndpoint) => {
			if (settled) return;
			settled = true;
			resolve(endpoint);
		};
		endpointWaiters.push(onEndpoint);
		setTimeout(() => {
			if (settled) return;
			settled = true;
			endpointWaiters = endpointWaiters.filter((w) => w !== onEndpoint);
			resolve(null);
		}, timeoutMs);
	});
}

function subscriptionJSON(value: {
	endpoint: string;
	p256dh: string;
	auth: string;
}): unknown {
	return {
		endpoint: value.endpoint,
		keys: {
			p256dh: value.p256dh,
			auth: value.auth,
		},
	};
}

// Unified Push / ntfy integration is native code (distributor + native
// module). The shared PushNotificationController owns all orchestration; the
// mobile build injects a bridge implementing this port.
export function createUnifiedPushPort(
	bridge?: UnifiedPushBridge,
	onEndpoint?: (endpoint: NativePushEndpoint) => void,
): PushPort {
	if (bridge !== undefined) {
		return {
			...bridge,
			mode: "unifiedpush",
			getPayloadSecret: ensureUnifiedPushPayloadSecret,
		};
	}
	return {
		mode: "unifiedpush",
		getPayloadSecret: ensureUnifiedPushPayloadSecret,
		isAvailable() {
			return isUnifiedPushNativeAvailable();
		},
		permission() {
			// Synchronous port: expo-notifications permission is async on
			// Android, so we only report the cached view here. The async
			// requestPermission() path below is authoritative.
			return cachedPermission;
		},
		async requestPermission() {
			if (Platform.OS === "android") {
				await Notifications.setNotificationChannelAsync(MESSAGE_CHANNEL_ID, {
					name: "Messages",
					importance: Notifications.AndroidImportance.HIGH,
					vibrationPattern: [0, 250, 250, 250],
				}).catch(() => undefined);
			}
			const current = await Notifications.getPermissionsAsync();
			cachedPermission = expoPermissionStatus(current.status);
			if (cachedPermission === "granted") return cachedPermission;
			const requested = await Notifications.requestPermissionsAsync({
				ios: { allowAlert: true, allowBadge: true, allowSound: true },
			});
			cachedPermission = expoPermissionStatus(requested.status);
			return cachedPermission;
		},
		async getSubscriptionJSON() {
			const native = FastChatUnifiedPushNative;
			const stored = native?.getStoredEndpoint() ?? null;
			if (stored !== null && stored.url !== "") {
				cacheNativeEndpoint(stored);
				// Re-assert the registration with the distributor on every
				// session start: if ntfy was reinstalled or cleared its data,
				// this creates a fresh topic and emits a new endpoint event.
				ensureEndpointSubscription(onEndpoint);
				void native
					?.register(native.getSavedDistributor())
					.catch(() => undefined);
				return subscriptionJSON({
					endpoint: stored.url,
					p256dh: stored.pubKey ?? "",
					auth: stored.auth ?? "",
				});
			}
			if (cachedEndpoint !== null && cachedEndpoint.endpoint !== "") {
				return subscriptionJSON(cachedEndpoint);
			}
			return null;
		},
		async subscribe(applicationServerKey: Uint8Array) {
			const native = FastChatUnifiedPushNative;
			if (native === null) {
				throw new Error("Unified Push native bridge is not available");
			}
			ensureEndpointSubscription(onEndpoint);
			const vapid =
				applicationServerKey.length > 0
					? encodeBase64Url(applicationServerKey)
					: undefined;
			const existing = await waitForEndpoint(0);
			if (existing !== null) {
				// Already registered: refresh the registration in the background
				// (ntfy may have re-created the topic) without blocking the
				// stored endpoint that is about to be sent to the backend.
				void native
					.register(native.getSavedDistributor(), vapid)
					.catch(() => undefined);
				return subscriptionJSON({
					endpoint: existing.url,
					p256dh: existing.pubKey ?? "",
					auth: existing.auth ?? "",
				});
			}
			const saved = native.getSavedDistributor();
			await native.register(saved, vapid);
			const endpoint = await waitForEndpoint(ENDPOINT_WAIT_MS);
			if (endpoint === null) {
				// Registration is asynchronous; returning an empty endpoint
				// would be dropped by parsePushSubscription with no retry.
				// Throw so the controller logs and the next session update
				// (or the endpoint event via the hook) can subscribe.
				throw new Error("UnifiedPush endpoint not yet available");
			}
			return subscriptionJSON({
				endpoint: endpoint.url,
				p256dh: endpoint.pubKey ?? "",
				auth: endpoint.auth ?? "",
			});
		},
		async unsubscribe() {
			const native = FastChatUnifiedPushNative;
			cachedEndpoint = null;
			if (native === null) return;
			await native.unregister();
		},
	};
}

export async function refreshPushPermission(): Promise<PushPermission> {
	try {
		const current = await Notifications.getPermissionsAsync();
		cachedPermission = expoPermissionStatus(current.status);
	} catch {
		// Keep the last known permission; the port is synchronous by design.
	}
	return cachedPermission;
}

export async function getUnifiedPushDiagnostics(): Promise<UnifiedPushDiagnostics> {
	const native = FastChatUnifiedPushNative;
	const permission = await refreshPushPermission();
	if (native === null) {
		return {
			available: false,
			distributors: [],
			savedDistributor: null,
			ackDistributor: null,
			permission,
			storedDistributor: null,
			storedEndpoint: null,
			storedPubKey: null,
			storedAuth: null,
		};
	}
	const stored = native.getStoredEndpoint();
	return {
		available: true,
		distributors: native.getDistributors(),
		savedDistributor: native.getSavedDistributor(),
		ackDistributor: native.getAckDistributor(),
		storedDistributor: stored?.distributor ?? null,
		permission,
		storedEndpoint: stored?.url ?? null,
		storedPubKey: stored?.pubKey ?? null,
		storedAuth: stored?.auth ?? null,
	};
}

export function subscribeUnifiedPushEndpointEvents(
	listener: (endpoint: NativePushEndpoint) => void,
): () => void {
	return subscribeUnifiedPushEndpoint(listener);
}

export function openUnifiedPushDistributor(
	distributor?: string | null,
): Promise<boolean> {
	const native = FastChatUnifiedPushNative;
	if (native === null) {
		return Promise.reject(new Error("Unified Push is not available"));
	}
	return native.openDistributor(distributor ?? null);
}

export function getStoredUnifiedPushEndpoint(): NativePushEndpoint | null {
	const stored = FastChatUnifiedPushNative?.getStoredEndpoint() ?? null;
	return stored !== null && stored.url !== "" ? stored : null;
}

export async function refreshUnifiedPushRegistration(): Promise<void> {
	const native = FastChatUnifiedPushNative;
	if (native === null) return;
	try {
		await native.register(native.getSavedDistributor());
	} catch {
		// No distributor installed (or it is being reinstalled): the card
		// and the next resume retry registration.
	}
}

export function __resetUnifiedPushEndpointCacheForTests(): void {
	cachedEndpoint = null;
	endpointSubscriptionStarted = false;
	endpointWaiters = [];
}
