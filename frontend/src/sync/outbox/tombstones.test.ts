import { beforeEach, describe, expect, it } from "vitest";
import { getDB, setActiveAccountKey } from "../../db/init.ts";
import {
	hydrateTombstones,
	isLocallyTombstoned,
	markLocalTombstone,
	resetLocalTombstones,
} from "./tombstones.ts";

const KEY = "tombstones.v1";

async function persisted(): Promise<unknown> {
	const db = await getDB();
	return (await db.get("meta", KEY))?.value;
}

describe("tombstones persistence", () => {
	beforeEach(async () => {
		setActiveAccountKey("alice:test");
		resetLocalTombstones();
		const db = await getDB();
		await db.delete("meta", KEY);
	});

	it("marks in memory and persists to the account meta store", async () => {
		await markLocalTombstone("m-1");
		expect(isLocallyTombstoned("m-1")).toBe(true);
		expect(await persisted()).toEqual(["m-1"]);
	});

	it("rehydrates the cache after a restart without losing entries", async () => {
		await markLocalTombstone("m-1");
		await markLocalTombstone("m-2");
		// Simulate a tab reload or worker restart: memory is gone, IDB stays.
		resetLocalTombstones();
		expect(isLocallyTombstoned("m-1")).toBe(false);

		await hydrateTombstones("alice:test");
		expect(isLocallyTombstoned("m-1")).toBe(true);
		expect(isLocallyTombstoned("m-2")).toBe(true);
		expect(isLocallyTombstoned("m-unknown")).toBe(false);
	});

	it("ignores non-string entries when hydrating", async () => {
		const db = await getDB();
		await db.put("meta", { key: KEY, value: ["m-1", 42, null] });
		await hydrateTombstones("alice:test");
		expect(isLocallyTombstoned("m-1")).toBe(true);
	});
});
