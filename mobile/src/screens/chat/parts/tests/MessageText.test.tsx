import { act } from "react";
import { Linking } from "react-native";
import { describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
	textContent,
} from "../../../../test/renderScreen.tsx";
import { MessageText } from "../markdown/MessageText.tsx";

describe("MessageText", () => {
	it("renders fenced code blocks and inline formatting", async () => {
		const rendered = await renderScreen(
			<MessageText text={"Hello **bold** and `x`\n```js\nconst a = 1;\n```"} />,
		);
		try {
			expect(textContent(rendered.container)).toContain("bold");
			expect(textContent(rendered.container)).toContain("const a = 1;");
			expect(textContent(rendered.container)).toContain("js");
		} finally {
			await rendered.unmount();
		}
	});

	it("opens safe links and ignores unsafe ones", async () => {
		const openSpy = vi.spyOn(Linking, "openURL").mockResolvedValue(undefined);
		const rendered = await renderScreen(
			<MessageText
				text={"see [docs](https://example.com/a) and javascript:alert(1)"}
			/>,
		);
		try {
			const links = findAllByText(rendered.container, "docs");
			const linkNode = links.find(
				(node) => typeof node.props.onPress === "function",
			);
			expect(linkNode).toBeDefined();
			if (linkNode === undefined) throw new Error("link is missing");
			await act(async () => {
				(linkNode.props.onPress as () => void)();
			});
			expect(openSpy).toHaveBeenCalledWith("https://example.com/a");
			const unsafe = findAllByText(rendered.container, "javascript:alert(1)");
			expect(
				unsafe.some((node) => typeof node.props.onPress === "function"),
			).toBe(false);
		} finally {
			openSpy.mockRestore();
			await rendered.unmount();
		}
	});

	it("renders headings, lists, quotes and tables", async () => {
		const md = [
			"## Title",
			"- one **two**",
			"- three",
			"",
			"> quoted",
			"",
			"| Name | Value |",
			"| --- | --- |",
			"| A | 1 |",
			"| B | 2 |",
			"",
			"---",
		].join("\n");
		const rendered = await renderScreen(<MessageText text={md} />);
		try {
			const content = textContent(rendered.container);
			expect(content).toContain("Title");
			expect(content).toContain("• ");
			expect(content).toContain("one two");
			expect(content).toContain("three");
			expect(content).toContain("quoted");
			expect(content).toContain("Name");
			expect(content).toContain("Value");
			expect(content).toContain("2");
		} finally {
			await rendered.unmount();
		}
	});

	it("loads remote markdown images only after a tap", async () => {
		const rendered = await renderScreen(
			<MessageText text={"![cat](https://example.com/cat.png)"} />,
		);
		try {
			const prompt = findByTestId(
				rendered.container,
				"markdown-image-load-tail-1",
			);
			expect(textContent(prompt)).toContain("cat");
			await pressByTestId(rendered.container, "markdown-image-load-tail-1");
			const image = findByTestId(rendered.container, "markdown-image-tail-1");
			expect(image.type).toBeDefined();
		} finally {
			await rendered.unmount();
		}
	});
});
