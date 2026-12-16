import { beforeEach, describe, expect, it } from "vitest";
import type { AuthStoragePort } from "../ports/platform.ts";
import { configureShared, resetShared } from "../runtime.ts";
import type { StoredAccount } from "../types/session.ts";
import {
	SESSION_ACCOUNTS_KEY,
	SESSION_ACTIVE_TOKEN_KEY,
} from "../types/session.ts";
import {
	applyTokenRotationToStorage,
	updateAccountTokenInStorage,
} from "./mutations.ts";

let accounts: StoredAccount[] = [];
let sessionToken: string | null = null;
let lastActive: string | null = null;
const authStorage: AuthStoragePort = {
	readAccounts: () => accounts,
	writeAccounts: (next) => {
		accounts = next;
	},
	readSessionToken: () => sessionToken,
	writeActiveToken: (token) => {
		sessionToken = token;
	},
	removeActiveToken: () => {
		sessionToken = null;
	},
	readLastActiveToken: () => lastActive,
	writeLastActiveToken: (token) => {
		lastActive = token;
	},
	removeLastActiveToken: () => {
		lastActive = null;
	},
};

beforeEach(() => {
	resetShared();
	configureShared({ authStorage });
	accounts = [
		{
			token: "old",
			user: { id: "alice:test", nick: "alice" },
			email: "a@example.com",
			expiresAt: "2027-01-01T00:00:00Z",
		},
	];
	sessionToken = "old";
	lastActive = "old";
});

describe("session mutations", () => {
	it("rotates the active token and mirrors it to the last-active pointer", () => {
		const update = updateAccountTokenInStorage(
			"old",
			"new",
			"2027-02-01T00:00:00Z",
		);
		expect(update.updated).toBe(true);
		expect(update.activeSwitched).toBe(true);
		expect(update.accounts[0]?.token).toBe("new");
		expect(sessionToken).toBe("new");
		expect(lastActive).toBe("new");
	});

	it("leaves session pointers untouched for an inactive account", () => {
		accounts = [
			...accounts,
			{
				token: "other",
				user: { id: "bob:test", nick: "bob" },
				email: "b@example.com",
				expiresAt: "2027-01-01T00:00:00Z",
			},
		];
		const update = updateAccountTokenInStorage(
			"other",
			"other2",
			"2027-03-01T00:00:00Z",
		);
		expect(update.activeSwitched).toBe(false);
		expect(sessionToken).toBe("old");
	});

	it("applies cross-tab rotation only to the matching account and pointer", () => {
		const result = applyTokenRotationToStorage({
			type: "token-rotated",
			userId: "alice:test",
			oldToken: "old",
			token: "rotated",
			expiresAt: "2027-02-01T00:00:00Z",
		});
		expect(result.accounts?.[0]?.token).toBe("rotated");
		expect(result.sessionToken).toBe("rotated");
		expect(sessionToken).toBe("rotated");
		expect(lastActive).toBe("rotated");
		expect(SESSION_ACCOUNTS_KEY).toBe("accounts");
		expect(SESSION_ACTIVE_TOKEN_KEY).toBe("activeToken");
	});
});
