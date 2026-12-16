import { beforeEach, describe, expect, it, vi } from "vitest";
import { configureShared, resetShared } from "../runtime.ts";
import { createInMemoryStorage } from "../testing/inMemoryStorage.ts";
import {
	appendReader,
	applyReactionsState,
	applyReadState,
} from "./messageStateMerges.ts";

beforeEach(() => {
	resetShared();
});

describe("appendReader", () => {
	it("appends new readers and ignores duplicates", () => {
		expect(appendReader(undefined, "bob")).toEqual(["bob"]);
		expect(appendReader(["bob"], "bob")).toEqual(["bob"]);
		expect(appendReader(["bob"], "carol")).toEqual(["bob", "carol"]);
	});
});

describe("merge delegates", () => {
	it("applies read and reaction updates through StoragePort", async () => {
		const onChange = vi.fn();
		const storage = createInMemoryStorage({ onChange });
		configureShared({ storage });
		storage.setActiveAccountKey("alice:test");
		await storage.messages.upsert({
			id: "m1",
			chatId: "c1",
			fromId: "alice:test",
			fromNick: "alice",
			text: "hi",
			createdAt: "2026-01-01T00:00:00.000Z",
		});

		await applyReadState("m1", "bob:test");
		await applyReactionsState("m1", [{ emoji: "👍", count: 2 }]);

		const row = await storage.messages.getById("c1", "m1");
		expect(row?.readBy).toEqual(["bob:test"]);
		expect(row?.deliveryStatus).toBe("read");
		expect(row?.reactions).toEqual([{ emoji: "👍", count: 2 }]);
		expect(onChange).toHaveBeenCalledTimes(2);
		await applyReadState("m1", "bob:test");
		expect(onChange).toHaveBeenCalledTimes(2);
	});
});
