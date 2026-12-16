import {
	createMemoryHistory,
	createRouter,
	RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routeTree } from "../routeTree.gen.ts";

// The real module supplies ApiError: the call hook tells the refusals of the
// server by the type of the error, and a mock without the class would crash
// on the check instead of showing the notification.
vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const { ApiError } =
		await importOriginal<typeof import("@fastchat/shared/api")>();

	return {
		ApiError,
		getMyProfile: vi.fn(() =>
			Promise.resolve({
				user: { id: "me:test", nick: "me", online: true },
			}),
		),
		sendCode: vi.fn(),
		verifyCode: vi.fn(),
		completeRegistration: vi.fn(),
		getConfig: vi.fn(() =>
			Promise.resolve({ messageEditTTL: 60, messageDeleteTTL: 120 }),
		),
		getThreads: vi.fn(() => Promise.resolve({ threads: [] })),
		getThreadMessages: vi.fn(() => Promise.resolve({ messages: [] })),
		getMessages: vi.fn(() => Promise.resolve({ messages: [] })),
		searchUsers: vi.fn(() => Promise.resolve({ users: [] })),
		searchChannels: vi.fn(() => Promise.resolve({ channels: [] })),
		subscribeChannelByHandle: vi.fn(),
		previewInvite: vi.fn(() =>
			Promise.resolve({
				preview: {
					token: "invite-token",
					chatId: "ch1",
					name: "News",
					memberCount: 1,
				},
			}),
		),
		joinInvite: vi.fn(() =>
			Promise.resolve({
				chat: {
					id: "ch1",
					type: "channel",
					name: "News",
					ownerId: "owner:test",
					members: [{ id: "alice:test", nick: "alice" }],
					createdAt: "2026-01-01T00:00:00Z",
				},
			}),
		),
		createChat: vi.fn(),
		uploadPublicKey: vi.fn(),
		getPublicKey: vi.fn(),
		getKeyBackup: vi.fn(() => {
			throw new Error("http 404: no key backup");
		}),
		setKeyBackup: vi.fn(),
		deleteKeyBackup: vi.fn(),
		getIceServers: vi.fn(() => Promise.resolve({ stun: [], turn: [] })),
		startCall: vi.fn(() =>
			Promise.resolve({ callId: "c-1", state: "ringing" }),
		),
		acceptCall: vi.fn(() =>
			Promise.resolve({ callId: "c-1", state: "active" }),
		),
		rejectCall: vi.fn(() => Promise.resolve({ status: "ok" })),
		hangupCall: vi.fn(() => Promise.resolve({ status: "ok" })),
		hangupCallOnLeave: vi.fn(() => Promise.resolve({ status: "ok" })),
		sendCallIce: vi.fn(() => Promise.resolve({ status: "ok" })),
		getCurrentCall: vi.fn(() => Promise.reject(new Error("http 404"))),
	};
});

vi.mock("../hooks/useSse.ts", () => ({
	useSse: vi.fn(),
}));

vi.mock("@fastchat/shared/sync/syncEngine", () => ({
	registerBackgroundSync: vi.fn(),
	setTokenProvider: vi.fn(),
	retryFailedOps: vi.fn(async () => {}),
	scheduleSync: vi.fn(),
	getSyncState: () => "idle" as const,
	subscribeSyncState: () => () => {},
}));

vi.mock("react-virtuoso", () => ({
	Virtuoso: ({ data }: { data: unknown[] }) => (
		<div data-testid="virtuoso">{data.length}</div>
	),
}));

vi.mock("../components/chat/AudioPlayerBar.tsx", () => ({
	AudioPlayerBar: () => null,
}));

const SELECT_PROMPT = /selectPrompt|Select/;
const JOIN_BUTTON_RE = /Join|Присоединиться/;
const CREATE_GROUP_RE = /Create group/;

vi.setConfig({ testTimeout: 60000 });

function seedAccount() {
	localStorage.setItem(
		"accounts",
		JSON.stringify([
			{
				token: "tok",
				user: { id: "alice:test", nick: "alice" },
				email: "a@example.com",
				expiresAt: "2027-01-01T00:00:00Z",
			},
		]),
	);
	sessionStorage.setItem("activeToken", "tok");
}

const FIND_OPTIONS = { timeout: 30000 };

function renderAt(path: string) {
	const router = createRouter({
		routeTree,
		history: createMemoryHistory({ initialEntries: [path] }),
	});
	render(<RouterProvider router={router} />);
	return router;
}

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	vi.clearAllMocks();
	Object.defineProperty(navigator, "serviceWorker", {
		value: { addEventListener: () => {}, removeEventListener: () => {} },
		configurable: true,
	});
	Object.defineProperty(document, "fonts", {
		value: { addEventListener: () => {}, removeEventListener: () => {} },
		configurable: true,
	});
});

describe("routes", () => {
	it("redirects anonymous visitors to login", async () => {
		renderAt("/chat");

		expect(
			await screen.findByDisplayValue("", undefined, FIND_OPTIONS),
		).toBeTruthy();
	});

	it("serves the login page directly", async () => {
		renderAt("/login");

		expect(
			await screen.findByDisplayValue("", undefined, FIND_OPTIONS),
		).toBeTruthy();
	});

	it("sends logged-in users from index to chat", async () => {
		seedAccount();
		const router = renderAt("/");

		// The route redirects; the page itself may mount slowly under load.
		await waitFor(
			() => {
				expect(router.state.location.pathname).toBe("/chat");
			},
			{ timeout: 15000 },
		);
	});

	it("opens the chat page with a session", async () => {
		seedAccount();
		const router = renderAt("/chat");

		await screen.findByText(SELECT_PROMPT, undefined, FIND_OPTIONS);
		expect(router.state.location.pathname).toBe("/chat");
	});

	it("serves a direct chat path", async () => {
		seedAccount();
		const router = renderAt("/chat/@bob");

		await screen.findByText(SELECT_PROMPT, undefined, FIND_OPTIONS);
		expect(router.state.location.pathname).toBe("/chat/@bob");
	});

	it("serves the favorites path", async () => {
		seedAccount();
		const router = renderAt("/favorite");

		await screen.findByText(SELECT_PROMPT, undefined, FIND_OPTIONS);
		expect(router.state.location.pathname).toBe("/favorite");
	});

	it("keeps the chat page mounted when switching chat routes", async () => {
		seedAccount();
		const router = renderAt("/chat");

		const createGroup = await screen.findByRole(
			"button",
			{ name: CREATE_GROUP_RE },
			FIND_OPTIONS,
		);
		fireEvent.click(createGroup);
		expect(
			await screen.findByRole("dialog", { name: CREATE_GROUP_RE }),
		).toBeTruthy();

		await router.navigate({ to: "/favorite" });
		await waitFor(() => {
			expect(router.state.location.pathname).toBe("/favorite");
		});
		// A route-level ChatPage would have unmounted and lost the open modal.
		expect(screen.getByRole("dialog", { name: CREATE_GROUP_RE })).toBeTruthy();
	});

	it("serves a channel path", async () => {
		seedAccount();
		const router = renderAt("/channel/ch1");

		await screen.findByText(SELECT_PROMPT, undefined, FIND_OPTIONS);
		expect(router.state.location.pathname).toBe("/channel/ch1");
	});

	it("joins an invite and opens the channel route", async () => {
		seedAccount();
		const router = renderAt("/join/invite-token");

		const join = await screen.findByRole(
			"button",
			{ name: JOIN_BUTTON_RE },
			FIND_OPTIONS,
		);
		fireEvent.click(join);

		await waitFor(
			() => {
				expect(router.state.location.pathname).toBe("/channel/ch1");
			},
			{ timeout: 15000 },
		);
	});

	it("logs in and lands on chat", async () => {
		const { sendCode, verifyCode } = await import("@fastchat/shared/api");
		vi.mocked(sendCode).mockResolvedValue({ status: "ok" });
		vi.mocked(verifyCode).mockResolvedValue({
			isNew: false,
			user: { id: "a:test", nick: "alice", online: true },
			token: "tok",
			expiresAt: "2027-01-01T00:00:00Z",
		});
		renderAt("/login");

		const input = await screen.findByDisplayValue("");
		fireEvent.change(input, { target: { value: "a@example.com" } });
		const buttons = [...document.querySelectorAll("button")];
		fireEvent.click(buttons[buttons.length - 1]);

		const code = await screen.findByDisplayValue("");
		fireEvent.change(code, { target: { value: "123456" } });
		fireEvent.click(
			[...document.querySelectorAll("button")].pop() as HTMLButtonElement,
		);

		await screen.findByText(SELECT_PROMPT, undefined, FIND_OPTIONS);
	});
});
