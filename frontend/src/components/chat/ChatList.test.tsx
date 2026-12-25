/* eslint-disable max-lines */

import { ApiError, pinChat, unpinChat } from "@fastchat/shared/api";
import { MantineProvider } from "@mantine/core";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { type ReactElement, useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatsRepo } from "../../db/chatsRepo.ts";
import { resetAllDBs, setActiveAccountKey } from "../../db/init.ts";
import { messagesRepo } from "../../db/messagesRepo.ts";
import { useChatList } from "../../hooks/useChatList.ts";
import type { Chat } from "../../types/api.ts";
import { ChatList } from "./ChatList.tsx";

function renderChatList(ui: ReactElement) {
	return render(<MantineProvider>{ui}</MantineProvider>);
}

vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();
	return { ...actual, pinChat: vi.fn(), unpinChat: vi.fn() };
});

const STRINGS: Record<string, string> = {
	"chat.favorites": "Избранное",
	"chat.channelFallback": "Канал",
	"chat.noChats": "Нет чатов",
	"chat.you": "Вы",
	"chat.pin": "Закрепить",
	"chat.unpin": "Открепить",
	"chat.pinned": "Закреплён",
	"chat.pinLimitReached": "Не более 5 чатов",
	"chat.pinFailed": "Не удалось закрепить",
	"chat.encryptedMessage": "Зашифрованное сообщение",
	"chat.unknownMessage": "Сообщение",
	"chat.photo": "Фото",
	"chat.video": "Видео",
	"chat.audio": "Аудио",
	"chat.file": "Файл",
	"chat.location": "Местоположение",
	"chat.unread": "Непрочитанные сообщения",
	"call.inProgress": "Идёт звонок",
};

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => STRINGS[key] ?? key,
	}),
}));

vi.mock("../../i18n.ts", async () => {
	const { setWebLocaleProvider, setWebTranslator } = await import(
		"../../i18nBridge.ts"
	);
	const t = (key: string) => STRINGS[key] ?? key;
	setWebTranslator(t);
	setWebLocaleProvider(() => "ru");
	return {
		default: { t },
		getCurrentLocale: () => "ru",
	};
});

vi.mock("../../hooks/useAuth.tsx", () => ({
	useAuth: () => ({
		activeAccount: {
			token: "test-token",
			user: { id: "alice:test", nick: "alice" },
		},
	}),
}));

const NOW = "2026-08-26T10:00:00.000Z";

function selfChat(userId: string, nick: string): Chat {
	return {
		id: `self-${userId}`,
		type: "self",
		name: "",
		ownerId: userId,
		members: [{ id: userId, nick }],
		createdAt: NOW,
	};
}

function privateChat(
	id: string,
	a: { id: string; nick: string; online?: boolean },
	b: { id: string; nick: string; online?: boolean },
): Chat {
	return {
		id,
		type: "private",
		name: "",
		ownerId: a.id,
		members: [a, b],
		createdAt: NOW,
	};
}

function ChatListHarness({ accountKey }: { accountKey: string }) {
	useEffect(() => {
		setActiveAccountKey(accountKey);
	}, [accountKey]);

	const { chats } = useChatList({ token: undefined });

	return (
		<ChatList
			chats={chats}
			activeChatId={null}
			userId={accountKey}
			onSelectChat={() => {}}
		/>
	);
}

beforeEach(async () => {
	setActiveAccountKey(null);
	await resetAllDBs();
});

describe("ChatList: exactly one Favorites chat", () => {
	it("shows only the active account's single Favorites chat", async () => {
		// Seed alice's account: self chat + a private chat with bob.
		setActiveAccountKey("alice:test");
		await chatsRepo.upsertMany([
			selfChat("alice:test", "alice"),
			privateChat(
				"alice-bob",
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob" },
			),
		]);

		// Seed bob's account: only his self chat.
		setActiveAccountKey("bob:test");
		await chatsRepo.upsertMany([selfChat("bob:test", "bob")]);

		const { rerender } = renderChatList(
			<ChatListHarness accountKey="bob:test" />,
		);

		// Exactly one Favorites chat for bob.
		const favorites = await screen.findAllByText("Избранное");
		expect(favorites).toHaveLength(1);

		// Alice's private chat must not leak into bob's list.
		expect(screen.queryByText("alice")).toBeNull();

		// Switch to alice: exactly one Favorites chat, hers.
		rerender(
			<MantineProvider>
				<ChatListHarness accountKey="alice:test" />
			</MantineProvider>,
		);

		const aliceFavorites = await screen.findAllByText("Избранное");
		expect(aliceFavorites).toHaveLength(1);
		expect(await screen.findByText("bob")).toBeInTheDocument();

		// Bob's self chat must not leak into alice's list.
		expect(screen.queryByText("alice")).toBeNull();
	});

	it("shows the empty state when the active account has no chats", async () => {
		setActiveAccountKey("carol:test");

		renderChatList(<ChatListHarness accountKey="carol:test" />);

		expect(await screen.findByText("Нет чатов")).toBeInTheDocument();
		expect(screen.queryByText("Избранное")).toBeNull();
	});
});

describe("ChatList: deleting a chat", () => {
	it("opens the menu on right click and deletes the chat", async () => {
		const chat = privateChat(
			"alice-bob",
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:test", nick: "bob" },
		);
		const onDeleteChat = vi.fn();
		renderChatList(
			<ChatList
				chats={[chat]}
				activeChatId={null}
				userId="alice:test"
				onSelectChat={() => {}}
				onDeleteChat={onDeleteChat}
			/>,
		);

		fireEvent.contextMenu(screen.getByText("bob"));
		fireEvent.click(await screen.findByText("chat.deleteChat"));

		expect(onDeleteChat).toHaveBeenCalledWith(chat);
	});

	it("does not offer deletion for the favorites chat", () => {
		const onDeleteChat = vi.fn();
		renderChatList(
			<ChatList
				chats={[selfChat("alice:test", "alice")]}
				activeChatId={null}
				userId="alice:test"
				onSelectChat={() => {}}
				onDeleteChat={onDeleteChat}
			/>,
		);

		fireEvent.contextMenu(screen.getByText("Избранное"));

		expect(screen.queryByText("chat.deleteChat")).toBeNull();
	});
});

describe("ChatList: identity and state", () => {
	it("marks the active chat for assistive technology", () => {
		const chat = privateChat(
			"alice-bob",
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:test", nick: "bob" },
		);
		renderChatList(
			<ChatList
				chats={[chat]}
				activeChatId="alice-bob"
				userId="alice:test"
				onSelectChat={() => {}}
			/>,
		);

		const row = screen.getByText("bob").closest("button");
		expect(row?.getAttribute("aria-current")).toBe("true");
	});

	it("titles channels by their own name, not by the owner", () => {
		const onSelectChat = vi.fn();
		const alice = { id: "alice:test", nick: "alice" };
		const bob = { id: "bob:test", nick: "bob" };
		const direct = privateChat("alice-bob", alice, bob);
		const publicChannel: Chat = {
			id: "channel-public",
			type: "channel",
			name: "Public News",
			ownerId: "alice:test",
			members: [alice, bob],
			encryptionMode: "server",
			username: "news",
			createdAt: NOW,
		};
		const privateChannel: Chat = {
			id: "channel-private",
			type: "channel",
			name: "Private News",
			ownerId: "alice:test",
			members: [alice, bob],
			encryptionMode: "e2ee",
			createdAt: NOW,
		};
		renderChatList(
			<ChatList
				chats={[direct, publicChannel, privateChannel]}
				activeChatId={null}
				userId="bob:test"
				onSelectChat={onSelectChat}
			/>,
		);

		expect(screen.getByText("Public News")).toBeInTheDocument();
		expect(screen.getByText("Private News")).toBeInTheDocument();
		// The direct chat is still titled with the owner's name; channels are
		// not.
		expect(screen.getAllByText("alice")).toHaveLength(1);
		expect(screen.getAllByTestId("chat-channel-icon")).toHaveLength(2);

		fireEvent.click(screen.getByText("Public News"));
		expect(onSelectChat).toHaveBeenCalledWith("channel-public");
	});

	it("disambiguates the same nick on different servers", () => {
		const first = privateChat(
			"alice-bob-1",
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:srv1", nick: "bob" },
		);
		const second = privateChat(
			"alice-bob-2",
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:srv2", nick: "bob" },
		);
		renderChatList(
			<ChatList
				chats={[first, second]}
				activeChatId={null}
				userId="alice:test"
				onSelectChat={() => {}}
			/>,
		);

		expect(screen.getByText("bob · srv1")).toBeTruthy();
		expect(screen.getByText("bob · srv2")).toBeTruthy();
	});
});

function todayAt(hours: number, minutes: number): string {
	const now = new Date();
	return new Date(
		now.getFullYear(),
		now.getMonth(),
		now.getDate(),
		hours,
		minutes,
	).toISOString();
}

type LastMessage = NonNullable<Chat["lastMessage"]>;

function lastMessage(overrides: Partial<LastMessage> = {}): LastMessage {
	return {
		id: "m1",
		fromId: "bob:test",
		createdAt: todayAt(10, 0),
		encrypted: false,
		kind: "text",
		...overrides,
	};
}

function aliceBob(extra: Partial<Chat> = {}): Chat {
	return {
		...privateChat(
			"alice-bob",
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:test", nick: "bob" },
		),
		...extra,
	};
}

function renderChat(chat: Chat) {
	return renderChatList(
		<ChatList
			chats={[chat]}
			activeChatId={null}
			userId="alice:test"
			onSelectChat={() => {}}
		/>,
	);
}

describe("ChatList: Telegram-like row", () => {
	it("shows the last message, its time and the unread badge", () => {
		renderChat(
			aliceBob({
				lastMessage: lastMessage({
					text: "Привет",
					createdAt: todayAt(9, 5),
				}),
				unreadCount: 3,
			}),
		);

		expect(screen.getByText("Привет")).toBeInTheDocument();
		expect(screen.getByText("09:05")).toBeInTheDocument();
		expect(screen.getByText("3")).toBeInTheDocument();
	});

	it("renders markdown as readable plain text in the preview", () => {
		renderChat(
			aliceBob({
				lastMessage: lastMessage({ text: "**Привет** _мир_ `код`" }),
			}),
		);

		expect(screen.getByText("Привет мир код")).toBeInTheDocument();
	});

	it("prefixes a group message with its author", () => {
		renderChat(
			aliceBob({
				type: "group",
				name: "Team",
				lastMessage: lastMessage({ text: "Привет" }),
			}),
		);

		expect(screen.getByText("bob: Привет")).toBeInTheDocument();
	});

	it("prefixes my own message with the local word", () => {
		renderChat(
			aliceBob({
				lastMessage: lastMessage({ fromId: "alice:test", text: "Привет" }),
			}),
		);

		expect(screen.getByText("Вы: Привет")).toBeInTheDocument();
	});

	it("renders media as a localized label", () => {
		renderChat(aliceBob({ lastMessage: lastMessage({ kind: "photo" }) }));

		expect(screen.getByText("Фото")).toBeInTheDocument();
	});

	it("falls back to the encrypted placeholder without a local copy", () => {
		renderChat(
			aliceBob({
				lastMessage: lastMessage({
					id: "missing-message",
					encrypted: true,
				}),
			}),
		);

		expect(screen.getByText("Зашифрованное сообщение")).toBeInTheDocument();
	});

	it("resolves the decrypted text from the local history", async () => {
		setActiveAccountKey("alice:test");
		const createdAt = todayAt(10, 0);
		await messagesRepo.upsert({
			id: "m1",
			chatId: "alice-bob",
			fromId: "bob:test",
			fromNick: "bob",
			text: "локальный секрет",
			createdAt,
		});
		renderChat(
			aliceBob({
				lastMessage: lastMessage({ createdAt, encrypted: true }),
			}),
		);

		expect(await screen.findByText("локальный секрет")).toBeInTheDocument();
	});

	it("replaces the placeholder when the local message arrives later", async () => {
		setActiveAccountKey("alice:test");
		const createdAt = todayAt(10, 0);
		renderChat(
			aliceBob({
				lastMessage: lastMessage({
					id: "late-message",
					createdAt,
					encrypted: true,
				}),
			}),
		);

		expect(screen.getByText("Зашифрованное сообщение")).toBeInTheDocument();

		await act(async () => {
			await messagesRepo.upsert({
				id: "late-message",
				chatId: "alice-bob",
				fromId: "bob:test",
				fromNick: "bob",
				text: "пришло позже",
				createdAt,
			});
		});

		expect(await screen.findByText("пришло позже")).toBeInTheDocument();
	});

	it("hides the badge at zero and caps it at 99+", () => {
		renderChat(aliceBob({ unreadCount: 0 }));
		expect(screen.queryByLabelText("Непрочитанные сообщения")).toBeNull();

		renderChat(aliceBob({ unreadCount: 120 }));
		expect(screen.getByText("99+")).toBeInTheDocument();
	});

	it("shows a pin icon on a pinned chat", () => {
		renderChat(aliceBob({ pinnedAt: "2026-01-01T00:00:00Z" }));

		expect(screen.getByTestId("chat-pin-icon")).toBeInTheDocument();
	});

	it("puts the online dot on a private avatar only", () => {
		const onlineMember = { id: "bob:test", nick: "bob", online: true };
		renderChatList(
			<ChatList
				chats={[
					{
						...aliceBob(),
						members: [{ id: "alice:test", nick: "alice" }, onlineMember],
					},
					{
						...aliceBob({
							id: "group-1",
							type: "group",
							name: "Team",
							members: [{ id: "alice:test", nick: "alice" }, onlineMember],
						}),
					},
				]}
				activeChatId={null}
				userId="alice:test"
				onSelectChat={() => {}}
			/>,
		);

		expect(screen.getAllByLabelText("online")).toHaveLength(1);
	});

	it("orders pinned chats first and then by the last activity", () => {
		const older = aliceBob({
			id: "older",
			lastMessage: lastMessage({ createdAt: "2026-01-01T00:00:00Z" }),
		});
		const newer = aliceBob({
			id: "newer",
			lastMessage: lastMessage({ createdAt: "2026-02-01T00:00:00Z" }),
		});
		const pinned = aliceBob({
			id: "pinned",
			pinnedAt: "2026-03-01T00:00:00Z",
		});
		const { container } = renderChatList(
			<ChatList
				chats={[older, newer, pinned]}
				activeChatId={null}
				userId="alice:test"
				onSelectChat={() => {}}
			/>,
		);

		const ids = Array.from(
			container.querySelectorAll("[data-chat-id]"),
			(element) => element.getAttribute("data-chat-id"),
		);
		expect(ids).toEqual(["pinned", "newer", "older"]);
	});
});

describe("ChatList: pinning", () => {
	it("pins a chat from the context menu", async () => {
		setActiveAccountKey("alice:test");
		const chat = aliceBob();
		await chatsRepo.upsert(chat);
		vi.mocked(pinChat).mockResolvedValue({ status: "pinned" });

		renderChat(chat);
		fireEvent.contextMenu(screen.getByText("bob"));
		fireEvent.click(await screen.findByText("Закрепить"));

		await waitFor(() => {
			expect(pinChat).toHaveBeenCalledWith("test-token", "alice-bob");
		});
		expect((await chatsRepo.getById("alice-bob"))?.pinnedAt).not.toBeNull();
	});

	it("unpins a pinned chat from the context menu", async () => {
		setActiveAccountKey("alice:test");
		const chat = aliceBob({ pinnedAt: "2026-01-01T00:00:00Z" });
		await chatsRepo.upsert(chat);
		vi.mocked(unpinChat).mockResolvedValue({ status: "unpinned" });

		renderChat(chat);
		fireEvent.contextMenu(screen.getByText("bob"));
		fireEvent.click(await screen.findByText("Открепить"));

		await waitFor(() => {
			expect(unpinChat).toHaveBeenCalledWith("test-token", "alice-bob");
		});
		expect((await chatsRepo.getById("alice-bob"))?.pinnedAt).toBeNull();
	});

	it("rolls back and reports the pin limit", async () => {
		setActiveAccountKey("alice:test");
		const chat = aliceBob();
		await chatsRepo.upsert(chat);
		vi.mocked(pinChat).mockRejectedValue(
			new ApiError(409, "http 409: pin limit"),
		);
		const listener = vi.fn();
		window.addEventListener("app:notification", listener);

		renderChat(chat);
		fireEvent.contextMenu(screen.getByText("bob"));
		fireEvent.click(await screen.findByText("Закрепить"));

		await waitFor(() => {
			expect(listener).toHaveBeenCalled();
		});
		expect((await chatsRepo.getById("alice-bob"))?.pinnedAt).toBeNull();
		window.removeEventListener("app:notification", listener);
	});
});

describe("ChatList: group call badge", () => {
	it("marks a running call without touching the unread badge", () => {
		const group: Chat = {
			...privateChat(
				"group-1",
				{ id: "alice:test", nick: "alice" },
				{ id: "bob:test", nick: "bob" },
			),
			type: "group",
			name: "Team",
			unreadCount: 2,
			activeGroupCall: {
				id: "gc1",
				chatId: "group-1",
				room: "chat:group-1",
				status: "active",
				startedBy: "bob:test",
				startedAt: NOW,
				participantCount: 2,
				peakParticipants: 2,
			},
		};

		renderChatList(
			<ChatList
				chats={[group]}
				activeChatId={null}
				userId="alice:test"
				onSelectChat={() => {}}
			/>,
		);

		expect(screen.getByTestId("chat-call-badge")).toBeTruthy();
		expect(screen.getByLabelText(STRINGS["chat.unread"])).toHaveTextContent(
			"2",
		);
	});
});
