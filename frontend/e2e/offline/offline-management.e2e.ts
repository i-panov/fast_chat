import {
	type APIRequestContext,
	type Browser,
	type BrowserContext,
	expect,
	type Locator,
	type Page,
	test,
} from "@playwright/test";

// Offline chat management (B1): renames, thread creates, chat pins and
// group creates made while offline must converge through the outbox and the
// honest-UX intents — not through the live event stream. Every test blocks
// /api/events while offline, so any convergence below must come from the
// sync tick (intent replay + outbox drain + delta pull).

const CHAT_URL_RE = /\/chat/;
const KEY_DIALOG_RE = /Create a new key\?|Key backup/;
const PINNED_ROW_RE = /Pinned/;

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
	await expect(page.getByRole("button", { name: "Accounts" })).toBeVisible();
	await dismissOverlays(page);
	return { context, page };
}

// dismissOverlays closes the first-run key/backup dialogs. They render a
// modal overlay that blocks pointer events, so every click below needs them
// gone. The key check runs async after load and can re-fire on reconnect, so
// the dialog can appear at any time — callers use resilientClick, which
// dismisses before every attempt. The match is scoped to the key dialogs so
// an actually-open settings modal is never closed by accident.
async function dismissOverlays(page: Page): Promise<void> {
	const dialog = page.getByRole("dialog", {
		name: KEY_DIALOG_RE,
	});
	for (let attempt = 0; attempt < 3; attempt += 1) {
		if (
			!(await dialog
				.first()
				.isVisible()
				.catch(() => false))
		)
			return;
		const close = dialog.first().getByRole("button", { name: "Close" });
		if (await close.isVisible().catch(() => false)) {
			await close.click().catch(() => undefined);
		} else {
			return;
		}
		await dialog
			.first()
			.waitFor({ state: "hidden", timeout: 5_000 })
			.catch(() => undefined);
	}
}

// resilientClick dismisses the key overlays before every attempt: they can
// pop up between load and the click (async key check) or on reconnect.
async function resilientClick(
	page: Page,
	target: Locator,
	rightClick = false,
): Promise<void> {
	const deadline = Date.now() + 30_000;
	for (;;) {
		await dismissOverlays(page);
		try {
			if (rightClick) {
				await target.click({ button: "right", timeout: 3_000 });
			} else {
				await target.click({ timeout: 3_000 });
			}
			return;
		} catch {
			if (Date.now() > deadline) {
				throw new Error("resilient click timed out");
			}
		}
	}
}

// blockEvents cuts the live event stream: from here on any convergence must
// come from the sync delta, not the socket.
async function blockEvents(page: Page): Promise<void> {
	await page.route("**/api/events*", (route) => route.abort());
}

async function serverChatName(
	request: APIRequestContext,
	token: string,
	chatId: string,
): Promise<string | null> {
	const res = await request.get(`/api/chats/${chatId}`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	if (!res.ok()) return null;
	const body = (await res.json()) as { chat: { name: string } };
	return body.chat.name;
}

async function serverChatPinnedAt(
	request: APIRequestContext,
	token: string,
	chatId: string,
): Promise<string | null> {
	const res = await request.get(`/api/chats/${chatId}`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	if (!res.ok()) return null;
	const body = (await res.json()) as { chat: { pinnedAt?: string } };
	return body.chat.pinnedAt ?? null;
}

async function serverThreads(
	request: APIRequestContext,
	token: string,
	chatId: string,
): Promise<{ parentMessageId: string }[]> {
	const res = await request.get(`/api/chats/${chatId}/threads`, {
		headers: { Authorization: `Bearer ${token}` },
	});
	if (!res.ok()) return [];
	const body = (await res.json()) as {
		threads: { parentMessageId: string }[];
	};
	return body.threads;
}

async function pollFor(
	condition: () => Promise<boolean>,
	timeoutMs = 20_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (await condition()) return;
		if (Date.now() > deadline) {
			throw new Error("polling timed out waiting for server convergence");
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
}

async function createGroup(
	request: APIRequestContext,
	token: string,
	name: string,
	memberIds: string[],
): Promise<string> {
	const res = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${token}` },
		data: { type: "group", name, memberIds },
	});
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as { chat: { id: string } };
	return body.chat.id;
}

test("offline group rename converges through the outbox", async ({
	browser,
	request,
}) => {
	const suffix = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
	const alice = await login(
		request,
		`mgmt-a-${suffix}@e2e.local`,
		`ma${suffix}`.slice(0, 20),
		"e2e-mgmt-a",
		"Desktop",
	);
	const bob = await login(
		request,
		`mgmt-b-${suffix}@e2e.local`,
		`mb${suffix}`.slice(0, 20),
		"e2e-mgmt-b",
		"Phone",
	);
	const groupName = `g-${suffix}`;
	const chatId = await createGroup(request, alice.token, groupName, [
		bob.user.id,
	]);

	const { context, page } = await openChat(browser, alice);
	await resilientClick(page, page.locator(`[data-chat-id="${chatId}"]`));
	await expect(page.locator("main header").getByText(groupName)).toBeVisible();
	await blockEvents(page);

	// Open the settings while online so the modal has data, then rename
	// while offline: the rename waits in the outbox, not in a failed toast.
	await resilientClick(page, page.getByRole("button", { name: "Settings" }));
	await expect(page.getByRole("button", { name: "Rename" })).toBeVisible({
		timeout: 10_000,
	});
	await context.setOffline(true);
	await resilientClick(page, page.getByRole("button", { name: "Rename" }));
	await page.getByLabel("Group name").fill(`renamed-${suffix}`);
	await resilientClick(page, page.getByRole("button", { name: "Save" }));
	await expect(page.getByText(`renamed-${suffix}`).first()).toBeVisible();

	await context.setOffline(false);
	await pollFor(
		async () =>
			(await serverChatName(request, alice.token, chatId)) ===
			`renamed-${suffix}`,
	);
	await context.close();
});

test("offline thread create converges through the outbox", async ({
	browser,
	request,
}) => {
	const suffix = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
	const alice = await login(
		request,
		`th-a-${suffix}@e2e.local`,
		`ta${suffix}`.slice(0, 20),
		"e2e-th-a",
		"Desktop",
	);
	const bob = await login(
		request,
		`th-b-${suffix}@e2e.local`,
		`tb${suffix}`.slice(0, 20),
		"e2e-th-b",
		"Phone",
	);
	const chatId = await createGroup(request, alice.token, `t-${suffix}`, [
		bob.user.id,
	]);
	const messageId = crypto.randomUUID();
	const text = `thread-parent-${suffix}`;
	const sent = await request.post(`/api/chats/${chatId}/messages`, {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { id: messageId, text },
	});
	expect(sent.ok()).toBeTruthy();

	const { context, page } = await openChat(browser, alice);
	// The sidebar preview contains the same text as a substring: scope to
	// the message list with an exact match, or the click lands on the chat
	// row and opens its context menu instead of the bubble's.
	const parentText = page.locator("main").getByText(text, { exact: true });
	await resilientClick(page, page.locator(`[data-chat-id="${chatId}"]`));
	await expect(parentText).toBeVisible({ timeout: 15_000 });
	await blockEvents(page);
	await dismissOverlays(page);
	await context.setOffline(true);

	// The thread id is the parent message id, so the optimistic row the
	// offline tap creates is exactly what the replay adopts.
	await resilientClick(page, parentText, true);
	await resilientClick(
		page,
		page.getByRole("menuitem", { name: "Create thread" }),
	);
	await expect(
		page.locator("main").getByText("Reply", { exact: true }),
	).toBeVisible();

	await context.setOffline(false);
	await pollFor(async () =>
		(await serverThreads(request, alice.token, chatId)).some(
			(t) => t.parentMessageId === messageId,
		),
	);
	await context.close();
});

test("offline chat pin converges through the outbox", async ({
	browser,
	request,
}) => {
	const suffix = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
	const alice = await login(
		request,
		`pin-a-${suffix}@e2e.local`,
		`pa${suffix}`.slice(0, 20),
		"e2e-pin-a",
		"Desktop",
	);
	const bob = await login(
		request,
		`pin-b-${suffix}@e2e.local`,
		`pb${suffix}`.slice(0, 20),
		"e2e-pin-b",
		"Phone",
	);
	const chatId = await createGroup(request, alice.token, `p-${suffix}`, [
		bob.user.id,
	]);

	const { context, page } = await openChat(browser, alice);
	await expect(page.locator(`[data-chat-id="${chatId}"]`)).toBeVisible({
		timeout: 15_000,
	});
	await blockEvents(page);
	await dismissOverlays(page);
	await context.setOffline(true);

	await resilientClick(page, page.locator(`[data-chat-id="${chatId}"]`), true);
	await resilientClick(page, page.getByRole("menuitem", { name: "Pin" }));
	// The optimistic row jumps at once, before any server round-trip. The
	// badge is an icon, so the row's accessible name carries the state.
	await expect(page.getByRole("button", { name: PINNED_ROW_RE })).toBeVisible();

	await context.setOffline(false);
	await pollFor(
		async () =>
			(await serverChatPinnedAt(request, alice.token, chatId)) !== null,
	);
	await context.close();
});

test("offline group create waits as an intent and replays on reconnect", async ({
	browser,
	request,
}) => {
	const suffix = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
	const alice = await login(
		request,
		`gc-a-${suffix}@e2e.local`,
		`ga${suffix}`.slice(0, 20),
		"e2e-gc-a",
		"Desktop",
	);

	const { context, page } = await openChat(browser, alice);
	await blockEvents(page);
	await context.setOffline(true);

	// createChat has no local key to reconcile, so the action is disabled
	// honestly: the intent waits and the composer state is untouched.
	const groupName = `intent-group-${suffix}`;
	await resilientClick(
		page,
		page.getByRole("button", { name: "Create group" }),
	);
	await page.getByLabel("Group name").fill(groupName);
	await resilientClick(
		page,
		page.getByRole("dialog").getByRole("button", { name: "Create group" }),
	);
	await expect(
		page.getByText("It will run when you are back online"),
	).toBeVisible();

	await context.setOffline(false);
	// The intent replays at the head of the next sync tick: the row appears
	// without any event-stream delivery.
	await expect(page.getByText(groupName).first()).toBeVisible({
		timeout: 20_000,
	});
	await pollFor(async () => {
		const res = await request.get("/api/chats", {
			headers: { Authorization: `Bearer ${alice.token}` },
		});
		if (!res.ok()) return false;
		const body = (await res.json()) as { chats: { name: string }[] };
		return body.chats.some((c) => c.name === groupName);
	});
	await context.close();
});
