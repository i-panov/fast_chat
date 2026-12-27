import { describe, expect, it } from "vitest";
import {
	evaluateBackupPassword,
	isStrongBackupPassword,
} from "./passwordStrength.ts";

describe("backup password strength", () => {
	it("rejects short, common and trivially simple passwords", () => {
		expect(evaluateBackupPassword("")).toBe("empty");
		expect(evaluateBackupPassword("short")).toBe("too-short");
		expect(evaluateBackupPassword("password1234")).toBe("common");
		expect(evaluateBackupPassword("aaaaaaaaaaaa")).toBe("too-simple");
		expect(evaluateBackupPassword("abcdefghijkl")).toBe("common");
	});

	it("accepts a long varied passphrase", () => {
		expect(isStrongBackupPassword("Correct-Horse-42!")).toBe(true);
		expect(isStrongBackupPassword("a long lowercase passphrase")).toBe(true);
	});
});
