import { describe, expect, it } from "vitest";
import { webFiles } from "../files.ts";

describe("web files adapter", () => {
	it("creates a named File preserving type and content", async () => {
		const file = webFiles.createFile(
			new Blob(["hello"]),
			"a.txt",
			"text/plain",
		);
		expect(file.name).toBe("a.txt");
		expect(file.type).toBe("text/plain");
		expect(await file.text()).toBe("hello");
	});
});
