import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setActiveAccountKey } from "../../db/init.ts";
import { messagesRepo } from "../../db/messagesRepo.ts";
import { useMessages } from "../../hooks/useMessages.ts";
import type { FileInfo, Message } from "../../types/api.ts";
import { MessageList } from "./MessageList.tsx";

const MESSAGE_TEXT_REGEX = /old message|new message/;
const TIME_REGEX = /\d{1,2}:\d{2}/;

function renderMessageList(ui: ReactElement) {
	return render(<MantineProvider>{ui}</MantineProvider>);
}

// Render Virtuoso as a plain list so item DOM order is deterministic.
vi.mock("react-virtuoso", () => ({
	Virtuoso: ({
		data,
		itemContent,
		components,
	}: {
		data: Array<{ key?: string; type: string }>;
		itemContent: (index: number, entry: unknown) => React.ReactNode;
		components?: { Header?: React.ReactNode };
	}) => (
		<div data-testid="message-list">
			{components?.Header}
			{data.map((entry, i) => (
				<div key={entry?.key ?? i} data-item-index={i}>
					{itemContent(i, entry)}
				</div>
			))}
		</div>
	),
}));

// useMessages.loadMore hits the API on mount; stub it out — ordering
// comes from the local cache, not the network.
vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();
	return {
		...actual,
		getMessages: () => Promise.resolve({ messages: [], nextCursor: null }),
	};
});

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../i18n.ts", () => ({
	default: {
		t: (key: string) => key,
	},
	getCurrentLocale: () => "ru",
}));

vi.mock("../../hooks/useAuth.tsx", () => ({
	useAuth: () => ({
		activeAccount: {
			token: "test-token",
			user: { id: "alice:test", nick: "alice" },
		},
	}),
}));

function msg(
	id: string,
	createdAt: string,
	text: string,
	files?: FileInfo[],
): Message {
	return {
		id,
		chatId: "chat-1",
		fromId: "alice:test",
		fromNick: "alice",
		text,
		createdAt,
		files,
	};
}

const FILE_INFO: FileInfo = {
	id: "file-1",
	mimeType: "application/pdf",
	size: 1024,
	originalName: "doc.pdf",
	fileType: "file",
	url: "/api/files/file-1",
};

function MessagesHarness() {
	const { messages } = useMessages({ token: "test-token", chatId: "chat-1" });

	return (
		<MessageList
			messages={messages}
			userId="alice:test"
			chatId="chat-1"
			token="test-token"
			onDelete={() => {}}
			onStartEdit={() => {}}
			editTTL={300}
			deleteTTL={300}
		/>
	);
}

beforeEach(() => {
	setActiveAccountKey("alice:test");
});

describe("MessageList ordering", () => {
	it("renders a message sent in the same second as previous ones as the last row", async () => {
		// Server (RFC3339Nano) message at exact second, and a newer
		// client (toISOString) message at 973ms of the same second.
		const older = msg("old-msg", "2026-08-26T14:45:09Z", "old message");
		const newer = msg("new-msg", "2026-08-26T14:45:09.973Z", "new message");

		await messagesRepo.upsertMany([newer, older]);

		renderMessageList(<MessagesHarness />);

		await screen.findByText("new message");

		const rows = screen.getAllByText(MESSAGE_TEXT_REGEX);
		expect(rows).toHaveLength(2);
		expect(rows[0]).toHaveTextContent("old message");
		expect(rows[1]).toHaveTextContent("new message");
	});
});

describe("MessageList attachment-only messages", () => {
	it("still renders a timestamp for a file-only message", async () => {
		const fileOnly = msg("file-msg", "2026-08-26T14:45:09.973Z", "", [
			FILE_INFO,
		]);

		await messagesRepo.upsertMany([fileOnly]);

		renderMessageList(<MessagesHarness />);

		await screen.findByText("doc.pdf");

		const bubble = document.querySelector('[data-message-id="file-msg"]');
		expect(bubble).not.toBeNull();
		expect(bubble?.textContent).toMatch(TIME_REGEX);
	});
});

describe("MessageList encryption indicator", () => {
	it("shows an open lock icon for a legacy (unencrypted) message", async () => {
		const legacy = msg("legacy-msg", "2026-08-26T14:45:09.973Z", "old text");
		await messagesRepo.upsertMany([legacy]);

		renderMessageList(<MessagesHarness />);

		await screen.findByText("old text");
		expect(screen.getByLabelText("message.notEncrypted")).toBeTruthy();
	});

	it("does not show the lock icon for an encrypted message", async () => {
		const enc = msg("enc-msg", "2026-08-26T14:45:09.973Z", "secret");
		enc.encrypted = true;
		await messagesRepo.upsertMany([enc]);

		renderMessageList(<MessagesHarness />);

		// No key in the test env, so an encrypted message renders an
		// undecryptable placeholder — but it must NOT get the open-lock
		// "not encrypted" indicator.
		await screen.findByText("message.undecryptable");
		const bubble = document.querySelector('[data-message-id="enc-msg"]');
		expect(bubble).not.toBeNull();
		expect(
			bubble?.querySelector('[aria-label="message.notEncrypted"]'),
		).toBeNull();
	});

	it("renders the undecryptable placeholder with a distinct closed-lock style", async () => {
		const enc = msg("enc-msg", "2026-08-26T14:45:09.973Z", "secret");
		enc.encrypted = true;
		await messagesRepo.upsertMany([enc]);

		renderMessageList(<MessagesHarness />);

		const placeholder = await screen.findByText("message.undecryptable");
		// Distinct styling: italic + a closed-lock icon.
		expect(placeholder).toHaveStyle({ "font-style": "italic" });
		const bubble = document.querySelector('[data-message-id="enc-msg"]');
		expect(bubble?.querySelector("svg")).not.toBeNull();
	});
});

describe("MessageList identity change notice", () => {
	it("renders a notice before the first message with a changed signing key", () => {
		renderMessageList(
			<MessageList
				messages={[
					{
						...msg("m1", "2026-08-26T14:45:09.000Z", "before"),
						senderIdentityKey: "first-key",
					},
					{
						...msg("m2", "2026-08-26T14:46:09.000Z", "after"),
						senderIdentityKey: "second-key",
					},
				]}
				userId="alice:test"
				chatId="chat-1"
				token="test-token"
				onDelete={() => {}}
				onStartEdit={() => {}}
				editTTL={300}
				deleteTTL={300}
			/>,
		);

		const notice = screen.getByTestId("identity-change-notice");
		expect(notice.textContent).toContain("message.signingKeyChanged");
		expect(notice.textContent).toMatch(TIME_REGEX);
		const rows = [...document.querySelectorAll(".message-row")];
		const beforeRow = rows.find((row) => row.textContent?.includes("before"));
		const afterRow = rows.find((row) => row.textContent?.includes("after"));
		expect(beforeRow).toBeTruthy();
		expect(afterRow).toBeTruthy();
		expect(
			(afterRow as Element).compareDocumentPosition(notice) &
				Node.DOCUMENT_POSITION_PRECEDING,
		).toBeTruthy();
		expect(
			(beforeRow as Element).compareDocumentPosition(notice) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});
});

describe("MessageList group author labels", () => {
	function renderGroup(
		messages: Message[],
		authorNames: Record<string, string>,
	) {
		return renderMessageList(
			<MessageList
				messages={messages}
				userId="alice:test"
				chatId="chat-1"
				token="test-token"
				onDelete={() => {}}
				onStartEdit={() => {}}
				editTTL={300}
				deleteTTL={300}
				showAuthorForGroup
				authorNames={authorNames}
			/>,
		);
	}

	function messageFromBob(): Message {
		return {
			...msg("m1", "2026-08-26T14:45:09.973Z", "hello"),
			fromId: "bob:test",
			fromNick: "bob",
		};
	}

	it("labels the author with the display name of the member", () => {
		renderGroup([messageFromBob()], { "bob:test": "Bob B." });

		// The label is a display name, not a handle: no "@" prefix.
		expect(document.body.textContent).toContain("Bob B.");
		expect(document.body.textContent).not.toContain("@Bob B.");
	});

	it("falls back to the message nick for an unknown author", () => {
		renderGroup([messageFromBob()], {});

		expect(document.body.textContent).toContain("bob");
		expect(document.body.textContent).not.toContain("@bob");
	});
});
