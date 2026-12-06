import {
	type APIRequestContext,
	type APIResponse,
	type Browser,
	type BrowserContext,
	expect,
	type Page,
	test,
} from "@playwright/test";

// End-to-end coverage of group calls on a real LiveKit SFU. The suite needs a
// server that sends webhooks to the backend: without them the participant
// counter and the "call ended" card never update. Start the SFU from this
// directory and run the opt-in config:
//
//   docker compose -f e2e/group-calls.compose.yml up -d
//   npx playwright test --config=playwright.groupcalls.config.ts
//   docker compose -f e2e/group-calls.compose.yml down
//
// A missing SFU fails the suite with a message naming the prerequisite; it is
// never skipped. The regular `make frontend:e2e` does not run this file.

const SFU_HTTP_URL = "http://127.0.0.1:7880";
const BACKUP_PASSWORD = "e2e-group-call-password";
const PASSWORD_LABEL = "Recovery password";
const PASSWORD_CONFIRM_LABEL = "Confirm password";
const CHAT_URL_RE = /\/group\//;
const DURATION_RE = /Duration \d+:\d\d/;

interface PublicUser {
	id: string;
	nick: string;
	username?: string;
}

interface Account {
	token: string;
	user: PublicUser;
	email: string;
	expiresAt: string;
	sessionId: string;
	deviceId: string;
}

interface Verified {
	isNew: boolean;
	setupToken?: string;
	user?: PublicUser;
	token?: string;
	expiresAt?: string;
	sessionId?: string;
	deviceId?: string;
}

interface Registered {
	token: string;
	expiresAt: string;
	user: PublicUser;
	sessionId?: string;
	deviceId?: string;
}

interface Chat {
	id: string;
	type: string;
	name?: string;
	members: Array<{ id: string }>;
}

interface Session {
	context: BrowserContext;
	page: Page;
	logs: string[];
}

function uniqueSuffix(): string {
	return `${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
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

// Registration goes through the public API: the UI path for a brand-new
// account is covered by the existing suite, this one needs two independent
// sessions more than a repeated sign-up walkthrough.
async function register(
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
			token: body.token,
			user: body.user,
			email,
			expiresAt: body.expiresAt,
			sessionId: body.sessionId ?? "",
			deviceId: body.deviceId ?? deviceId,
		};
	}

	expect(verified.token).toBeDefined();
	expect(verified.user).toBeDefined();
	return {
		token: verified.token as string,
		user: verified.user as PublicUser,
		email,
		expiresAt: verified.expiresAt as string,
		sessionId: verified.sessionId ?? "",
		deviceId: verified.deviceId ?? deviceId,
	};
}

function createAccount(
	request: APIRequestContext,
	prefix: string,
): Promise<Account> {
	const suffix = uniqueSuffix();
	return register(
		request,
		`${prefix}-${suffix}@e2e.local`,
		`${prefix}${suffix}`.slice(0, 20),
		`e2e-${prefix}-${suffix}`.slice(0, 64),
		"Playwright",
	);
}

function bearer(account: Account): { Authorization: string } {
	return { Authorization: `Bearer ${account.token}` };
}

async function createGroup(
	request: APIRequestContext,
	owner: Account,
	name: string,
	memberIDs: string[],
): Promise<Chat> {
	const response = await request.post("/api/chats", {
		headers: bearer(owner),
		data: { type: "group", name, memberIDs },
	});
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as { chat: Chat };
	return body.chat;
}

// openSession seeds the account into storage exactly like a logged-in browser
// and lands on the requested chat. The app still creates the E2EE key pair the
// first time an account is used; enableEncryption walks that flow, because a
// group call cannot publish a key without it.
async function openSession(
	browser: Browser,
	account: Account,
	path: string,
): Promise<Session> {
	const context = await browser.newContext({ locale: "en-US" });
	await context.addInitScript(
		({ stored, token }) => {
			// The script also runs in child frames and workers, where storage
			// may be unavailable.
			try {
				if (window.top !== window || !location.protocol.startsWith("http")) {
					return;
				}
				localStorage.setItem("accounts", JSON.stringify([stored]));
				localStorage.setItem("activeToken", token);
				sessionStorage.setItem("activeToken", token);
			} catch {
				// Document without storage access: the main frame does the work.
			}
		},
		{ stored: account, token: account.token },
	);
	const page = await context.newPage();
	const logs: string[] = [];
	page.on("console", (message) => {
		logs.push(`${message.type()}: ${message.text()}`);
	});
	page.on("pageerror", (error) => {
		logs.push(`pageerror: ${error.message}`);
	});
	await page.goto(path);
	await expect(page.getByRole("button", { name: "Accounts" })).toBeVisible();
	return { context, page, logs };
}

// enableEncryption creates the account master key and its server backup. The
// backup is not required for a call, but the gate is modal: saving it once is
// the shortest path to an unobstructed page and also matches how a real user
// completes first-run setup.
async function enableEncryption(page: Page): Promise<void> {
	const createKey = page.getByRole("button", { name: "Create new key" });
	await expect(createKey).toBeVisible();
	await createKey.click();

	const password = page.getByLabel(PASSWORD_LABEL, { exact: true });
	await expect(password).toBeVisible({ timeout: 30_000 });
	// The modal loads the backup state after opening and can reset both inputs
	// while it resolves; a single fill is racy under StrictMode's double
	// effects. Retry until the save button accepts the values.
	await expect(page.getByText("Important", { exact: true })).toBeVisible();
	const confirm = page.getByLabel(PASSWORD_CONFIRM_LABEL, { exact: true });
	const save = page.getByRole("button", { name: "Enable backup" });
	await expect(async () => {
		await password.fill(BACKUP_PASSWORD);
		await confirm.fill(BACKUP_PASSWORD);
		await expect(save).toBeEnabled({ timeout: 1_000 });
	}).toPass({ timeout: 20_000 });
	await save.click();

	const close = page.getByRole("button", { name: "Close", exact: true });
	await expect(close).toBeVisible();
	await close.click();
	await expect(close).toBeHidden();
}

// waitForLocalVideo opens the overlay through the real LiveKit client. The
// product currently races two group_call_* updates during the join: both
// publishNextKey calls read the same key version, the loser gets 409, and
// useGroupCall.leave() tears the room down. Report that cause instead of a
// bare "element not found" so the failure names the blocker.
async function expectVideoPlaying(page: Page, testId: string): Promise<void> {
	const video = page.getByTestId(testId).first();
	await expect
		.poll(
			async () =>
				video.evaluate((element) => (element as HTMLVideoElement).videoWidth),
			{ timeout: 15_000, message: `${testId} has decoded frames` },
		)
		.toBeGreaterThan(0);
	await expect(video).toHaveAttribute("data-encrypted", "true");
}

async function waitForLocalVideo(session: Session): Promise<void> {
	try {
		const local = session.page.getByTestId("local-video");
		await expect(local).toBeVisible({ timeout: 20_000 });
		await expectVideoPlaying(session.page, "local-video");
	} catch (error) {
		const rekey = session.logs.find((line) =>
			line.includes("group call rekey failed"),
		);
		const disconnected = session.logs.find((line) =>
			line.includes("group call join failed"),
		);
		if (rekey !== undefined && disconnected !== undefined) {
			throw new Error(
				`The call client aborted the join during a key rekey race: ${rekey} then ${disconnected}. Two group_call_* SSE events start publishNextKey concurrently while the room is joining; the 409 loser calls leave() and disconnects the room. This is a product race in useGroupCall.handleCallUpdate, not a missing SFU.`,
				{ cause: error },
			);
		}
		throw error;
	}
}

async function waitForPublicKey(
	request: APIRequestContext,
	viewer: Account,
	userId: string,
): Promise<void> {
	await expect
		.poll(
			async () => {
				const response = await request.get(
					`/api/users/${encodeURIComponent(userId)}/public-key`,
					{ headers: bearer(viewer) },
				);
				if (!response.ok()) return "";
				const body = (await response.json()) as { publicKey?: string };
				return body.publicKey ?? "";
			},
			{ timeout: 20_000, message: `public key of ${userId} is uploaded` },
		)
		.not.toBe("");
}

async function openGroup(page: Page, chat: Chat): Promise<void> {
	await page.goto(`/group/${chat.id}`);
	await expect(page).toHaveURL(CHAT_URL_RE);
}

function header(page: Page) {
	return page.locator("main header");
}

// The SFU answers 406 for a short while after the container starts, before
// its HTTP endpoint becomes ready. Poll instead of failing on the first probe.
test.beforeAll(async ({ request }) => {
	let response: APIResponse | undefined;
	let reason: unknown;
	for (let attempt = 1; attempt <= 30; attempt += 1) {
		try {
			response = await request.get(SFU_HTTP_URL, { timeout: 5_000 });
			if (response.ok()) return;
		} catch (error) {
			reason = error;
		}
		await new Promise((resolve) => setTimeout(resolve, 1_000));
	}
	if (response === undefined) {
		throw new Error(
			`LiveKit SFU is not reachable at ${SFU_HTTP_URL}. Start it with "docker compose -f e2e/group-calls.compose.yml up -d" from frontend/ before running playwright.groupcalls.config.ts.`,
			{ cause: reason },
		);
	}
	throw new Error(
		`LiveKit SFU at ${SFU_HTTP_URL} answered ${response.status()}; the group-call suite needs a running dev server (e2e/group-calls.compose.yml).`,
	);
});

test("two members join, one leaves, and the last leave ends the card", async ({
	browser,
	request,
}) => {
	const alice = await createAccount(request, "gca");
	const bob = await createAccount(request, "gcb");
	const group = await createGroup(
		request,
		alice,
		`Group call ${uniqueSuffix()}`,
		[bob.user.id],
	);

	const aliceSession = await openSession(browser, alice, "/chat");
	const bobSession = await openSession(browser, bob, "/chat");
	try {
		await enableEncryption(aliceSession.page);
		await enableEncryption(bobSession.page);
		await waitForPublicKey(request, alice, alice.user.id);
		await waitForPublicKey(request, alice, bob.user.id);

		await openGroup(aliceSession.page, group);
		await openGroup(bobSession.page, group);
		await expect(header(aliceSession.page)).toContainText(group.name ?? "");

		// The header button is the start path for a call with no card yet; it
		// also proves the local-only guard allows this group.
		const start = header(aliceSession.page).getByRole("button", {
			name: "Join",
		});
		await expect(start).toBeEnabled();
		await start.click();

		await waitForLocalVideo(aliceSession);
		await expect(
			aliceSession.page.getByText("E2EE", { exact: true }),
		).toBeVisible();

		// Bob gets the card over SSE without a reload and joins from it.
		const bobCard = bobSession.page.getByTestId("group-call-card");
		await expect(bobCard).toBeVisible();
		await bobCard.getByRole("button", { name: "Join" }).click();

		await waitForLocalVideo(bobSession);
		await expect(
			bobSession.page.getByText("E2EE", { exact: true }),
		).toBeVisible();
		await expect(aliceSession.page.getByTestId("remote-video")).toHaveCount(1);
		await expect(bobSession.page.getByTestId("remote-video")).toHaveCount(1);
		await expectVideoPlaying(aliceSession.page, "remote-video");
		await expectVideoPlaying(bobSession.page, "remote-video");

		// Bob leaves; the overlay is driven by the LiveKit participant list and
		// the card by the participant_left webhook.
		await bobSession.page.getByRole("button", { name: "Leave call" }).click();
		await expect(bobSession.page.getByTestId("local-video")).toBeHidden();
		await expect(
			aliceSession.page.getByText("1 in call", { exact: true }).first(),
		).toBeVisible();
		await expect(
			aliceSession.page
				.getByTestId("group-call-card")
				.getByText("1 in call", { exact: true }),
		).toBeVisible();

		// Alice is the last participant. The server ends the call on the
		// participant_left webhook and closes the empty room; room_finished is
		// only the fallback. The card shows the ended state with a non-zero
		// duration.
		await aliceSession.page.getByRole("button", { name: "Leave call" }).click();
		await expect(aliceSession.page.getByTestId("local-video")).toBeHidden();

		for (const page of [aliceSession.page, bobSession.page]) {
			const card = page.getByTestId("group-call-card");
			await expect(card.getByText("Group call ended")).toBeVisible({
				timeout: 30_000,
			});
			await expect(card.getByText(DURATION_RE)).toBeVisible();
		}
	} finally {
		await test.info().attach("alice-console", {
			body: aliceSession.logs.join("\n"),
			contentType: "text/plain",
		});
		await test.info().attach("bob-console", {
			body: bobSession.logs.join("\n"),
			contentType: "text/plain",
		});
		await aliceSession.context.close();
		await bobSession.context.close();
	}
});

test("a group with a remote member keeps the call button enabled", async ({
	browser,
	request,
}) => {
	const owner = await createAccount(request, "gcr");
	const group = await createGroup(
		request,
		owner,
		`Remote group ${uniqueSuffix()}`,
		["user:other.test"],
	);

	const session = await openSession(browser, owner, "/chat");
	try {
		await enableEncryption(session.page);
		await openGroup(session.page, group);

		// A remote member no longer blocks the call: the owner's server hosts
		// the room and remote members join through their own server.
		const button = header(session.page).getByRole("button", {
			name: "Join",
		});
		await expect(button).toBeVisible();
		await expect(button).toBeEnabled();
	} finally {
		await session.context.close();
	}
});

test("a browser without encoded transforms refuses to join", async ({
	browser,
	request,
}) => {
	const owner = await createAccount(request, "gcs");
	const other = await createAccount(request, "gcs2");
	const group = await createGroup(
		request,
		owner,
		`Unsupported group ${uniqueSuffix()}`,
		[other.user.id],
	);

	const session = await openSession(browser, owner, "/chat");
	try {
		await enableEncryption(session.page);
		// `isE2EESupported` accepts either path: a script transform or the
		// legacy encoded streams. Remove both so every Chromium version takes
		// the unsupported branch.
		await session.context.addInitScript(() => {
			Object.defineProperty(window, "RTCRtpScriptTransform", {
				value: undefined,
				configurable: true,
			});
			if (typeof RTCRtpSender !== "undefined") {
				Object.defineProperty(RTCRtpSender.prototype, "createEncodedStreams", {
					value: undefined,
					configurable: true,
				});
			}
		});
		await session.page.reload();
		await expect(
			session.page.getByRole("button", { name: "Accounts" }),
		).toBeVisible();
		await openGroup(session.page, group);

		// The capability gate disables the action before any click: joining
		// would have to hand a plaintext track to the SFU. The banner explains
		// why instead of leaving a dead button.
		const join = header(session.page).getByRole("button", {
			name: "This browser cannot encrypt a group call",
		});
		await expect(join).toBeVisible();
		await expect(join).toBeDisabled();
		await expect(
			session.page
				.getByRole("alert")
				.filter({ hasText: "This browser cannot encrypt a group call" }),
		).toBeVisible();
		await expect(session.page.getByTestId("local-video")).toHaveCount(0);

		// The rejection happens before the backend call: no call was created.
		const call = await request.get(`/api/chats/${group.id}/group-call`, {
			headers: bearer(owner),
		});
		expect(call.ok()).toBeTruthy();
		const body = (await call.json()) as { call?: { id: string } };
		expect(body.call).toBeUndefined();
	} finally {
		await session.context.close();
	}
});
