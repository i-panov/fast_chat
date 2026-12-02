import {
	type APIRequestContext,
	type Browser,
	expect,
	type Page,
	test,
} from "@playwright/test";

import { completeBackupGate } from "./backup-gate.ts";

// On a phone the list and the open chat must be two panes shown one at a
// time: a fixed 300px sidebar next to the chat leaves no room for messages.
// The test drives the real API and a 390x844 viewport.

interface Account {
	token: string;
	user: { id: string; nick: string };
	email: string;
	expiresAt: string;
}

interface Verified {
	isNew: boolean;
	setupToken?: string;
	user?: Account["user"];
	token?: string;
	expiresAt?: string;
}

async function sendCode(
	request: APIRequestContext,
	email: string,
): Promise<string> {
	const response = await request.post("/api/auth/send-code", {
		data: { email },
	});
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as { debugCode?: string };
	if (body.debugCode === undefined) throw new Error("no debug code");

	return body.debugCode;
}

async function register(
	request: APIRequestContext,
	email: string,
	nick: string,
): Promise<Account> {
	const code = await sendCode(request, email);
	const verifiedResponse = await request.post("/api/auth/verify-code", {
		data: { email, code, deviceId: `mobile-${nick}`, deviceName: "Phone" },
	});
	expect(verifiedResponse.ok()).toBeTruthy();
	const verified = (await verifiedResponse.json()) as Verified;

	if (verified.isNew) {
		const registered = await request.post("/api/auth/complete-registration", {
			data: {
				setupToken: verified.setupToken,
				nick,
				deviceId: `mobile-${nick}`,
				deviceName: "Phone",
			},
		});
		expect(registered.ok()).toBeTruthy();
		const body = (await registered.json()) as {
			token: string;
			user: Account["user"];
			expiresAt: string;
		};

		return { ...body, email };
	}

	return {
		token: verified.token as string,
		user: verified.user as Account["user"],
		expiresAt: verified.expiresAt as string,
		email,
	};
}

async function openAs(
	browser: Browser,
	account: Account,
): Promise<{ page: Page; close: () => Promise<void> }> {
	const context = await browser.newContext({
		locale: "en-US",
		viewport: { width: 390, height: 844 },
	});
	await context.addInitScript((stored) => {
		localStorage.setItem("accounts", JSON.stringify([stored]));
		localStorage.setItem("activeToken", stored.token);
		sessionStorage.setItem("activeToken", stored.token);
	}, account);
	const page = await context.newPage();
	await page.goto("/chat");

	return { page, close: () => context.close() };
}

const SEARCH_PLACEHOLDER_RE = /Search users|Поиск пользователей/;
const MIC_RE = /Voice message|Голосовое сообщение/;
const ATTACH_RE = /Attach file|Прикрепить файл/;
const PHOTO_ITEM_RE = /Photo|Фото/;
const VIDEO_ITEM_RE = /Video|Видео/;
const AUDIO_ITEM_RE = /Audio|Аудио/;
const LOCATION_ITEM_RE = /location/i;
const CANCEL_RE = /^(Cancel|Отмена)$/;
const SELECT_RE = /^Select$/;
const DELETE_RE = /^Delete$/;
const DELETE_SELECTED_TITLE_RE = /Delete selected messages/;
const ZERO_SELECTED_RE = /0 selected/;
const TWO_SELECTED_RE = /2 selected/;
const COMPOSER_PLACEHOLDER_RE = /Type a message|Напишите/;
const SEND_BUTTON_RE = /^(Send|Отправить)$/;

// A phone row is tall enough to tap comfortably.
async function expectTallRow(page: Page, nick: string): Promise<void> {
	const row = page.getByRole("button", { name: new RegExp(nick) }).first();
	const rowBox = await row.boundingBox();
	expect(rowBox?.height ?? 0).toBeGreaterThan(70);
}

async function rowTop(page: Page, nick: string): Promise<number> {
	const row = page.getByRole("button", { name: new RegExp(nick) }).first();
	const box = await row.boundingBox();
	return box?.y ?? Number.POSITIVE_INFINITY;
}

test("a phone shows the list and the chat one at a time", async ({
	browser,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const alice = await register(
		request,
		`mobile-a-${suffix}@e2e.local`,
		`ma${suffix}`.slice(0, 20),
	);
	const bob = await register(
		request,
		`mobile-b-${suffix}@e2e.local`,
		`mb${suffix}`.slice(0, 20),
	);

	const chatResponse = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(chatResponse.ok()).toBeTruthy();
	const { chat } = (await chatResponse.json()) as { chat: { id: string } };
	// A full history makes the message list the only scrollable part: the
	// document and the composer must stay put.
	for (let index = 0; index < 30; index += 1) {
		const sent = await request.post(`/api/chats/${chat.id}/messages`, {
			headers: { Authorization: `Bearer ${alice.token}` },
			data: { id: `mobile-${suffix}-${index}`, text: `Message ${index}` },
		});
		expect(sent.ok()).toBeTruthy();
	}

	const { page, close } = await openAs(browser, alice);

	try {
		// The first login asks before generating the account key. The button
		// must actually create it and the dialog must not return.
		const createKey = page.getByRole("button", { name: "Create new key" });
		await expect(createKey).toBeVisible({ timeout: 15_000 });
		await createKey.click();
		await completeBackupGate(page);

		// The list is the only pane; the 300px sidebar does not sit next to
		// an empty chat pane.
		const row = page.getByText(`${bob.user.nick}`, { exact: false }).first();
		await expect(row).toBeVisible({ timeout: 15_000 });
		await expectTallRow(page, bob.user.nick);

		const search = page.getByPlaceholder(SEARCH_PLACEHOLDER_RE);
		await expect(search).toBeVisible();

		await row.click();

		const back = page.getByRole("button", { name: "Back" });
		await expect(back).toBeVisible({ timeout: 10_000 });

		// The composer fits: a wide textarea and an icon send action, not the
		// text button squeezed against the attach icons.
		const input = page.getByPlaceholder(COMPOSER_PLACEHOLDER_RE);
		await expect(input).toBeVisible();
		const box = await input.boundingBox();
		expect(box?.width ?? 0).toBeGreaterThan(170);

		// The page itself must not scroll: only the message list does. The
		// composer stays inside the visible viewport even when it shrinks
		// (browser toolbars, on-screen keyboard).
		const composerBottom = async () => {
			const rect = await input.boundingBox();
			return rect === null ? Number.POSITIVE_INFINITY : rect.y + rect.height;
		};
		const pageFits = () =>
			page.evaluate(() => ({
				scrollY: window.scrollY,
				overflow: document.documentElement.scrollHeight - window.innerHeight,
			}));
		const viewport = page.viewportSize();
		if (viewport === null) throw new Error("no viewport");
		// Wait until sync has rendered the whole history: the list is the
		// only scrollable element even before the composer checks below.
		await expect(page.getByText("Message 29")).toBeVisible({
			timeout: 15_000,
		});
		await expect.poll(composerBottom).toBeLessThanOrEqual(viewport.height + 1);
		expect((await pageFits()).scrollY).toBe(0);
		expect((await pageFits()).overflow).toBeLessThanOrEqual(1);
		await expect
			.poll(() =>
				page.evaluate(() => {
					const scroller = document.querySelector<HTMLElement>(
						'[data-testid="virtuoso-scroller"]',
					);
					return (
						scroller !== null && scroller.scrollHeight > scroller.clientHeight
					);
				}),
			)
			.toBe(true);

		const shortHeight = 500;
		await page.setViewportSize({ width: viewport.width, height: shortHeight });
		await expect.poll(composerBottom).toBeLessThanOrEqual(shortHeight + 1);
		expect((await pageFits()).scrollY).toBe(0);
		expect((await pageFits()).overflow).toBeLessThanOrEqual(1);
		await page.setViewportSize(viewport);
		// Empty composer: the microphone is the only right-hand action, the
		// send button is hidden. Typing swaps them.
		const mic = page.getByRole("button", { name: MIC_RE });
		await expect(mic).toBeVisible();
		await expect(
			page.getByRole("button", { name: SEND_BUTTON_RE }),
		).toHaveCount(0);

		await input.fill("Привет");
		await expect(
			page.getByRole("button", { name: SEND_BUTTON_RE }),
		).toBeVisible();
		await expect(mic).toHaveCount(0);
		await input.fill("");
		await expect(mic).toBeVisible();

		// The paperclip owns file/photo/video/audio/location instead of three
		// separate buttons.
		await page.getByRole("button", { name: ATTACH_RE }).click();
		for (const item of [
			PHOTO_ITEM_RE,
			VIDEO_ITEM_RE,
			AUDIO_ITEM_RE,
			LOCATION_ITEM_RE,
		]) {
			await expect(page.getByRole("menuitem", { name: item })).toBeVisible();
		}
		await page.keyboard.press("Escape");

		// Recording replaces the whole composer, including the text input.
		await mic.click();
		const cancel = page.getByRole("button", { name: CANCEL_RE });
		await expect(cancel).toBeVisible({ timeout: 15_000 });
		await expect(input).toBeHidden();
		await cancel.click();
		await expect(input).toBeVisible({ timeout: 10_000 });

		// The list is gone, the chat fills the screen.
		await expect(search).toHaveCount(0);

		await back.click();
		await expect(search).toBeVisible({ timeout: 10_000 });
		await expect(back).toHaveCount(0);
	} finally {
		await close();
	}
});

test("selects several messages and deletes them together", async ({
	browser,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const alice = await register(
		request,
		`bulk-a-${suffix}@e2e.local`,
		`ba${suffix}`.slice(0, 20),
	);
	const bob = await register(
		request,
		`bulk-b-${suffix}@e2e.local`,
		`bb${suffix}`.slice(0, 20),
	);

	const chatResponse = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(chatResponse.ok()).toBeTruthy();
	const { chat } = (await chatResponse.json()) as { chat: { id: string } };

	for (const [index, text] of ["Bulk one", "Bulk two"].entries()) {
		const sent = await request.post(`/api/chats/${chat.id}/messages`, {
			headers: { Authorization: `Bearer ${alice.token}` },
			data: { id: `bulk-${suffix}-${index}`, text },
		});
		expect(sent.ok()).toBeTruthy();
	}

	const { page, close } = await openAs(browser, alice);

	try {
		const createKey = page.getByRole("button", { name: "Create new key" });
		await expect(createKey).toBeVisible({ timeout: 15_000 });
		await createKey.click();
		await completeBackupGate(page);

		const row = page.getByText(`${bob.user.nick}`, { exact: false }).first();
		await row.click();
		await expect(page.getByText("Bulk one")).toBeVisible({ timeout: 15_000 });

		await page.getByRole("button", { name: SELECT_RE }).click();
		await expect(page.getByText(ZERO_SELECTED_RE)).toBeVisible();

		await page.getByText("Bulk one").click();
		await page.getByText("Bulk two").click();
		await expect(page.getByText(TWO_SELECTED_RE)).toBeVisible();

		await page.getByRole("button", { name: DELETE_RE }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog.getByText(DELETE_SELECTED_TITLE_RE)).toBeVisible();
		await dialog.getByRole("button", { name: DELETE_RE }).click();

		await expect(page.getByText("No messages yet")).toBeVisible({
			timeout: 15_000,
		});
		await expect(page.getByRole("button", { name: SELECT_RE })).toBeVisible();

		// The local list is optimistic: prove the outbox actually removed the
		// messages on the server as well.
		await expect
			.poll(
				async () => {
					const response = await request.get(`/api/chats/${chat.id}/messages`, {
						headers: { Authorization: `Bearer ${alice.token}` },
					});
					const body = (await response.json()) as {
						messages: unknown[];
					};

					return body.messages.length;
				},
				{ timeout: 15_000 },
			)
			.toBe(0);
	} finally {
		await close();
	}
});

test("the login card stays reachable on a short screen", async ({
	browser,
}) => {
	const context = await browser.newContext({
		locale: "en-US",
		viewport: { width: 375, height: 280 },
	});
	const page = await context.newPage();
	await page.goto("/login");

	try {
		// The card used to be centered in a fixed-height container, so its
		// top went above the viewport and could not be scrolled to.
		const title = page.getByRole("heading", { name: "Fast Chat" });
		await expect(title).toBeVisible();
		const titleTop = () =>
			title.evaluate((element) => element.getBoundingClientRect().top);
		expect(await titleTop()).toBeGreaterThanOrEqual(0);

		await page.evaluate(() => {
			window.scrollTo(0, document.documentElement.scrollHeight);
		});
		// visible alone is not enough: an element below the fold is also
		// "visible" for Playwright.
		expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
		const select = page.getByRole("combobox");
		await expect(select).toBeVisible();
		const selectBox = await select.boundingBox();
		expect(selectBox?.y ?? Number.POSITIVE_INFINITY).toBeGreaterThanOrEqual(0);
		expect(
			(selectBox?.y ?? Number.POSITIVE_INFINITY) +
				(selectBox?.height ?? Number.POSITIVE_INFINITY),
		).toBeLessThanOrEqual(281);

		await page.evaluate(() => window.scrollTo(0, 0));
		expect(await titleTop()).toBeGreaterThanOrEqual(0);
	} finally {
		await context.close();
	}
});

test("a long code line scrolls inside the message instead of clipping it", async ({
	browser,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const alice = await register(
		request,
		`clip-a-${suffix}@e2e.local`,
		`ca${suffix}`.slice(0, 20),
	);
	const bob = await register(
		request,
		`clip-b-${suffix}@e2e.local`,
		`cb${suffix}`.slice(0, 20),
	);

	const chatResponse = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(chatResponse.ok()).toBeTruthy();
	const { chat } = (await chatResponse.json()) as { chat: { id: string } };

	const longLine =
		"Сахар — ПЕРВЫЙ ингредиент, патока — второй по сладости, хром 10 мкг на подушечку, очень длинная строка без переносов";
	const messageText = [
		"Не покупай. Это не жиросжигатель, это конфета с пиаром.",
		"",
		"Разбор по составу прямо с упаковки:",
		"",
		"```",
		longLine,
		"```",
		"",
		"Хром — единственное, что тут теоретически работает.",
	].join("\n");
	const sent = await request.post(`/api/chats/${chat.id}/messages`, {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { id: `clip-${suffix}`, text: messageText },
	});
	expect(sent.ok()).toBeTruthy();

	const { page, close } = await openAs(browser, alice);

	try {
		const createKey = page.getByRole("button", { name: "Create new key" });
		await expect(createKey).toBeVisible({ timeout: 15_000 });
		await createKey.click();
		await completeBackupGate(page);

		const row = page.getByText(`${bob.user.nick}`, { exact: false }).first();
		await expect(row).toBeVisible({ timeout: 15_000 });
		await row.click();

		const bubble = page.locator(`[data-message-id="clip-${suffix}"]`);
		await expect(bubble).toBeVisible({ timeout: 20_000 });

		// The <pre> used to widen the whole flex container, so the Paper's
		// overflow clipped every line — including the paragraphs above the
		// code block. The message itself must fit; only the code scrolls.
		const bubbleSize = await bubble.evaluate((element) => ({
			client: element.clientWidth,
			scroll: element.scrollWidth,
		}));
		expect(bubbleSize.scroll).toBeLessThanOrEqual(bubbleSize.client + 1);

		const pre = bubble.locator("pre");
		await expect(pre).toBeVisible();
		const preSize = await pre.evaluate((element) => ({
			client: element.clientWidth,
			scroll: element.scrollWidth,
		}));
		expect(preSize.scroll).toBeGreaterThan(preSize.client);

		await expect(
			bubble.getByRole("button", { name: "Copy code" }),
		).toBeVisible();
	} finally {
		await close();
	}
});

test("pins a chat to the top and unpins it back", async ({
	browser,
	request,
}) => {
	const suffix = Date.now().toString(36);
	const alice = await register(
		request,
		`pin-a-${suffix}@e2e.local`,
		`pa${suffix}`.slice(0, 20),
	);
	const bob = await register(
		request,
		`pin-b-${suffix}@e2e.local`,
		`pb${suffix}`.slice(0, 20),
	);
	const carol = await register(
		request,
		`pin-c-${suffix}@e2e.local`,
		`pc${suffix}`.slice(0, 20),
	);

	const bobChatResponse = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(bobChatResponse.ok()).toBeTruthy();
	const bobChat = (await bobChatResponse.json()) as { chat: { id: string } };
	await request.post(`/api/chats/${bobChat.chat.id}/messages`, {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { id: `pin-${suffix}-bob`, text: "Older chat" },
	});

	// The second chat must be the newest one before pinning: give the server
	// clocks a moment so the sort is unambiguous.
	await new Promise((resolve) => setTimeout(resolve, 1100));
	const carolChatResponse = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: carol.user.id },
	});
	expect(carolChatResponse.ok()).toBeTruthy();
	const carolChat = (await carolChatResponse.json()) as {
		chat: { id: string };
	};
	await request.post(`/api/chats/${carolChat.chat.id}/messages`, {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { id: `pin-${suffix}-carol`, text: "Newer chat" },
	});

	const { page, close } = await openAs(browser, alice);

	try {
		const createKey = page.getByRole("button", { name: "Create new key" });
		await expect(createKey).toBeVisible({ timeout: 15_000 });
		await createKey.click();
		await completeBackupGate(page);

		const bobRow = page
			.getByRole("button", { name: new RegExp(bob.user.nick) })
			.first();
		const carolRow = page
			.getByRole("button", { name: new RegExp(carol.user.nick) })
			.first();
		await expect(bobRow).toBeVisible({ timeout: 15_000 });
		await expect(carolRow).toBeVisible({ timeout: 15_000 });
		await expect
			.poll(
				async () =>
					(await rowTop(page, bob.user.nick)) <
					(await rowTop(page, carol.user.nick)),
			)
			.toBe(false);

		const pinned = await request.put(`/api/chats/${bobChat.chat.id}/pin`, {
			headers: { Authorization: `Bearer ${alice.token}` },
		});
		expect(pinned.ok()).toBeTruthy();
		await page.reload();

		await expect(bobRow).toBeVisible({ timeout: 15_000 });
		await expect
			.poll(
				async () =>
					(await rowTop(page, bob.user.nick)) <
					(await rowTop(page, carol.user.nick)),
			)
			.toBe(true);
		await expect(bobRow.getByTestId("chat-pin-icon")).toBeVisible();

		const unpinned = await request.delete(`/api/chats/${bobChat.chat.id}/pin`, {
			headers: { Authorization: `Bearer ${alice.token}` },
		});
		expect(unpinned.ok()).toBeTruthy();
		await page.reload();

		await expect(bobRow).toBeVisible({ timeout: 15_000 });
		await expect
			.poll(
				async () =>
					(await rowTop(page, bob.user.nick)) <
					(await rowTop(page, carol.user.nick)),
			)
			.toBe(false);
		await expect(bobRow.getByTestId("chat-pin-icon")).toHaveCount(0);
	} finally {
		await close();
	}
});
