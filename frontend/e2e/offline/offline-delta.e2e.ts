import {
	type APIRequestContext,
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";

// Offline delta convergence: reactions and read receipts missed while
// offline must catch up through GET /api/sync, not through the live event
// stream. User A goes offline, user B reacts to and reads A's message, then
// A comes back online with /api/events blocked: the reaction count and the
// read indicator must still converge, proving the data came from the delta
// (reactionUpdates/readUpdates) rather than the socket.

const CHAT_URL_RE = /\/chat/;

interface Account {
	token: string;
	user: { id: string; nick: string; online?: boolean };
	email: string;
	expiresAt: string;
	sessionId: string;
	deviceId: string;
}

interface Verified {
	isNew: boolean;
	setupToken?: string;
	user?: Account["user"];
	token?: string;
	expiresAt?: string;
	sessionId?: string;
	deviceId?: string;
}

interface Registered {
	token: string;
	expiresAt: string;
	user: Account["user"];
	sessionId?: string;
	deviceId?: string;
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
	deviceId: string,
	deviceName: string,
): Promise<Account> {
	const code = await sendCode(request, email);
	const response = await request.post("/api/auth/verify-code", {
		data: { email, code, deviceId, deviceName },
	});
	expect(response.ok()).toBeTruthy();
	const verified = (await response.json()) as Verified;

	if (verified.isNew) {
		expect(verified.setupToken).toBeDefined();
		const registered = await request.post("/api/auth/complete-registration", {
			data: {
				setupToken: verified.setupToken,
				nick,
				deviceId,
				deviceName,
			},
		});
		expect(registered.ok()).toBeTruthy();
		const body = (await registered.json()) as Registered;
		return {
			...body,
			user: body.user,
			email,
			sessionId: body.sessionId ?? "",
			deviceId: body.deviceId ?? deviceId,
		};
	}

	expect(verified.token).toBeTruthy();
	expect(verified.user).toBeDefined();
	return {
		user: verified.user as Account["user"],
		token: verified.token as string,
		expiresAt: verified.expiresAt as string,
		email,
		sessionId: verified.sessionId ?? "",
		deviceId: verified.deviceId ?? deviceId,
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
	// With no key backup the guard opens on a fresh account; it is covered
	// by its own suite, so the test dismisses it here.
	const close = page.getByRole("button", { name: "Close" });
	await expect(close)
		.toBeVisible({ timeout: 10_000 })
		.catch(() => undefined);
	if (await close.isVisible().catch(() => false)) {
		await close.click();
	}
	await expect(page.getByRole("button", { name: "Accounts" })).toBeVisible();
	return { context, page };
}

test("offline reactions and reads converge through the sync delta", async ({
	browser,
	request,
}) => {
	const suffix = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
	const alice = await login(
		request,
		`delta-a-${suffix}@e2e.local`,
		`da${suffix}`.slice(0, 20),
		"e2e-delta-a",
		"Desktop",
	);
	const bob = await login(
		request,
		`delta-b-${suffix}@e2e.local`,
		`db${suffix}`.slice(0, 20),
		"e2e-delta-b",
		"Phone",
	);

	const created = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(created.ok()).toBeTruthy();
	const chat = (await created.json()) as { chat: { id: string } };

	const messageId = crypto.randomUUID();
	const text = `delta-message-${suffix}`;
	const sent = await request.post(`/api/chats/${chat.chat.id}/messages`, {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { id: messageId, text },
	});
	expect(sent.ok()).toBeTruthy();

	const { context, page } = await openChat(browser, alice);

	// Alice's page has synced the chat; open it and let it settle so the
	// message below is the only thing that may still change.
	await page.getByText(bob.user.nick).click();
	const header = page.locator("main header");
	await expect(header.getByText(bob.user.nick)).toBeVisible();
	await expect(page.getByText(text)).toBeVisible({ timeout: 10_000 });
	// No reaction and no read receipt yet.
	await expect(page.getByRole("button", { name: "👍 1" })).toHaveCount(0);
	await expect(page.locator(".message-status-read")).toHaveCount(0);

	// From here on no server-sent event may reach the page: any convergence
	// below must come from GET /api/sync deltas, not the socket. Aborting
	// keeps EventSource reconnecting without ever delivering a payload.
	let sseDelivered = false;
	page.on("response", (response) => {
		if (response.url().includes("/api/events") && response.status() === 200) {
			sseDelivered = true;
		}
	});
	await page.route("**/api/events*", (route) => route.abort());

	// Alice goes offline: reactions and reads now only accumulate server-side.
	await context.setOffline(true);

	const reacted = await request.post(
		`/api/chats/${chat.chat.id}/messages/${messageId}/reactions`,
		{
			headers: { Authorization: `Bearer ${bob.token}` },
			data: { emoji: "👍" },
		},
	);
	expect(reacted.ok()).toBeTruthy();

	const read = await request.post("/api/messages/read", {
		headers: { Authorization: `Bearer ${bob.token}` },
		data: { chatId: chat.chat.id, messageIDs: [messageId] },
	});
	expect(read.ok()).toBeTruthy();

	// Back online: the next sync tick must carry the missed aggregate and
	// receipt even though the event stream stayed silent the whole time.
	await context.setOffline(false);

	await expect(page.getByRole("button", { name: "👍 1" })).toBeVisible({
		timeout: 15_000,
	});
	await expect(page.locator(".message-status-read")).toBeVisible({
		timeout: 15_000,
	});
	expect(sseDelivered).toBe(false);

	await context.close();
});
