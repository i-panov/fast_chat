import { describe, expect, it } from "vitest";
import {
	createNativeAuthStorage,
	type SecureValueStore,
} from "./authStorage.ts";

function memoryStore(): SecureValueStore & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return {
		data,
		async getItem(key) {
			return data.get(key) ?? null;
		},
		async setItem(key, value) {
			data.set(key, value);
		},
		async deleteItem(key) {
			data.delete(key);
		},
	};
}

describe("native auth storage", () => {
	it("hydrates synchronously after load and write-behinds to SecureStore", async () => {
		const store = memoryStore();
		const first = createNativeAuthStorage(store);
		await first.load();
		expect(first.readAccounts()).toEqual([]);
		expect(first.readSessionToken()).toBeNull();

		const accounts = [
			{
				token: "tok",
				user: { id: "alice:test", nick: "alice" },
				email: "a@example.com",
				expiresAt: "2027-01-01T00:00:00Z",
			},
		];
		first.writeAccounts(accounts);
		first.writeActiveToken("tok");
		first.writeLastActiveToken("tok");
		await first.flush();

		const second = createNativeAuthStorage(store);
		await second.load();
		expect(second.readAccounts()).toEqual(accounts);
		expect(second.readSessionToken()).toBe("tok");
		expect(second.readLastActiveToken()).toBe("tok");

		second.removeActiveToken();
		second.removeLastActiveToken();
		await second.flush();
		expect(store.data.size).toBe(1);
	});

	it("ignores malformed account json", async () => {
		const store = memoryStore();
		store.data.set("fastchat.accounts", "not-json");
		const auth = createNativeAuthStorage(store);
		await auth.load();
		expect(auth.readAccounts()).toEqual([]);
	});
});
