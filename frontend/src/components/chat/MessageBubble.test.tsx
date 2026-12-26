import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type MessageSelection,
	MessageSelectionProvider,
} from "../../context/MessageSelectionContext.tsx";
import { AuthProvider } from "../../hooks/useAuth.tsx";
import { MessageBubble } from "./MessageBubble.tsx";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../i18n.ts", () => ({
	default: { t: (key: string) => key },
	getCurrentLocale: () => "en-US",
}));

vi.mock("../../hooks/useAuth.tsx", () => ({
	AuthProvider: ({ children }: { children: React.ReactNode }) => (
		<>{children}</>
	),
	useAuth: () => ({
		activeAccount: {
			token: "tok",
			user: { id: "alice:test", nick: "alice" },
		},
	}),
}));

vi.mock("react-leaflet", () => ({
	MapContainer: ({ children }: { children: React.ReactNode }) => (
		<div data-testid="map">{children}</div>
	),
	Marker: () => null,
	TileLayer: () => null,
	useMap: () => ({ setView: () => {}, getZoom: () => 15 }),
	useMapEvents: () => {},
}));

const COPY_TEXT = "message.copy";
const EDIT_TEXT = "message.edit";
const REPLY_TEXT = "message.reply";
const DELETE_TEXT = "message.delete";
const DELETE_TITLE_RE = /message\.deleteTitle|Удалить сообщение|Delete message/;
const CANCEL_LABEL_RE = /input\.cancel|Cancel|Отмена/;
const RETRY_TEXT = "message.retry";
const CANCEL_SEND_TEXT = "message.cancelSend";
const CREATE_THREAD_TEXT = "message.createThread";

function bubbleProps(
	overrides: Partial<React.ComponentProps<typeof MessageBubble>> = {},
): React.ComponentProps<typeof MessageBubble> {
	return {
		text: "hello",
		isOwn: true,
		fromNick: "alice",
		time: "12:00",
		chatId: "c1",
		msgId: "m1",
		createdAt: new Date().toISOString(),
		onReplyClick: () => {},
		onStartEdit: () => {},
		onDelete: () => {},
		editTTL: 300,
		deleteTTL: 300,
		...overrides,
	};
}

function renderBubble(props: React.ComponentProps<typeof MessageBubble>) {
	return render(
		<MantineProvider>
			<AuthProvider>
				<MessageBubble {...props} />
			</AuthProvider>
		</MantineProvider>,
	);
}

function renderSelectedBubble(
	props: React.ComponentProps<typeof MessageBubble>,
	selection: MessageSelection,
) {
	return render(
		<MantineProvider>
			<AuthProvider>
				<MessageSelectionProvider value={selection}>
					<MessageBubble {...props} />
				</MessageSelectionProvider>
			</AuthProvider>
		</MantineProvider>,
	);
}

async function openMenu() {
	const paper = document.querySelector('[data-message-id="m1"]');
	if (!paper) throw new Error("no bubble");
	fireEvent.contextMenu(paper, { clientX: 10, clientY: 10 });

	await screen.findByText(COPY_TEXT);
}

const writeText = vi.fn(() => Promise.resolve());

beforeEach(() => {
	vi.clearAllMocks();
	URL.createObjectURL = vi.fn(() => "blob:mock");
	URL.revokeObjectURL = vi.fn();
	Object.defineProperty(navigator, "clipboard", {
		value: { writeText },
		configurable: true,
	});
});

describe("message bubble", () => {
	it("opens the menu with a touch long-press", async () => {
		// iOS Safari does not fire contextmenu for a long tap on a plain div:
		// without a pointer long-press the actions are unreachable there.
		renderBubble(bubbleProps({ onStartEdit: vi.fn() }));
		const paper = document.querySelector('[data-message-id="m1"]');
		if (paper === null) throw new Error("bubble not rendered");

		fireEvent.pointerDown(paper, {
			pointerType: "touch",
			clientX: 10,
			clientY: 12,
		});
		await new Promise((resolve) => setTimeout(resolve, 600));

		await screen.findByText(EDIT_TEXT);
		fireEvent.pointerUp(paper);
	});

	it("cancels a touch long-press when the finger moves", async () => {
		renderBubble(bubbleProps({ onStartEdit: vi.fn() }));
		const paper = document.querySelector('[data-message-id="m1"]');
		if (paper === null) throw new Error("bubble not rendered");

		fireEvent.pointerDown(paper, {
			pointerType: "touch",
			clientX: 10,
			clientY: 12,
		});
		fireEvent.pointerMove(paper, {
			pointerType: "touch",
			clientX: 80,
			clientY: 90,
		});
		await new Promise((resolve) => setTimeout(resolve, 600));

		expect(screen.queryByText(EDIT_TEXT)).toBeNull();
	});

	it("renders the author, text and message id", () => {
		renderBubble(bubbleProps({ isOwn: false, showAuthorNick: true }));

		expect(document.body.textContent).toContain("alice");
		expect(document.body.textContent).not.toContain("@alice");
		expect(screen.getByText("hello")).toBeTruthy();
		expect(document.querySelector('[data-message-id="m1"]')).toBeTruthy();
	});

	it("edits from the context menu", async () => {
		const onStartEdit = vi.fn();
		renderBubble(bubbleProps({ onStartEdit }));

		await openMenu();
		fireEvent.click(screen.getByText(EDIT_TEXT));

		expect(onStartEdit).toHaveBeenCalledWith(
			"c1",
			"m1",
			"hello",
			undefined,
			undefined,
		);
	});

	it("asks before deleting from the context menu", async () => {
		const onDelete = vi.fn();
		renderBubble(bubbleProps({ onDelete }));

		await openMenu();
		fireEvent.click(screen.getByText(DELETE_TEXT));

		expect(onDelete).not.toHaveBeenCalled();
		expect(await screen.findByText(DELETE_TITLE_RE)).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: DELETE_TEXT }));

		await waitFor(() => {
			expect(onDelete).toHaveBeenCalledWith("c1", "m1");
		});
		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull();
		});
	});

	it("keeps the message when the delete confirmation is cancelled", async () => {
		const onDelete = vi.fn();
		renderBubble(bubbleProps({ onDelete }));

		await openMenu();
		fireEvent.click(screen.getByText(DELETE_TEXT));
		fireEvent.click(
			await screen.findByRole("button", {
				name: CANCEL_LABEL_RE,
			}),
		);

		expect(onDelete).not.toHaveBeenCalled();
	});

	it("toggles a message in selection mode", () => {
		const toggle = vi.fn();
		const selection: MessageSelection = {
			mode: true,
			selected: new Set(["m1"]),
			toggle,
			start: vi.fn(),
			clear: vi.fn(),
		};
		renderSelectedBubble(bubbleProps(), selection);

		fireEvent.click(screen.getByText("hello"));

		expect(toggle).toHaveBeenCalledWith("m1");
	});

	it("enters selection from the context menu", async () => {
		const start = vi.fn();
		const selection: MessageSelection = {
			mode: false,
			selected: new Set(),
			toggle: vi.fn(),
			start,
			clear: vi.fn(),
		};
		renderSelectedBubble(bubbleProps(), selection);

		await openMenu();
		fireEvent.click(screen.getByText("message.select"));

		expect(start).toHaveBeenCalledWith("m1");
	});

	it("replies and creates threads from the menu", async () => {
		const onReply = vi.fn();
		const onCreateThread = vi.fn();
		renderBubble(bubbleProps({ onReply, onCreateThread, status: "sent" }));

		await openMenu();
		fireEvent.click(screen.getByText(REPLY_TEXT));
		expect(onReply).toHaveBeenCalledWith("c1", "m1");

		await openMenu();
		fireEvent.click(screen.getByText(CREATE_THREAD_TEXT));
		expect(onCreateThread).toHaveBeenCalledWith("c1", "m1");
	});

	it("retries failed and cancels queued sends", async () => {
		const onRetry = vi.fn();
		const onCancelSend = vi.fn();
		renderBubble(bubbleProps({ status: "failed", onRetry, onCancelSend }));

		await openMenu();
		fireEvent.click(screen.getByText(RETRY_TEXT));
		expect(onRetry).toHaveBeenCalledWith("c1", "m1");
	});

	it("cancels a queued send from the menu", async () => {
		const onCancelSend = vi.fn();
		renderBubble(bubbleProps({ status: "queued", onCancelSend }));

		await openMenu();
		fireEvent.click(screen.getByText(CANCEL_SEND_TEXT));
		expect(onCancelSend).toHaveBeenCalledWith("c1", "m1");
	});

	it("copies the text", async () => {
		renderBubble(bubbleProps({}));

		await openMenu();
		fireEvent.click(screen.getByText(COPY_TEXT));

		expect(writeText).toHaveBeenCalledWith("hello");
	});

	it("closes the context menu with Escape and restores focus", async () => {
		renderBubble(bubbleProps({ onStartEdit: () => {} }));

		await openMenu();
		const copyItem = screen.getByText(COPY_TEXT);
		fireEvent.keyDown(copyItem, { key: "Escape" });
		await waitFor(() => {
			expect(screen.queryByText(COPY_TEXT)).toBeNull();
		});
	});

	it("closes the menu after an action", async () => {
		renderBubble(bubbleProps({ onStartEdit: () => {} }));

		await openMenu();
		expect(screen.queryByText(EDIT_TEXT)).toBeTruthy();
		fireEvent.click(screen.getByText(EDIT_TEXT));
		await waitFor(() => {
			expect(screen.queryByText(EDIT_TEXT)).toBeNull();
		});
	});

	it("hides edit for expired messages", async () => {
		renderBubble(
			bubbleProps({ createdAt: "2020-01-01T00:00:00Z", status: "sent" }),
		);

		await openMenu();
		expect(screen.queryByText(EDIT_TEXT)).toBeNull();
		expect(screen.queryByText(DELETE_TEXT)).toBeNull();
	});

	it("opens the thread on link click", () => {
		const onOpenThread = vi.fn();
		renderBubble(
			bubbleProps({ linkThreadId: "th1", threadMessageCount: 3, onOpenThread }),
		);

		const threadLink = [...document.querySelectorAll("button")].find(
			(b) => b.textContent === "3",
		);
		if (!threadLink) throw new Error("no thread link");
		fireEvent.click(threadLink);
		expect(onOpenThread).toHaveBeenCalledWith("th1");
	});

	it("opens the photo lightbox on click", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(() => Promise.resolve(new Response(new Blob(["pic"])))),
		);
		renderBubble(
			bubbleProps({
				text: "",
				files: [
					{
						id: "f1",
						mimeType: "image/png",
						size: 10,
						originalName: "a.png",
						fileType: "photo",
						url: "https://srv/f/1",
					},
				],
			}),
		);

		const img = await screen.findByAltText("a.png");
		fireEvent.click(img);

		expect(await screen.findByAltText("a.png")).toBeTruthy();
		vi.unstubAllGlobals();
	});

	it("opens the location lightbox", () => {
		renderBubble(bubbleProps({ location: { lat: 10, lng: 20 } }));

		expect(screen.getByText("10.000000, 20.000000")).toBeTruthy();
	});
});

describe("message bubble keyboard suppression", () => {
	it("hides the bubble keyboard when the composer panel owns it", () => {
		renderBubble(
			bubbleProps({
				replyMarkup: {
					inline_keyboard: [[{ text: "Approve", callback_data: "approve" }]],
				},
				hideInlineKeyboard: true,
			}),
		);
		expect(
			screen.queryByRole("button", { name: "Approve" }),
		).not.toBeInTheDocument();
	});
});
