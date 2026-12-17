import { describe, expect, it } from "vitest";
import {
	loadServerAddress,
	normalizeServerAddress,
	saveServerAddress,
} from "./serverAddress.ts";

describe("server address", () => {
	it("normalizes valid addresses", () => {
		expect(normalizeServerAddress("https://chat.example.com/")).toBe(
			"https://chat.example.com",
		);
		expect(normalizeServerAddress(" http://10.0.2.2:8080 ")).toBe(
			"http://10.0.2.2:8080",
		);
		expect(normalizeServerAddress("https://example.com/fastchat/")).toBe(
			"https://example.com/fastchat",
		);
	});

	it("rejects empty and unsafe addresses", () => {
		expect(normalizeServerAddress("")).toBeNull();
		expect(normalizeServerAddress("   ")).toBeNull();
		expect(normalizeServerAddress("ftp://example.com")).toBeNull();
		expect(normalizeServerAddress("https://user:pass@example.com")).toBeNull();
		expect(normalizeServerAddress("https://example.com/?x=1")).toBeNull();
		expect(normalizeServerAddress("not a url")).toBeNull();
	});

	it("persists through the store and loads back", async () => {
		const memory = new Map<string, string>();
		const store = {
			async getItem(key: string) {
				return memory.get(key) ?? null;
			},
			async setItem(key: string, value: string) {
				memory.set(key, value);
			},
			async deleteItem(key: string) {
				memory.delete(key);
			},
		};
		expect(await loadServerAddress(store)).toBeNull();
		expect(await saveServerAddress(store, "https://chat.example.com/")).toBe(
			"https://chat.example.com",
		);
		expect(await loadServerAddress(store)).toBe("https://chat.example.com");
	});
});
