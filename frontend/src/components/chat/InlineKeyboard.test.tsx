import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InlineKeyboard } from "./bubble/InlineKeyboard.tsx";

vi.mock("@fastchat/shared/api", () => ({
	pressBotCallback: vi.fn(),
}));

vi.mock("../../hooks/useAuth.tsx", () => ({
	useAuth: () => ({ activeAccount: { token: "tok" } }),
}));

const showNotification = vi.fn();

vi.mock("@mantine/notifications", () => ({
	notifications: {
		show: (...args: unknown[]) => {
			showNotification(...args);
		},
	},
}));

const { pressBotCallback } = await import("@fastchat/shared/api");

const MARKUP = {
	inline_keyboard: [
		[{ text: "Approve", callback_data: "approve" }],
		[{ text: "Docs", url: "https://example.com/docs" }],
	],
};

beforeEach(() => {
	vi.clearAllMocks();
});

function renderKeyboard(markup = MARKUP) {
	return render(
		<MantineProvider>
			<InlineKeyboard chatId="c1" messageId="m1" markup={markup} />
		</MantineProvider>,
	);
}

describe("InlineKeyboard", () => {
	it("sends a callback without showing a transport-level toast", async () => {
		vi.mocked(pressBotCallback).mockResolvedValue({
			ok: true,
			result: { callback_query_id: "cb-1" },
		});

		renderKeyboard();
		fireEvent.click(screen.getByRole("button", { name: "Approve" }));

		await waitFor(() => {
			expect(pressBotCallback).toHaveBeenCalledWith(
				"tok",
				"c1",
				"m1",
				"approve",
			);
		});
		expect(showNotification).not.toHaveBeenCalled();
	});

	it("renders URL actions with the same keyboard button surface", () => {
		renderKeyboard();

		const link = screen.getByRole("link", { name: "Docs" });
		expect(link.getAttribute("href")).toBe("https://example.com/docs");
		expect(link.className).toContain("mantine-Button-root");
	});

	it("disables the whole keyboard until the callback settles", async () => {
		type PressResult = Awaited<ReturnType<typeof pressBotCallback>>;
		let finish: ((value: PressResult) => void) | undefined;
		vi.mocked(pressBotCallback).mockReturnValue(
			new Promise<PressResult>((resolve) => {
				finish = resolve;
			}),
		);

		renderKeyboard();
		const approve = screen.getByRole("button", { name: "Approve" });
		const docs = screen.getByRole("link", { name: "Docs" });
		fireEvent.click(approve);

		await waitFor(() => expect(approve).toBeDisabled());
		expect(docs.getAttribute("aria-disabled")).toBe("true");
		expect(docs.getAttribute("href")).toBeNull();
		fireEvent.click(approve);
		expect(pressBotCallback).toHaveBeenCalledTimes(1);

		finish?.({ ok: true, result: { callback_query_id: "cb-1" } });
		await waitFor(() => expect(approve).not.toBeDisabled());
		expect(docs.getAttribute("href")).toBe("https://example.com/docs");
	});

	it("renders adaptive touch-sized buttons with wrapped long labels", () => {
		renderKeyboard({
			inline_keyboard: [
				[
					{ text: "No", callback_data: "no" },
					{
						text: "Approve this whole long-running session",
						callback_data: "session",
					},
				],
			],
		});

		const short = screen.getByRole("button", { name: "No" });
		const long = screen.getByRole("button", {
			name: "Approve this whole long-running session",
		});
		expect(short.style.minHeight).toBe("40px");
		expect(short.style.flexGrow).toBe("1");
		expect(long.style.flexGrow).toBe("3");
		const label = long.querySelector(".mantine-Button-label");
		expect(label?.className).toContain("mantine-Button-label");
		expect((label as HTMLElement).style.whiteSpace).toBe("normal");
		expect((label as HTMLElement).style.overflowWrap).toBe("anywhere");
	});

	it("renders the composer panel variant with larger touch targets", () => {
		render(
			<MantineProvider>
				<InlineKeyboard
					chatId="c1"
					messageId="m1"
					markup={MARKUP}
					variant="panel"
				/>
			</MantineProvider>,
		);

		const approve = screen.getByRole("button", { name: "Approve" });
		expect(approve.style.minHeight).toBe("44px");
		expect(approve.style.minWidth).toBe("120px");
		expect(approve.style.flexBasis).toBe("160px");
		expect(
			screen.getByTestId("inline-keyboard-panel-buttons"),
		).toBeInTheDocument();
	});

	it("reports a failed callback with the generic text and logs the cause", async () => {
		const failure = new Error("network down");
		vi.mocked(pressBotCallback).mockRejectedValue(failure);
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});

		renderKeyboard();
		const approve = screen.getByRole("button", { name: "Approve" });
		fireEvent.click(approve);

		try {
			await waitFor(() => {
				// The raw transport error must not reach the user: it may
				// carry an address or a token fragment.
				expect(showNotification).toHaveBeenCalledWith({
					message: "error.send",
					color: "red",
				});
			});
			expect(logged).toHaveBeenCalledWith("bot callback failed", failure);
		} finally {
			logged.mockRestore();
		}
		expect(approve).not.toBeDisabled();
	});
});
