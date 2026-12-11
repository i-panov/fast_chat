import {
	type APIRequestContext,
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";

// Calls need live signaling: with the network gone the call buttons must say
// so instead of starting a handshake that can never complete. The guard lives
// in two layers — disabled buttons in ChatHeaderSlot (what the user sees) and
// a toast + early return in the request handlers (what code paths hit) — this
// test pins the visible one: offline the Call button is disabled with the
// offline label, online it becomes callable again.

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
		data: { email, code, deviceId: "e2e-calls", deviceName: "Desktop" },
	});
	expect(response.ok()).toBeTruthy();
	const verified = (await response.json()) as {
		isNew: boolean;
		setupToken?: string;
		user?: Account["user"];
		token?: string;
		expiresAt?: string;
		sessionId?: string;
		deviceId?: string;
	};

	if (verified.isNew) {
		expect(verified.setupToken).toBeDefined();
		const registered = await request.post("/api/auth/complete-registration", {
			data: { setupToken: verified.setupToken, nick, deviceId: "e2e-calls" },
		});
		expect(registered.ok()).toBeTruthy();
		const body = (await registered.json()) as Account & {
			sessionId?: string;
			deviceId?: string;
		};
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

const CALL_BUTTON_RE = /Call|internet/i;
const INTERNET_RE = /internet/i;

test("call button disables offline and re-enables online", async ({
	browser,
	request,
}) => {
	const suffix = `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
	const alice = await login(
		request,
		`calls-a-${suffix}@e2e.local`,
		`ca${suffix}`.slice(0, 20),
	);
	const bob = await login(
		request,
		`calls-b-${suffix}@e2e.local`,
		`cb${suffix}`.slice(0, 20),
	);

	const created = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(created.ok()).toBeTruthy();

	const { context, page } = await openChat(browser, alice);
	await page.getByText(bob.user.nick).click();
	const header = page.locator("main header");
	await expect(header.getByText(bob.user.nick)).toBeVisible();
	// The accessible name carries the state: "Call" when callable, the
	// offline explanation when disabled.
	const callButton = header.getByRole("button", { name: CALL_BUTTON_RE });
	await expect(callButton).toHaveAccessibleName("Call");
	await expect(callButton).toBeEnabled();

	await context.setOffline(true);
	await expect(callButton).toBeDisabled();
	await expect(callButton).toHaveAccessibleName(INTERNET_RE);

	await context.setOffline(false);
	await expect(callButton).toHaveAccessibleName("Call");
	await expect(callButton).toBeEnabled({ timeout: 10_000 });

	await context.close();
});
