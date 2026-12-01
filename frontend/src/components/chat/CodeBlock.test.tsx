import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CodeBlock } from "./CodeBlock.tsx";

describe("CodeBlock", () => {
	it("keeps a long line inside the bubble and scrolls it", () => {
		const longLine = "x".repeat(400);

		render(
			<MantineProvider>
				<CodeBlock className="language-text" code={longLine} />
			</MantineProvider>,
		);

		const pre = screen.getByText(longLine).closest("pre");
		expect(pre).not.toBeNull();
		// The scroll container, not the <pre>, owns the overflow: the block
		// scrolls its long line instead of widening the message.
		expect(pre?.parentElement?.style.overflow).toBe("auto");
	});

	it("copies the whole block from the button inside it", async () => {
		const writeText = vi.fn(() => Promise.resolve());
		Object.defineProperty(navigator, "clipboard", {
			configurable: true,
			value: { writeText },
		});

		render(
			<MantineProvider>
				<CodeBlock className="language-text" code={"line one\nline two"} />
			</MantineProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Copy code" }));

		await waitFor(() => {
			expect(writeText).toHaveBeenCalledWith("line one\nline two");
		});
	});
});
