import { describe, expect, it } from "vitest";
import { markdownPreview } from "./markdownPreview.ts";

describe("markdownPreview", () => {
	it("strips inline markdown to readable text", () => {
		expect(markdownPreview("**Привет** _мир_ ~~старое~~ `код`")).toBe(
			"Привет мир старое код",
		);
		// biome-ignore lint/security/noSecrets: markdown test URL
		expect(markdownPreview("[ссылка](https://a.co) и https://b.co")).toBe(
			"ссылка и https://b.co",
		);
		expect(markdownPreview("snake_case_name")).toBe("snake_case_name");
	});

	it("flattens headings, quotes, lists, tables and fenced code", () => {
		expect(markdownPreview("# Заголовок\n\n> цитата\n\n- один\n- два")).toBe(
			"Заголовок цитата • один • два",
		);
		expect(markdownPreview("| a | b |\n| --- | --- |\n| 1 | 2 |")).toBe(
			"a b 1 2",
		);
		expect(markdownPreview("```js\nconst x = 1;\n```")).toBe("const x = 1;");
	});

	it("uses image alt text and ignores empty markup", () => {
		// biome-ignore lint/security/noSecrets: markdown test URL
		expect(markdownPreview("![фото](https://i.co/a.png)")).toBe("фото");
		expect(markdownPreview("![](https://i.co/a.png)")).toBe(
			"https://i.co/a.png",
		);
		expect(markdownPreview("---")).toBe("");
		expect(markdownPreview("   ")).toBe("");
	});
});
