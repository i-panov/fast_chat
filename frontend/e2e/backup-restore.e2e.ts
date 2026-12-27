// biome-ignore-all lint/security/noSecrets: the file has no secrets; a DOM selector and a generated test key are false positives.
import { generateKeyPairSync } from "node:crypto";
import {
	type APIRequestContext,
	type Browser,
	expect,
	type Page,
	test,
} from "@playwright/test";
import { completeBackupGate } from "./backup-gate.ts";

// Device A encrypts history under its account key and exports a password
// backup to the server; device B starts with an empty IndexedDB (a fresh
// browser context, i.e. the wipe equivalent: localStorage is seeded but no
// local keys exist), imports the backup through the recovery dialog, and the
// encrypted history becomes readable there.

const BACKUP_PASSWORD = "backup-pass-123";
const CREATE_KEY_RE = /Create new key|Создать новый ключ/;
const COMPOSER_RE = /Type a message|Напишите/;
const SEND_RE = /^(Send|Отправить)$/;
const RECOVERY_TITLE_RE = /Recover your messages|Восстановить сообщения/;
const RECOVER_RE = /^(Recover|Восстановить)$/;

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

async function register(
	request: APIRequestContext,
	email: string,
	nick: string,
	device: string,
): Promise<Account> {
	const sent = await request.post("/api/auth/send-code", { data: { email } });
	expect(sent.ok()).toBeTruthy();
	const { debugCode } = (await sent.json()) as { debugCode?: string };
	if (debugCode === undefined) throw new Error("no debug code");

	const verifiedResponse = await request.post("/api/auth/verify-code", {
		data: { email, code: debugCode, deviceId: device, deviceName: device },
	});
	expect(verifiedResponse.ok()).toBeTruthy();
	const verified = (await verifiedResponse.json()) as Verified;

	if (verified.isNew) {
		const registered = await request.post("/api/auth/complete-registration", {
			data: {
				setupToken: verified.setupToken,
				nick,
				deviceId: device,
				deviceName: device,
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

// A real X25519 public key for the peer: the sender seals the message key to
// every member's device, and a member without a key makes the send fail
// closed. The private half is unused here, the sender decrypts its own copy.
function x25519PublicKey(): string {
	const { publicKey } = generateKeyPairSync("x25519");
	const der = publicKey.export({ type: "spki", format: "der" });

	return Buffer.from(der.subarray(der.length - 32)).toString("base64url");
}

function ed25519PublicKey(): string {
	const { publicKey } = generateKeyPairSync("ed25519");
	const der = publicKey.export({ type: "spki", format: "der" });

	return Buffer.from(der.subarray(der.length - 32)).toString("base64url");
}

// openAs seeds the account into storage exactly like a logged-in browser. A
// fresh browser context has an empty IndexedDB by construction, which is what
// a wiped device (or a second device) looks like: no local keys, history only
// on the server.
async function openAs(
	browser: Browser,
	account: Account,
): Promise<{
	page: Page;
	close: () => Promise<void>;
}> {
	const context = await browser.newContext({ locale: "en-US" });
	await context.addInitScript((stored) => {
		localStorage.setItem("accounts", JSON.stringify([stored]));
		localStorage.setItem("activeToken", stored.token);
		sessionStorage.setItem("activeToken", stored.token);
	}, account);
	const page = await context.newPage();
	await page.goto("/chat");

	return { page, close: () => context.close() };
}

test("an encrypted message survives a wipe via the password backup", async ({
	browser,
	request,
}) => {
	// Registration, key generation, backup upload, a send and a second
	// device with a slow KDF recovery: the waits add up on a loaded machine.
	test.setTimeout(180_000);

	const suffix = Date.now().toString(36);
	const alice = await register(
		request,
		`restore-a-${suffix}@e2e.local`,
		`ra${suffix}`.slice(0, 20),
		"restore-a",
	);
	const bob = await register(
		request,
		`restore-b-${suffix}@e2e.local`,
		`rb${suffix}`.slice(0, 20),
		"restore-b",
	);

	// Bob never opens a browser here, but Alice's client refuses to send to a
	// member without a published key, so his public halves are registered.
	const masterKey = await request.put("/api/users/public-key", {
		headers: { Authorization: `Bearer ${bob.token}` },
		data: {
			publicKey: x25519PublicKey(),
			identityPublicKey: ed25519PublicKey(),
			masterKeyVersion: 1,
		},
	});
	expect(masterKey.ok()).toBeTruthy();

	const created = await request.post("/api/chats", {
		headers: { Authorization: `Bearer ${alice.token}` },
		data: { type: "private", withUserId: bob.user.id },
	});
	expect(created.ok()).toBeTruthy();
	const { chat } = (await created.json()) as { chat: { id: string } };

	const deviceA = await openAs(browser, alice);
	try {
		// Device A creates the account key and exports the password backup
		// through the mandatory gate.
		const createKey = deviceA.page.getByRole("button", {
			name: CREATE_KEY_RE,
		});
		await expect(createKey).toBeVisible({ timeout: 20_000 });
		await createKey.click();
		await completeBackupGate(deviceA.page);

		// The backup really left the device: the server holds a blob.
		const stored = await request.get("/api/users/key-backup", {
			headers: { Authorization: `Bearer ${alice.token}` },
		});
		expect(stored.ok()).toBeTruthy();
		const { backup } = (await stored.json()) as { backup: string };
		expect(backup).not.toBe("");

		// The message is composed in the UI, so it travels encrypted: only a
		// client holding the account key can read it back.
		await deviceA.page
			.getByText(bob.user.nick, { exact: false })
			.first()
			.click();
		const composer = deviceA.page.getByPlaceholder(COMPOSER_RE);
		await expect(composer).toBeVisible({ timeout: 15_000 });
		const text = `restore-me-${suffix}`;
		await composer.fill(text);
		await expect(
			deviceA.page.getByRole("button", { name: SEND_RE }),
		).toBeVisible({ timeout: 10_000 });
		await deviceA.page.getByRole("button", { name: SEND_RE }).click();
		await expect(deviceA.page.getByText(text)).toBeVisible({
			timeout: 20_000,
		});

		// The server row is ciphertext: readability after the wipe proves the
		// key came back from the backup, not from the server copy. The send
		// goes through the outbox, so the row may land a moment after the
		// optimistic bubble renders.
		const historyOf = async () => {
			const history = await request.get(`/api/chats/${chat.id}/messages`, {
				headers: { Authorization: `Bearer ${alice.token}` },
			});
			expect(history.ok()).toBeTruthy();
			return (await history.json()) as {
				messages: Array<{ text: string; encrypted: boolean }>;
			};
		};
		await expect
			.poll(async () => (await historyOf()).messages.length, {
				timeout: 20_000,
			})
			.toBeGreaterThan(0);
		const { messages } = await historyOf();
		expect(messages.length).toBeGreaterThan(0);
		expect(messages.some((message) => message.encrypted === true)).toBe(true);
		expect(messages.some((message) => message.text === text)).toBe(false);
	} finally {
		await deviceA.close();
	}

	// Device B: the same account, but the context (and therefore IndexedDB)
	// is fresh — the wipe equivalent. No local key exists, so the app must
	// offer the recovery instead of silently generating a divergent key.
	const deviceB = await openAs(browser, alice);
	try {
		await expect(deviceB.page.getByText(RECOVERY_TITLE_RE)).toBeVisible({
			timeout: 20_000,
		});
		await deviceB.page
			.locator('input[name="recovery-password"]')
			.fill(BACKUP_PASSWORD);
		await deviceB.page.getByRole("button", { name: RECOVER_RE }).click();

		// Recovery reloads the page once the key is persisted; the dialog is
		// gone and the account bar is back without a "Create new key" prompt.
		await expect(
			deviceB.page.getByRole("button", { name: "Accounts" }),
		).toBeVisible({ timeout: 20_000 });
		await expect(deviceB.page.getByText(RECOVERY_TITLE_RE)).toHaveCount(0);
		await expect(
			deviceB.page.getByRole("button", { name: CREATE_KEY_RE }),
		).toHaveCount(0);

		// The wiped device reads the encrypted history again.
		await deviceB.page
			.getByText(bob.user.nick, { exact: false })
			.first()
			.click();
		await expect(deviceB.page.getByText(`restore-me-${suffix}`)).toBeVisible({
			timeout: 20_000,
		});
	} finally {
		await deviceB.close();
	}
});
