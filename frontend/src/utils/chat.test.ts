import { describe, expect, it, vi } from "vitest";
import type { Chat } from "../types/api.ts";

vi.mock("../i18n.ts", () => ({
	default: {
		t: (key: string, _options?: { lng?: string }) => {
			const map: Record<string, string> = {
				"date.today": "Today",
				"date.yesterday": "Yesterday",
				"chat.unknownUser": "Unknown",
				"chat.groupFallback": "Group",
				"chat.channelFallback": "Channel",
				"chat.yesterday": "Yesterday",
				"chat.status.online": "online",
				"chat.status.offline": "offline",
				"chat.lastSeen.recent": "last seen recently",
				"chat.lastSeen.today": "last seen today",
				"chat.lastSeen.yesterday": "last seen yesterday",
				"chat.lastSeen.days": "last seen a few days ago",
				"chat.lastSeen.longAgo": "last seen a while ago",
			};
			return map[key] ?? key;
		},
	},
}));

const i18n = (await import("../i18n.ts")).default;
const { setWebTranslator, setWebLocaleProvider } = await import(
	"../i18nBridge.ts"
);
setWebTranslator(
	(key, options) => i18n.t(key, options as never) as unknown as string,
);
setWebLocaleProvider(() => "ru");
const {
	otherNick,
	extractCodeText,
	chatTitle,
	chatPath,
	chatFromPath,
	privateChatRef,
	formatCoords,
	formatChatTime,
	formatLastSeen,
	memberStatus,
	memberDisplayName,
	compareChats,
	openStreetMapURL,
} = await import("./chat.ts");

describe("otherNick", () => {
	it("returns the other member's nick", () => {
		const members = [
			{ id: "alice:test", nick: "alice" },
			{ id: "bob:test", nick: "bob" },
		];
		expect(otherNick(members, "alice:test")).toBe("bob");
	});

	it("returns Unknown when no other member found", () => {
		const members = [{ id: "alice:test", nick: "alice" }];
		expect(otherNick(members, "alice:test")).toBe("Unknown");
	});

	it("returns Unknown for empty members", () => {
		expect(otherNick([], "alice:test")).toBe("Unknown");
	});
});

describe("formatCoords", () => {
	it("formats coordinates with 6 decimal places", () => {
		expect(formatCoords({ lat: 51.505, lng: -0.09 })).toBe(
			"51.505000, -0.090000",
		);
	});

	it("keeps negative latitude formatting", () => {
		expect(formatCoords({ lat: -33.8688, lng: 151.2093 })).toBe(
			"-33.868800, 151.209300",
		);
	});

	it("keeps negative longitude formatting", () => {
		expect(formatCoords({ lat: 40.7128, lng: -74.006 })).toBe(
			"40.712800, -74.006000",
		);
	});
});

describe("formatCoords invalid", () => {
	it("returns a placeholder for NaN", () => {
		expect(formatCoords({ lat: Number.NaN, lng: 0 })).toBe("—");
	});

	it("returns a placeholder for string coords from the server", () => {
		expect(formatCoords({ lat: "51.5" as unknown as number, lng: -0.09 })).toBe(
			"—",
		);
	});

	it("returns a placeholder for out-of-range coords", () => {
		expect(formatCoords({ lat: 200, lng: 0 })).toBe("—");
	});
});

describe("extractCodeText elements", () => {
	it("extracts from React-element-like objects", () => {
		expect(extractCodeText({ props: { children: ["a", "b"] } })).toBe("ab");
	});

	it("returns empty for nullish", () => {
		expect(extractCodeText(null)).toBe("");
		expect(extractCodeText(undefined)).toBe("");
	});
});

describe("openStreetMapURL", () => {
	it("builds an OSM URL with mlat/mlon and map hash", () => {
		expect(openStreetMapURL({ lat: 51.505, lng: -0.09 })).toBe(
			"https://www.openstreetmap.org/?mlat=51.505&mlon=-0.09#map=17/51.505/-0.09",
		);
	});

	it("preserves sign on negative coordinates", () => {
		expect(openStreetMapURL({ lat: -33.8688, lng: 151.2093 })).toBe(
			"https://www.openstreetmap.org/?mlat=-33.8688&mlon=151.2093#map=17/-33.8688/151.2093",
		);
	});
});

describe("extractCodeText", () => {
	it("returns string directly", () => {
		expect(extractCodeText("hello")).toBe("hello");
	});

	it("joins array of children", () => {
		expect(extractCodeText(["hello", " ", "world"])).toBe("hello world");
	});

	it("converts non-string to string", () => {
		expect(extractCodeText(42)).toBe("42");
	});
});

describe("chatTitle", () => {
	it("returns other nick for private chat", () => {
		const chat = {
			id: "c1",
			type: "private" as const,
			name: "",
			ownerId: "",
			members: [
				{ id: "alice", nick: "alice" },
				{ id: "bob", nick: "bob" },
			],
			createdAt: "",
		};
		expect(chatTitle(chat, "alice")).toBe("bob");
	});

	it("prefers the display name and falls back to the nick", () => {
		const chat = {
			id: "c1",
			type: "private" as const,
			name: "",
			ownerId: "",
			members: [
				{ id: "alice", nick: "alice" },
				{ id: "bob", nick: "bob", displayName: "Bob B." },
			],
			createdAt: "",
		};
		expect(memberDisplayName(chat.members[1])).toBe("Bob B.");
		expect(chatTitle(chat, "alice")).toBe("Bob B.");

		expect(
			memberDisplayName({ id: "bot", nick: "weather_bot", displayName: " " }),
		).toBe("weather_bot");

		expect(
			memberDisplayName({
				id: "bot",
				nick: "unresolved:peer.test",
				displayName: "",
				username: "remote_bot",
			}),
		).toBe("remote_bot");
	});

	it("returns group name for group chat", () => {
		const chat = {
			id: "c1",
			type: "group" as const,
			name: "Team",
			ownerId: "alice",
			members: [
				{ id: "alice", nick: "alice" },
				{ id: "bob", nick: "bob" },
			],
			createdAt: "",
		};
		expect(chatTitle(chat, "alice")).toBe("Team");
	});

	it("falls back to 'Group' when group name is empty", () => {
		const chat = {
			id: "c1",
			type: "group" as const,
			name: "",
			ownerId: "alice",
			members: [{ id: "alice", nick: "alice" }],
			createdAt: "",
		};
		expect(chatTitle(chat, "alice")).toBe("Group");
	});

	it("uses the channel name for public and private channels", () => {
		for (const mode of ["server", "e2ee"] as const) {
			const chat = {
				id: "ch1",
				type: "channel" as const,
				name: "News",
				ownerId: "alice",
				encryptionMode: mode,
				username: mode === "server" ? "news" : undefined,
				members: [
					{ id: "alice", nick: "alice" },
					{ id: "bob", nick: "bob" },
				],
				createdAt: "",
			};
			expect(chatTitle(chat, "bob")).toBe("News");
		}
	});

	it("falls back to 'Channel' when a channel name is empty", () => {
		const chat = {
			id: "ch1",
			type: "channel" as const,
			name: "",
			ownerId: "alice",
			members: [{ id: "alice", nick: "alice" }],
			createdAt: "",
		};
		expect(chatTitle(chat, "alice")).toBe("Channel");
	});
});

const privateChat: Chat = {
	id: "c1",
	type: "private",
	name: "",
	ownerId: "",
	members: [
		{ id: "alice", nick: "alice" },
		{ id: "root_bot", nick: "Root Bot", username: "root_bot" },
	],
	createdAt: "",
};

describe("chat paths", () => {
	it("builds a shareable path from the other member's username", () => {
		expect(privateChatRef(privateChat, "alice")).toBe("root_bot");
		expect(chatPath(privateChat, "alice")).toBe("/chat/root_bot");
	});

	it("uses the id when the other member has no username", () => {
		const chat = {
			...privateChat,
			members: [
				{ id: "alice", nick: "alice" },
				{ id: "bob:test", nick: "bob" },
			],
		};
		expect(chatPath(chat, "alice")).toBe("/chat/bob%3Atest");
	});

	it("uses dedicated paths for groups and favorites", () => {
		const group = { ...privateChat, id: "g:1", type: "group" as const };
		const self = { ...privateChat, id: "s:1", type: "self" as const };
		expect(chatPath(group, "alice")).toBe("/group/g%3A1");
		expect(chatPath(self, "alice")).toBe("/favorite");
	});

	it("resolves a path back to the chat", () => {
		const chats = [privateChat];
		expect(chatFromPath("/chat/@root_bot", chats, "alice")).toBe(privateChat);
		expect(chatFromPath("/chat/%40root_bot", chats, "alice")).toBe(privateChat);
		expect(chatFromPath("/chat/root_bot", chats, "alice")).toBe(privateChat);
		expect(chatFromPath("/chat/unknown", chats, "alice")).toBeUndefined();
		expect(chatFromPath("/chat", chats, "alice")).toBeUndefined();
	});

	it("resolves groups and favorites", () => {
		const group: Chat = { ...privateChat, id: "g:1", type: "group" };
		const self: Chat = { ...privateChat, id: "s:1", type: "self" };
		expect(chatFromPath("/group/g%3A1", [group], "alice")).toBe(group);
		expect(chatFromPath("/favorite", [self], "alice")).toBe(self);
	});

	it("gives channels their own path and never a direct-chat path", () => {
		const channel: Chat = {
			...privateChat,
			id: "ch:1",
			type: "channel",
			name: "News",
		};
		expect(chatPath(channel, "alice")).toBe("/channel/ch%3A1");
		expect(chatPath(channel, "alice")).not.toContain("/chat/");
		expect(
			chatFromPath("/channel/ch%3A1", [channel, privateChat], "alice"),
		).toBe(channel);
		// The old direct-chat address still resolves the private dialog, not
		// the channel that also contains the same peer.
		expect(
			chatFromPath("/chat/root_bot", [channel, privateChat], "alice"),
		).toBe(privateChat);
	});
});

describe("formatChatTime", () => {
	const now = new Date(2026, 11, 2, 15, 30);
	const iso = (
		year: number,
		month: number,
		day: number,
		hours = 12,
		minutes = 0,
	) => new Date(year, month, day, hours, minutes).toISOString();

	it("shows the clock time in the interface locale for today", () => {
		expect(formatChatTime(iso(2026, 11, 2, 9, 5), "ru", now)).toBe("09:05");

		// The feed and the chat list must not disagree on 12h vs 24h.
		const expected = new Intl.DateTimeFormat("en", {
			hour: "2-digit",
			minute: "2-digit",
		}).format(new Date(2026, 11, 2, 9, 5));
		expect(formatChatTime(iso(2026, 11, 2, 9, 5), "en", now)).toBe(expected);
	});

	it("shows yesterday as a word in the interface locale", () => {
		const spy = vi.spyOn(i18n, "t");
		expect(formatChatTime(iso(2026, 11, 1, 23, 59), "ru", now)).toBe(
			"Yesterday",
		);
		expect(spy).toHaveBeenCalledWith("chat.yesterday", { lng: "ru" });
		spy.mockRestore();
	});

	it("shows a date instead of a clock time for a future timestamp", () => {
		// Clock skew must not render a future date as the current time.
		expect(formatChatTime(iso(2026, 11, 5, 9, 5), "ru", now)).toBe("05.12");
	});

	it("shows a short weekday within the last six days", () => {
		const expected = new Intl.DateTimeFormat("ru", {
			weekday: "short",
		}).format(new Date(2026, 10, 28));
		expect(formatChatTime(iso(2026, 10, 28), "ru", now)).toBe(expected);
	});

	it("still shows a weekday on the sixth day", () => {
		const expected = new Intl.DateTimeFormat("en", {
			weekday: "short",
		}).format(new Date(2026, 10, 26));
		expect(formatChatTime(iso(2026, 10, 26), "en", now)).toBe(expected);
	});

	it("shows dd.MM for an older date of this year", () => {
		expect(formatChatTime(iso(2026, 10, 25), "ru", now)).toBe("25.11");
	});

	it("adds the year for a date of another year", () => {
		expect(formatChatTime(iso(2025, 11, 30), "ru", now)).toBe("30.12.2025");
	});

	it("keeps an unparsable value as is", () => {
		expect(formatChatTime("not-a-date", "ru", now)).toBe("not-a-date");
	});
});

describe("compareChats", () => {
	const base: Chat = {
		id: "chat",
		type: "private",
		name: "",
		ownerId: "alice:test",
		members: [],
		createdAt: "2026-01-01T00:00:00Z",
	};

	it("puts the most recently pinned chat first", () => {
		const older = { ...base, id: "older", pinnedAt: "2026-02-01T00:00:00Z" };
		const newer = { ...base, id: "newer", pinnedAt: "2026-02-02T00:00:00Z" };
		expect([older, newer].sort(compareChats).map((c) => c.id)).toEqual([
			"newer",
			"older",
		]);
	});

	it("sorts unpinned chats by the last message", () => {
		const older = {
			...base,
			id: "older",
			lastMessage: {
				id: "m1",
				fromId: "bob",
				createdAt: "2026-01-02T00:00:00Z",
				encrypted: false,
				kind: "text" as const,
			},
		};
		const newer = {
			...base,
			id: "newer",
			lastMessage: {
				id: "m2",
				fromId: "bob",
				createdAt: "2026-01-03T00:00:00Z",
				encrypted: false,
				kind: "text" as const,
			},
		};
		expect([older, newer].sort(compareChats).map((c) => c.id)).toEqual([
			"newer",
			"older",
		]);
	});

	it("puts a pinned chat above a chat with a newer message", () => {
		const pinned = { ...base, id: "pinned", pinnedAt: "2026-02-01T00:00:00Z" };
		const active = {
			...base,
			id: "active",
			lastMessage: {
				id: "m1",
				fromId: "bob",
				createdAt: "2026-03-01T00:00:00Z",
				encrypted: false,
				kind: "text" as const,
			},
		};
		expect([active, pinned].sort(compareChats).map((c) => c.id)).toEqual([
			"pinned",
			"active",
		]);
	});
});

describe("formatLastSeen", () => {
	const now = new Date(2026, 11, 2, 15, 30);
	const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
	const minute = 60 * 1000;
	const hour = 60 * minute;
	const day = 24 * hour;

	it("calls the last hour 'recently'", () => {
		expect(formatLastSeen(ago(2 * minute), now)).toBe("last seen recently");
		expect(formatLastSeen(ago(59 * minute), now)).toBe("last seen recently");
	});

	it("does not call 25 minutes across midnight yesterday", () => {
		const midnight = new Date(2026, 11, 2, 0, 20);
		const beforeMidnight = new Date(2026, 11, 1, 23, 55).toISOString();

		expect(formatLastSeen(beforeMidnight, midnight)).toBe("last seen recently");
	});

	it("treats a future timestamp as clock skew", () => {
		const future = new Date(now.getTime() + 10 * minute).toISOString();

		expect(formatLastSeen(future, now)).toBe("last seen recently");
	});

	it("says today, yesterday, a few days and a while ago", () => {
		expect(formatLastSeen(ago(5 * hour), now)).toBe("last seen today");
		expect(formatLastSeen(ago(23 * hour), now)).toBe("last seen yesterday");
		expect(formatLastSeen(ago(3 * day), now)).toBe("last seen a few days ago");
		expect(formatLastSeen(ago(10 * day), now)).toBe("last seen a while ago");
	});

	it("returns an empty label for an invalid timestamp", () => {
		expect(formatLastSeen("not a date", now)).toBe("");
	});
});

describe("memberStatus", () => {
	const now = new Date(2026, 11, 2, 15, 30);

	it("prefers online over the last-seen trail", () => {
		expect(
			memberStatus(
				{
					online: true,
					lastSeenAt: new Date(now.getTime() - 10_000).toISOString(),
				},
				now,
			),
		).toBe("online");
	});

	it("renders the last-seen bucket when offline", () => {
		expect(
			memberStatus(
				{
					lastSeenAt: new Date(now.getTime() - 2 * 60 * 1000).toISOString(),
				},
				now,
			),
		).toBe("last seen recently");
	});

	it("falls back to plain offline without a trail", () => {
		expect(memberStatus({}, now)).toBe("offline");
	});
});
