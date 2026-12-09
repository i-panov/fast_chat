import { type APIRequestContext, expect, test } from "@playwright/test";

// The operator lists admin@e2e.local in FASTCHAT_ADMINS
// (playwright.config.ts): registering that address must hand over the
// administrator role without a server restart, while the moderation
// endpoints stay closed to every other account.

const ADMIN_EMAIL = "admin@e2e.local";

interface Account {
	token: string;
	user: { id: string; nick: string };
	email: string;
	isNew: boolean;
}

interface Verified {
	isNew: boolean;
	setupToken?: string;
	user?: Account["user"];
	token?: string;
}

async function sendCode(
	request: APIRequestContext,
	email: string,
): Promise<string> {
	const response = await request.post("/api/auth/send-code", {
		data: { email },
	});
	expect(response.ok()).toBeTruthy();
	// The test backend runs with email debug mode: the code comes back in
	// the response, so no mailbox or waiting is involved.
	const body = (await response.json()) as { debugCode?: string };
	expect(body.debugCode).toBeDefined();
	return body.debugCode as string;
}

async function account(
	request: APIRequestContext,
	email: string,
	nick: string,
	deviceId: string,
): Promise<Account> {
	const code = await sendCode(request, email);
	const response = await request.post("/api/auth/verify-code", {
		data: { email, code, deviceId, deviceName: "e2e-admin" },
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
				deviceName: "e2e-admin",
			},
		});
		expect(registered.ok()).toBeTruthy();
		const body = (await registered.json()) as {
			token: string;
			user: Account["user"];
		};
		return { token: body.token, user: body.user, email, isNew: true };
	}

	// A reused backend already holds the account: the same helper logs it
	// back in instead of registering a duplicate.
	expect(verified.token).toBeDefined();
	expect(verified.user).toBeDefined();
	return {
		token: verified.token as string,
		user: verified.user as Account["user"],
		email,
		isNew: false,
	};
}

function tag(): string {
	return (
		Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
	).replace(/[^a-z0-9]/g, "");
}

function bearer(token: string): { Authorization: string } {
	return { Authorization: `Bearer ${token}` };
}

test("a registration with the configured admin email opens the admin API", async ({
	request,
}) => {
	const admin = await account(
		request,
		ADMIN_EMAIL,
		"e2eadmin",
		"e2e-admin-device",
	);

	// A stale account from a reused backend would already hold (or miss)
	// the role for unrelated reasons: the test proves the registration
	// grant, so it must own a fresh registration.
	expect(
		admin.isNew,
		"e2e backend reused with a stale DB: delete /tmp/fastchat-e2e.db and restart the stand",
	).toBe(true);

	const me = await request.get("/api/users/me", {
		headers: bearer(admin.token),
	});
	expect(me.ok()).toBeTruthy();
	const profile = (await me.json()) as { user: { isAdmin?: boolean } };
	expect(profile.user.isAdmin).toBe(true);

	// The endpoint answered 403 before the registration granted the role.
	const users = await request.get("/api/admin/users", {
		headers: bearer(admin.token),
	});
	expect(users.ok()).toBeTruthy();

	// Control: an ordinary registration still cannot list accounts.
	const plainTag = tag();
	const plain = await account(
		request,
		`plain-${plainTag}@e2e.local`,
		`p${plainTag}`.slice(0, 20),
		`e2e-plain-${plainTag}`,
	);
	const denied = await request.get("/api/admin/users", {
		headers: bearer(plain.token),
	});
	expect(denied.status()).toBe(403);
});

test("a banned account loses its sessions and cannot log back in", async ({
	request,
}) => {
	const admin = await account(
		request,
		ADMIN_EMAIL,
		"e2eadmin",
		"e2e-admin-device",
	);
	const victimTag = tag();
	const victim = await account(
		request,
		`banned-${victimTag}@e2e.local`,
		`b${victimTag}`.slice(0, 20),
		`e2e-victim-${victimTag}`,
	);

	const ban = await request.patch(`/api/admin/users/${victim.user.id}`, {
		headers: bearer(admin.token),
		data: { banned: true },
	});
	expect(ban.ok()).toBeTruthy();

	// The ban revokes the sessions in the same transaction, so the token is
	// simply unknown. A request racing the revocation with a still-live
	// token is rejected with 403 "account banned" by the auth middleware
	// instead.
	const sessions = await request.get("/api/sessions", {
		headers: bearer(victim.token),
	});
	expect(sessions.status()).toBe(401);

	const code = await sendCode(request, victim.email);
	const relogin = await request.post("/api/auth/verify-code", {
		data: {
			email: victim.email,
			code,
			deviceId: `e2e-victim-retry-${victimTag}`,
			deviceName: "e2e-admin",
		},
	});
	expect(relogin.status()).toBe(403);
});

test("a promotion is visible in the audit log", async ({ request }) => {
	const admin = await account(
		request,
		ADMIN_EMAIL,
		"e2eadmin",
		"e2e-admin-device",
	);
	const auditTag = tag();
	const victim = await account(
		request,
		`audit-banned-${auditTag}@e2e.local`,
		`ab${auditTag}`.slice(0, 20),
		`e2e-audit-victim-${auditTag}`,
	);
	const promoted = await account(
		request,
		`audit-admin-${auditTag}@e2e.local`,
		`aa${auditTag}`.slice(0, 20),
		`e2e-audit-promoted-${auditTag}`,
	);

	const ban = await request.patch(`/api/admin/users/${victim.user.id}`, {
		headers: bearer(admin.token),
		data: { banned: true },
	});
	expect(ban.ok()).toBeTruthy();

	const promote = await request.patch(`/api/admin/users/${promoted.user.id}`, {
		headers: bearer(admin.token),
		data: { isAdmin: true },
	});
	expect(promote.ok()).toBeTruthy();

	// The promoted account passes the role check on its next request.
	const users = await request.get("/api/admin/users", {
		headers: bearer(promoted.token),
	});
	expect(users.ok()).toBeTruthy();

	const audit = await request.get("/api/admin/audit", {
		headers: bearer(admin.token),
	});
	expect(audit.ok()).toBeTruthy();
	const entries = (
		(await audit.json()) as {
			entries: Array<{ action: string; targetId: string }>;
		}
	).entries.map((entry) => `${entry.action}:${entry.targetId}`);
	expect(entries).toContain(`user.ban:${victim.user.id}`);
	expect(entries).toContain(`user.admin:${promoted.user.id}`);
});
