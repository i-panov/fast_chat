import { act } from "react";
import { Linking } from "react-native";
import { describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	renderScreen,
	textContent,
} from "../../../test/renderScreen.tsx";
import { MessageText } from "./MessageText.tsx";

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
});
