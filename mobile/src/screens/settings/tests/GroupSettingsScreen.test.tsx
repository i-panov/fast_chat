import type { Chat } from "@fastchat/shared/types/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { useMobileGroupSettings } from "../../../app/settings/useMobileGroupSettings.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import {
	findAllByTestId,
	findAllByText,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { GroupSettingsScreen } from "../GroupSettingsScreen.tsx";

type MobileGroupSettings = ReturnType<typeof useMobileGroupSettings>;

const ALICE = "alice:test";

const mocks = vi.hoisted(() => {
	const state: { settings: MobileGroupSettings | null } = { settings: null };
	return state;
});

vi.mock("../../../app/settings/useMobileGroupSettings.ts", () => ({
	useMobileGroupSettings: () => mocks.settings,
}));

vi.mock("../../../app/hooks/useUserSearch.ts", () => ({
	useUserSearch: () => ({ users: [], status: "idle" }),
}));

function makeChat(overrides: Partial<Chat> = {}): Chat {
	return {
		id: "chat-1",
		type: "group",
		name: "Team",
		ownerId: ALICE,
		myRole: "member",
		members: [
			{ id: ALICE, nick: "alice", role: "owner" },
			{ id: "bob:test", nick: "bob", role: "member" },
			{ id: "carol:test", nick: "carol", role: "member" },
		],
		createdAt: "2026-12-28T10:00:00Z",
		...overrides,
	};
}

function makeSettings(chat: Chat) {
	return {
		chatData: chat,
		nameDraft: null,
		setNameDraft: vi.fn(),
		busy: null,
		error: null,
		notice: null,
		rename: vi.fn(async () => undefined),
		addMember: vi.fn(async () => undefined),
		removeMember: vi.fn(async () => undefined),
		uploadAvatar: vi.fn(async () => undefined),
		deleteGroup: vi.fn(async () => undefined),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("GroupSettingsScreen permissions", () => {
	it("shows management controls only to the group owner", async () => {
		const ownerChat = makeChat({ ownerId: ALICE, myRole: "owner" });
		mocks.settings = makeSettings(ownerChat);
		const rendered = await renderScreen(
			<GroupSettingsScreen
				platform={{} as unknown as MobilePlatform}
				chat={ownerChat}
				token="tok"
				userId={ALICE}
				onBack={vi.fn()}
				onRemoved={vi.fn()}
			/>,
		);
		try {
			expect(
				findAllByTestId(rendered.container, "group-save-name").length,
			).toBe(1);
			expect(
				findAllByTestId(rendered.container, "group-upload-avatar").length,
			).toBe(1);
			expect(findAllByTestId(rendered.container, "group-delete").length).toBe(
				1,
			);
			expect(
				findAllByTestId(rendered.container, "member-search-box").length,
			).toBe(1);
			expect(
				findAllByText(rendered.container, "Remove").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("hides management controls from a regular member", async () => {
		const memberChat = makeChat({ ownerId: ALICE, myRole: "member" });
		mocks.settings = makeSettings(memberChat);
		const rendered = await renderScreen(
			<GroupSettingsScreen
				platform={{} as unknown as MobilePlatform}
				chat={memberChat}
				token="tok"
				userId="bob:test"
				onBack={vi.fn()}
				onRemoved={vi.fn()}
			/>,
		);
		try {
			expect(
				findAllByTestId(rendered.container, "group-save-name").length,
			).toBe(0);
			expect(
				findAllByTestId(rendered.container, "group-upload-avatar").length,
			).toBe(0);
			expect(findAllByTestId(rendered.container, "group-delete").length).toBe(
				0,
			);
			expect(
				findAllByTestId(rendered.container, "member-search-box").length,
			).toBe(0);
			expect(findAllByText(rendered.container, "Remove").length).toBe(0);
			expect(
				findAllByText(rendered.container, "Leave group").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
