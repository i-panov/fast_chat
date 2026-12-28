import type { AuthStoragePort } from "@fastchat/shared/ports/platform";
import { configureShared, resetShared } from "@fastchat/shared/runtime";
import type { StoredAccount } from "@fastchat/shared/types/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { MobileSessionController } from "../MobileSession.ts";

const mocks = vi.hoisted(() => ({
	revokeSession: vi.fn(async () => undefined),
	clearLocalKeys: vi.fn(async () => undefined),
	lockLocalKeys: vi.fn(async () => undefined),
}));

vi.mock("@fastchat/shared/api", () => ({
	completeRegistration: vi.fn(),
	revokeSession: mocks.revokeSession,
	sendCode: vi.fn(),
	verifyCode: vi.fn(),
}));

vi.mock("@fastchat/shared/e2ee/keys", () => ({
	clearLocalKeys: mocks.clearLocalKeys,
	lockLocalKeys: mocks.lockLocalKeys,
}));

function account(id: string, token: string): StoredAccount {
	return {
		token,
		email: `${id}@example.com`,
		expiresAt: "2099-01-01T00:00:00Z",
		user: { id: `${id}:test`, nick: id },
	};
}

function makeAuthStorage(
	initialAccounts: StoredAccount[],
	activeToken: string | null,
) {
	let accounts = [...initialAccounts];
	let sessionToken = activeToken;
	let lastActiveToken = activeToken;
	const flush = vi.fn(async () => undefined);
	const port: AuthStoragePort = {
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
		readLastActiveToken: () => lastActiveToken,
		writeLastActiveToken: (token) => {
			lastActiveToken = token;
		},
		removeLastActiveToken: () => {
			lastActiveToken = null;
		},
	};
	return {
		port,
		flush,
		state: () => ({ accounts, sessionToken, lastActiveToken }),
	};
}

function makePlatform(accounts: StoredAccount[], activeToken: string | null) {
	const auth = makeAuthStorage(accounts, activeToken);
	const storage = {
		setActiveAccountKey: vi.fn(),
		deleteAccountDatabase: vi.fn(async () => undefined),
		setBackgroundSession: vi.fn(),
	};
	const fileCache = {
		clearDecryptedFileCache: vi.fn(async () => undefined),
	};
	const platform = {
		authStorage: { ...auth.port, flush: auth.flush },
		storage,
		fileCache,
	} as unknown as MobilePlatform;
	resetShared();
	configureShared({ authStorage: auth.port });
	return { platform, auth, storage, fileCache };
}

beforeEach(() => {
	vi.clearAllMocks();
	configureShared({});
});

afterEach(() => {
	resetShared();
});

describe("MobileSessionController logout", () => {
	it("removes the active account and clears its local data while keeping other accounts", async () => {
		const alice = account("alice", "tok-a");
		const bob = account("bob", "tok-b");
		const { platform, auth, storage, fileCache } = makePlatform(
			[alice, bob],
			"tok-a",
		);
		const controller = new MobileSessionController(platform);

		await controller.logout();

		expect(mocks.revokeSession).toHaveBeenCalledWith("tok-a");
		expect(mocks.clearLocalKeys).toHaveBeenCalledWith("alice:test");
		expect(storage.deleteAccountDatabase).toHaveBeenCalledWith("alice:test");
		expect(storage.deleteAccountDatabase).not.toHaveBeenCalledWith("bob:test");
		expect(fileCache.clearDecryptedFileCache).toHaveBeenCalledWith(
			"alice:test",
		);
		expect(storage.setBackgroundSession).not.toHaveBeenCalled();
		expect(auth.flush).toHaveBeenCalledTimes(1);
		expect(
			controller.getSnapshot().accounts.map((item) => item.user.id),
		).toEqual(["bob:test"]);
		expect(controller.getSnapshot().activeAccount?.user.id).toBe("bob:test");
	});

	it("clears the background session when the last account logs out", async () => {
		const alice = account("alice", "tok-a");
		const { platform, auth, storage } = makePlatform([alice], "tok-a");
		const controller = new MobileSessionController(platform);

		await controller.logout();

		expect(controller.getSnapshot().accounts).toEqual([]);
		expect(controller.getSnapshot().activeToken).toBeNull();
		expect(storage.setBackgroundSession).toHaveBeenCalledWith(null);
		expect(auth.state().accounts).toEqual([]);
		expect(auth.state().sessionToken).toBeNull();
	});

	it("logs out and wipes every stored account", async () => {
		const alice = account("alice", "tok-a");
		const bob = account("bob", "tok-b");
		const { platform, auth, storage, fileCache } = makePlatform(
			[alice, bob],
			"tok-a",
		);
		const controller = new MobileSessionController(platform);

		await controller.logoutAll();

		expect(mocks.revokeSession).toHaveBeenCalledWith("tok-a");
		expect(mocks.revokeSession).toHaveBeenCalledWith("tok-b");
		expect(storage.deleteAccountDatabase).toHaveBeenCalledWith("alice:test");
		expect(storage.deleteAccountDatabase).toHaveBeenCalledWith("bob:test");
		expect(fileCache.clearDecryptedFileCache).toHaveBeenCalledWith(
			"alice:test",
		);
		expect(fileCache.clearDecryptedFileCache).toHaveBeenCalledWith("bob:test");
		expect(storage.setBackgroundSession).toHaveBeenCalledWith(null);
		expect(auth.flush).toHaveBeenCalledTimes(1);
		expect(controller.getSnapshot().accounts).toEqual([]);
		expect(controller.getSnapshot().activeToken).toBeNull();
		expect(auth.state().accounts).toEqual([]);
		expect(auth.state().sessionToken).toBeNull();
	});
});
