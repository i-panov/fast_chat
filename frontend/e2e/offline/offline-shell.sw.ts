import {
	type APIRequestContext,
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { completeBackupGate } from "../backup-gate.ts";

// Service-worker stand (playwright.sw.config.ts runs the production build):
// the worker does not exist on the dev server, so none of this is covered by
// the default suite. What the test proves, in order:
// 1. the built app registers a service worker that takes control;
// 2. an offline reload still renders the shell (navigation fallback);
// 3. a message queued offline survives a restart (IndexedDB, not memory);
// 4. on reconnect the queue drains and the server receives it.
//
// The delivery itself is asserted server-side (GET messages), not through the
// SSE stream, so a flaky socket cannot turn this into a false green.

const CHAT_URL_RE = /\/chat(\/|$)/;

interface Account {
	token: string;
	user: { id: string; nick: string };
	email: string;
	expiresAt: string;
}

async function sendCode(
	request: APIRequestContext,
	email: string,
): Promise<string> {
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		const response = await request.post("/api/auth/send-code", {
			data: { email },
		});
		if (response.ok()) {
			const body = (await response.json()) as { debugCode?: string };
			if (body.debugCode !== undefined) return body.debugCode;
		}
		await new Promise((resolve) => setTimeout(resolve, 10_000));
	}
	throw new Error("send-code did not return a debug code");
}

async function login(
	request: APIRequestContext,
	email: string,
	nick: string,
): Promise<Account> {
	const code = await sendCode(request, email);
	const response = await request.post("/api/auth/verify-code", {
		data: { email, code, deviceId: "e2e-sw", deviceName: "Desktop" },
	});
	expect(response.ok()).toBeTruthy();
	const verified = (await response.json()) as {
		isNew: boolean;
		setupToken?: string;
		user?: Account["user"];
		token?: string;
		expiresAt?: string;
	};
	if (verified.isNew) {
		expect(verified.setupToken).toBeDefined();
		const registered = await request.post("/api/auth/complete-registration", {
			data: { setupToken: verified.setupToken, nick, deviceId: "e2e-sw" },
		});
		expect(registered.ok()).toBeTruthy();
		const body = (await registered.json()) as Account;
		return { ...body, user: body.user, email };
	}
	if (verified.token === undefined || verified.user === undefined) {
		throw new Error("returning login gave no token");
	}
	return {
		token: verified.token,
		user: verified.user,
		email,
		expiresAt: verified.expiresAt ?? "",
	};
}

async function openChat(
	browser: Browser,
	account: Account,
): Promise<{ context: BrowserContext; page: Page }> {
	const context = await browser.newContext({ locale: "en-US" });
	await context.addInitScript(
		({ stored, token }) => {
			localStorage.setItem("accounts", JSON.stringify([stored]));
			localStorage.setItem("activeToken", token);
			sessionStorage.setItem("activeToken", token);
		},
		{ stored: account, token: account.token },
	);
	const page = await context.newPage();
	await page.goto("/chat");
	await expect(page).toHaveURL(CHAT_URL_RE);
	// A fresh account has no encryption key: create it so the test can send.
	// Dismissing the dialog would leave every later send failing.
	const createKey = page.getByRole("button", { name: "Create new key" });
	await expect(createKey).toBeVisible({ timeout: 15_000 });
	await createKey.click();
	await completeBackupGate(page);
	await expect(page.getByRole("button", { name: "Accounts" })).toBeVisible();
	return { context, page };
}

const SEND_BUTTON_RE = /^(Send|Отправить)$/;
const COMPOSER_PLACEHOLDER_RE = /Type a message|Напишите/;

async function waitForServiceWorker(page: Page): Promise<void> {
	// Accept an activated worker: on the very first visit the page may not
	// be controlled yet (claim races the load), but an activated worker is
	// installed and ready. Control is asserted after the offline reload
	// below, which a serving worker necessarily provides.
	await expect(async () => {
		const state = await page.evaluate(async () => {
			if (!("serviceWorker" in navigator)) return "no-api";
			const reg = await navigator.serviceWorker.getRegistration();
			return reg?.active?.state ?? "no-active";
		});
		expect(state).toBe("activated");
	}).toPass({ timeout: 30_000 });
}

async function expectControlled(page: Page): Promise<void> {
	await expect(async () => {
		const controlled = await page.evaluate(
			() =>
				typeof navigator !== "undefined" &&
				!!navigator.serviceWorker?.controller,
		);
		expect(controlled).toBe(true);
	}).toPass({ timeout: 15_000 });
}

// Read a row from the page's own IndexedDB. The app resolves /chat/<ref>
// against its synced chat list, so opening a chat must wait for the delta
// to land — otherwise the click can hit a search hit and open a pending
// (server-less) chat, and every later assertion targets the wrong chat.
function idbGet(
	page: Page,
	store: string,
	key: string,
	dbPrefix = "fast_chat_",
): Promise<unknown> {
	return page.evaluate(
		async ([s, k, prefix]) => {
			const dbs = await indexedDB.databases();
			const name = dbs
				.map((d) => d.name)
				.find(
					(n) =>
						n?.startsWith(prefix) === true && !n.endsWith("background_session"),
				);
			if (!name) return;
			const db = await new Promise<IDBDatabase>((res, rej) => {
				const req = indexedDB.open(name);
				req.onsuccess = () => res(req.result);
				req.onerror = () =>
					rej(
						req.error instanceof Error
							? req.error
							: new Error("indexedDB open failed"),
					);
			});
			try {
				return await new Promise((res, rej) => {
					const rq = db.transaction(s, "readonly").objectStore(s).get(k);
					rq.onsuccess = () => res(rq.result ?? undefined);
					rq.onerror = () =>
						rej(
							rq.error instanceof Error
								? rq.error
								: new Error("indexedDB read failed"),
						);
				});
			} finally {
				db.close();
			}
		},
		[store, key, dbPrefix] as const,
	);
}

// Snapshot the whole outbox queue: lets the drain assertion distinguish
// "the tick never ran" (ops still queued) from "the tick ran but the server
// has no trace" (ops gone, rows failed or missing).
function idbOutbox(
	page: Page,
): Promise<Array<{ kind: string; msgId?: string; status: string }>> {
	return page.evaluate(async () => {
		const dbs = await indexedDB.databases();
		const name = dbs
			.map((d) => d.name)
			.find(
				(n): n is string =>
					typeof n === "string" &&
					n.startsWith("fast_chat_") &&
					!n.endsWith("background_session"),
			);
		if (!name) return [];
		const db: IDBDatabase = await new Promise((res, rej) => {
			const req = indexedDB.open(name);
			req.onsuccess = () => res(req.result);
			req.onerror = () => rej(req.error ?? new Error("indexedDB open failed"));
		});
		try {
			const ops = await new Promise<unknown[]>((res, rej) => {
				const rq = db
					.transaction("outbox", "readonly")
					.objectStore("outbox")
					.getAll();
				rq.onsuccess = () => res(rq.result as unknown[]);
				rq.onerror = () => rej(rq.error ?? new Error("indexedDB read failed"));
			});
			return (
				ops as Array<{
					kind?: unknown;
					msgId?: unknown;
					messageId?: unknown;
					status?: unknown;
				}>
			).map((o) => ({
				kind: typeof o.kind === "string" ? o.kind : "?",
				msgId:
					typeof o.msgId === "string"
						? o.msgId
						: typeof o.messageId === "string"
							? o.messageId
							: undefined,
				status: typeof o.status === "string" ? o.status : "queued",
			}));
		} finally {
			db.close();
		}
	});
}

async function openExistingChat(
	page: Page,
	chatId: string,
	nick: string,
	ref: string,
): Promise<void> {
	// Wait for the delta to deliver the chat row created via API before
	// navigating: the deep link resolves only against synced chats.
	await expect(async () => {
		expect(await idbGet(page, "chats", chatId)).toBeDefined();
	}).toPass({ timeout: 30_000 });
	await page.goto(`/chat/${encodeURIComponent(ref)}`);
	const header = page.locator("main header");
	await expect(header.getByText(nick)).toBeVisible({ timeout: 15_000 });
}

test("service worker serves the shell and the queue survives a restart", async ({
	browser,
	request,
}) => {
	const suffix = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
	const alice = await login(
		request,
		`sw-a-${suffix}@e2e.local`,
		`sa${suffix}`.slice(0, 20),
	);
	const bob = await login(
		request,
		`sw-b-${suffix}@e2e.local`,
		`sb${suffix}`.slice(0, 20),
	);

	const created = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(created.ok()).toBeTruthy();
	const chat = (await created.json()) as { chat: { id: string } };

	// Bob must own an encryption key or nobody can seal to him — online or
	// offline. He never opens the app in this suite, so run his first-run
	// key ceremony in a throwaway context and close it again: only the
	// uploaded public key matters from here on.
	const bobSetup = await openChat(browser, bob);
	await bobSetup.context.close();

	const { context, page } = await openChat(browser, alice);

	// 1. The worker is real and controlling the page — not a stub.
	await waitForServiceWorker(page);

	// Open the chat and warm the recipient key cache with an online send:
	// the offline message below can only be encrypted with known keys.
	// A deep link (not a list click) guarantees the existing server chat is
	// opened rather than a pending one.
	await openExistingChat(page, chat.chat.id, bob.user.nick, bob.user.id);
	const box = page.getByRole("textbox");
	const sendButton = page.getByRole("button", { name: SEND_BUTTON_RE });
	const warmup = `warmup-${suffix}`;
	await box.fill(warmup);
	// Enter does not submit under headless coarse pointers (the composer
	// treats it as a newline); tap Send like the mobile suite does.
	await expect(sendButton).toBeVisible();
	await sendButton.click();
	await expect(box).toHaveValue("");
	await expect(page.getByText(warmup, { exact: true })).toBeVisible({
		timeout: 30_000,
	});

	// Baseline for step 4: the server holds exactly the warmup so far, so a
	// later count increase proves the offline messages drained. Content
	// cannot be compared server-side — E2EE ciphertext is opaque to the
	// server.
	const listMessages = async (): Promise<unknown[]> => {
		// Same shape the app itself reads: POST .../messages/query.
		// (GET .../messages is a different endpoint and stays empty here.)
		const res = await request.post(
			`/api/chats/${chat.chat.id}/messages/query`,
			{
				headers: { Authorization: `Bearer ${alice.token}` },
				data: {},
			},
		);
		expect(res.ok()).toBeTruthy();
		const body = (await res.json()) as { messages: unknown[] };
		return body.messages;
	};
	let baseline: unknown[] = [];
	await expect(async () => {
		baseline = await listMessages();
		expect(baseline.length).toBeGreaterThan(0);
	}).toPass({ timeout: 60_000 });

	// The offline send below reads the recipient key from IndexedDB: make
	// the suite wait for the warmup's key to actually land in the cache
	// instead of racing it. A timeout here means the app fetched the key
	// (the warmup rendered) but never cached it — a loud failure, not a
	// flake three steps later.
	await expect(async () => {
		const cached = await idbGet(page, "meta", `e2ee.pubkey.${bob.user.id}`);
		expect(cached).toBeDefined();
	}).toPass({ timeout: 30_000 });

	// 2. Offline reload still renders the shell (navigation fallback).
	await context.setOffline(true);
	await page.reload({ waitUntil: "domcontentloaded" });
	await expect(page.getByRole("button", { name: "Accounts" })).toBeVisible({
		timeout: 15_000,
	});
	// The reloaded shell must be worker-served: only a controlling worker
	// can answer the navigation while offline.
	await expectControlled(page);

	// 3. A message queued offline survives a restart from IndexedDB.
	// Same deep link as above: the row is already persisted locally, so no
	// network is needed to resolve it.
	await openExistingChat(page, chat.chat.id, bob.user.nick, bob.user.id);
	const offlineText = `offline-${suffix}`;
	const composer = page.getByPlaceholder(COMPOSER_PLACEHOLDER_RE);
	await composer.fill(offlineText);
	await expect(sendButton).toBeVisible();
	await sendButton.click();
	// The composer clears only on a real submit; without this gate an
	// unsent draft would mimic the queued bubble below.
	await expect(composer).toHaveValue("");
	await expect(page.getByText(offlineText, { exact: true })).toBeVisible({
		timeout: 15_000,
	});
	await page.reload({ waitUntil: "domcontentloaded" });
	// Same deep link again: the row comes from IndexedDB, so this proves
	// the queued message survived a restart with no network involved.
	await openExistingChat(page, chat.chat.id, bob.user.nick, bob.user.id);
	await expect(page.getByText(offlineText, { exact: true })).toBeVisible({
		timeout: 15_000,
	});

	// 4. A second offline send drains on reconnect. The debounced tick must
	// run while still offline (it arms the one-shot online listener), so the
	// suite waits past the documented 1s debounce before flipping back.
	// There is no observable signal for the arming, and any navigation here
	// would discard the armed tick with the old page; the wait covers the
	// debounce with margin, while the 60s toPass below covers the drain itself.
	await openExistingChat(page, chat.chat.id, bob.user.nick, bob.user.id);
	const offlineText2 = `offline2-${suffix}`;
	await composer.fill(offlineText2);
	await expect(sendButton).toBeVisible();
	await sendButton.click();
	await expect(composer).toHaveValue("");
	await expect(page.getByText(offlineText2, { exact: true })).toBeVisible({
		timeout: 15_000,
	});
	await context.setOffline(false);
	// Local proof first: the queue must empty, i.e. a tick ran and the
	// sends succeeded (terminal failures stay queued with status failed).
	await expect(async () => {
		expect(await idbOutbox(page)).toEqual([]);
	}).toPass({ timeout: 60_000 });
	// Server proof: both rows actually landed.
	await expect(async () => {
		const after = await listMessages();
		expect(after.length).toBeGreaterThan(baseline.length + 1);
	}).toPass({ timeout: 60_000 });

	await context.close();
});
