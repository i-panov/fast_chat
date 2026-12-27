/// <reference lib="webworker" />
import "./platform/swRuntime.ts";

import { readCachedContactAliasesFor } from "@fastchat/shared/chat/contactAliases";
import { getStorage } from "@fastchat/shared/runtime";
import type { RouteMatchCallbackOptions } from "workbox-core";
import { cacheNames, setCacheNameDetails } from "workbox-core";
import { registerRoute } from "workbox-routing";
import { CacheFirst, NetworkOnly } from "workbox-strategies";
import { handleNavigation } from "./sw/navigation";
import { classifyRequest, type RouteKind } from "./sw/routing";
import { runBackgroundOutbox } from "./sync/outbox/backgroundOutbox";
import {
	callPushBody,
	callPushTitle,
	pushLanguage,
	pushTitleWithAlias,
} from "./utils/pushText.ts";

declare let self: ServiceWorkerGlobalScope & {
	__WB_MANIFEST: Array<{ url: string; revision?: string }>;
};

interface PushPayload {
	title: string;
	body?: string;
	tag: string;
	data: {
		chatId: string;
		messageId: string;
		threadId?: string;
		callId?: string;
		callKind?: "direct" | "group";
		chatName?: string;
		fromId?: string;
		fromNick?: string;
	};
}

setCacheNameDetails({
	prefix: "fast-chat",
	suffix: "v1",
});

const runtimeCacheName = cacheNames.runtime;

// The app stores its selected language for push notifications: the service
// worker cannot read localStorage. A dedicated cache survives restarts and
// does not touch the precache or runtime caches.
const LANGUAGE_CACHE = "fastchat-prefs";
const LANGUAGE_KEY = "/__language";

async function storePushLanguage(language: string): Promise<void> {
	const cache = await caches.open(LANGUAGE_CACHE);
	await cache.put(LANGUAGE_KEY, new Response(language));
}

async function readPushLanguage(): Promise<string | undefined> {
	try {
		const cache = await caches.open(LANGUAGE_CACHE);
		const response = await cache.match(LANGUAGE_KEY);
		return await response?.text();
	} catch {
		return;
	}
}

const PUSH_SECRET_CACHE = "fastchat-prefs";
const PUSH_SECRET_KEY = "/__push_secret";

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
	const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
	const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
	const binary = atob(padded);
	const out = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
	return out;
}

async function readPushSecret(): Promise<string | undefined> {
	try {
		const cache = await caches.open(PUSH_SECRET_CACHE);
		const response = await cache.match(PUSH_SECRET_KEY);
		const value = (await response?.text())?.trim();
		return value === undefined || value === "" ? undefined : value;
	} catch {
		return undefined;
	}
}

// verifySignedPush accepts only the HMAC-signed envelope produced by the
// server for this device's subscription. Unsigned or forged notifications are
// dropped instead of being rendered.
async function verifySignedPush(raw: string): Promise<PushPayload | null> {
	try {
		const envelope = JSON.parse(raw) as {
			payload?: unknown;
			signature?: unknown;
		};
		if (
			typeof envelope.payload !== "string" ||
			typeof envelope.signature !== "string"
		) {
			return null;
		}
		const secret = await readPushSecret();
		if (secret === undefined) return null;
		const key = await crypto.subtle.importKey(
			"raw",
			decodeBase64Url(secret),
			{ name: "HMAC", hash: "SHA-256" },
			false,
			["verify"],
		);
		const payloadBytes = decodeBase64Url(envelope.payload);
		const signature = decodeBase64Url(envelope.signature);
		const valid = await crypto.subtle.verify(
			"HMAC",
			key,
			signature,
			payloadBytes,
		);
		if (!valid) return null;
		return JSON.parse(new TextDecoder().decode(payloadBytes)) as PushPayload;
	} catch {
		return null;
	}
}

const manifest = self.__WB_MANIFEST;

const cacheEntries: RequestInfo[] = [];
const manifestURLs = manifest.map((entry) => {
	const url = typeof entry === "string" ? entry : entry.url;
	const fullUrl = new URL(url, self.location.href).href;
	cacheEntries.push(new Request(fullUrl, { credentials: "same-origin" }));
	return fullUrl;
});

self.addEventListener("install", (event: ExtendableEvent) => {
	event.waitUntil(
		caches.open(runtimeCacheName).then((cache) => cache.addAll(cacheEntries)),
	);
});

self.addEventListener("activate", (event: ExtendableEvent) => {
	event.waitUntil(
		caches.open(runtimeCacheName).then((cache) => {
			return cache.keys().then((keys) => {
				return Promise.all(
					keys
						.filter((request) => !manifestURLs.includes(request.url))
						.map((request) => cache.delete(request)),
				);
			});
		}),
	);

	void self.clients.claim();
});

// Every installed asset is cached on install, but the worker must also serve
// it: without a route the cache is only a copy nobody reads, and the app
// cannot start offline.
const matchesKind = (kind: RouteKind) => (options: RouteMatchCallbackOptions) =>
	classifyRequest(
		{
			url: options.url.href,
			method: options.request.method,
			mode: options.request.mode,
			sameOrigin: options.sameOrigin,
		},
		manifestURLs,
	) === kind;

// Authenticated API and file responses are never cached: the cache key
// is the URL without Authorization, so one account would otherwise read
// another account's bytes after logout/switch. File blobs stay in the
// per-account IndexedDB fileCache instead.
registerRoute(matchesKind("api"), new NetworkOnly());

registerRoute(
	matchesKind("precache"),
	new CacheFirst({ cacheName: runtimeCacheName }),
);

// A navigation goes to the network first so a new deployment is picked up,
// and falls back to the cached shell offline. The shell is one document for
// every client-side route, so /chat works even when it was never visited.
const shellURL = new URL("index.html", self.registration.scope).href;

registerRoute(matchesKind("navigation"), async ({ request }) => {
	const cache = await caches.open(runtimeCacheName);

	return handleNavigation({ request, shellURL, cache });
});

// Explicit cache purge for logout/account-switch. CacheStorage is shared
// with the window context (clearAllData already deletes it), this handles
// the worker side when it is the only live context.
self.addEventListener("message", (event: ExtendableMessageEvent) => {
	const data = event.data as { type?: string; language?: string } | null;

	if (data?.type === "FASTCHAT_LANGUAGE" && data.language !== undefined) {
		event.waitUntil(storePushLanguage(data.language));
		return;
	}

	if (data?.type !== "CLEAR_SW_CACHES") return;
	event.waitUntil(
		caches
			.keys()
			.then((names) =>
				Promise.all(
					names
						.filter(
							(name) =>
								name.includes("file-cache") || name.includes("api-cache"),
						)
						.map((name) => caches.delete(name)),
				),
			)
			.then(() => undefined),
	);
});

void self.skipWaiting();

self.addEventListener("push", (event: PushEvent) => {
	if (!event.data) {
		return;
	}
	const raw = event.data.text();

	event.waitUntil(
		(async () => {
			const payload = await verifySignedPush(raw);
			if (payload === null) return;
			const stored = await readPushLanguage();
			const language = pushLanguage(stored, self.navigator.language);
			const body =
				payload.data.callKind === undefined
					? (payload.body ?? "")
					: callPushBody(
							payload.data.callKind,
							payload.data.chatName,
							language,
						);
			let title = callPushTitle(payload.title, payload.data.callKind, language);
			if (payload.data.fromId) {
				try {
					const session = await getStorage().readBackgroundSession();
					if (session !== null) {
						const aliases = await readCachedContactAliasesFor(
							session.accountKey,
						);
						title = pushTitleWithAlias(
							title,
							payload.data.fromId,
							payload.data.fromNick,
							aliases,
						);
					}
				} catch {
					// A blocked or locked key store must never block the notification.
				}
			}

			await self.registration.showNotification(title, {
				body,
				tag: payload.tag,
				data: payload.data,
				icon: "/logo192.png",
				badge: "/logo192.png",
			});
		})(),
	);
});

self.addEventListener("notificationclick", (event: NotificationEvent) => {
	event.notification.close();

	const data = event.notification.data as
		| { chatId: string; threadId?: string }
		| undefined;
	if (!data?.chatId) {
		return;
	}

	const params = new URLSearchParams({ chatId: data.chatId });
	if (data.threadId) {
		params.set("threadId", data.threadId);
	}
	const url = `/chat?${params.toString()}`;

	event.waitUntil(
		self.clients
			.matchAll({ type: "window", includeUncontrolled: true })
			.then((windowClients) => {
				const anyChatClient = windowClients.find((client) => {
					const path = new URL(client.url).pathname;
					// The chat lives on /chat, /chat/<ref> and /group/<id>;
					// an exact match misses the canonical deep links.
					return (
						path === "/chat" ||
						path.startsWith("/chat/") ||
						path.startsWith("/group/")
					);
				});

				if (anyChatClient) {
					anyChatClient.postMessage({
						type: "NAVIGATE_TO_CHAT",
						chatId: data.chatId,
						threadId: data.threadId,
					});

					return anyChatClient.focus();
				}

				return self.clients.openWindow(url);
			}),
	);
});

// Flushes the outbox. Every open window is asked first: the application owns
// the live queries and shows the result immediately. The worker still runs the
// queue itself, because a window can be frozen or unloading when the event
// fires, and a resolved Background Sync event is not replayed. The shared Web
// Lock (`fastchat-sync:<account>`) makes the worker wait for an outbox run that
// is already in progress in a tab, so the queue is never sent twice.
async function flushOutbox(): Promise<void> {
	const windows = await self.clients.matchAll({
		type: "window",
		includeUncontrolled: true,
	});

	for (const client of windows) {
		client.postMessage({ type: "FASTCHAT_SYNC" });
	}

	await runBackgroundOutbox();
}

self.addEventListener("sync", (event: Event) => {
	const syncEvent = event as ExtendableEvent & { tag?: string };
	if (syncEvent.tag !== "fastchat-outbox") return;
	syncEvent.waitUntil(flushOutbox());
});

// Installed applications also get periodic wake-ups on browsers that support
// them; the event carries no data, it only runs the same flush.
self.addEventListener("periodicsync", (event: Event) => {
	const periodicEvent = event as ExtendableEvent & { tag?: string };
	if (periodicEvent.tag !== "fastchat-outbox") return;
	periodicEvent.waitUntil(flushOutbox());
});
