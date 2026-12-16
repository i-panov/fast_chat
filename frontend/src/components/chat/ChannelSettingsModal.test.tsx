import { listInvites, revokeInvite, searchUsers } from "@fastchat/shared/api";
import { MantineProvider } from "@mantine/core";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat, ChatInvite } from "../../types/api.ts";
import { ChannelSettingsModal } from "./ChannelSettingsModal.tsx";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => key,
	}),
}));

vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();
	return {
		...actual,
		createInvite: vi.fn(),
		listInvites: vi.fn(),
		revokeInvite: vi.fn(),
		searchUsers: vi.fn(),
		setMemberRole: vi.fn(),
		updateChat: vi.fn(),
	};
});

vi.mock("../../hooks/useAuth.tsx", () => ({
	useAuth: () => ({
		activeAccount: {
			token: "tok",
			user: { id: "owner:test", nick: "owner" },
		},
	}),
}));

vi.mock("../../e2ee/channelKeys.ts", () => ({
	rotateChannelKeyForChat: vi.fn(),
}));

const chat: Chat = {
	id: "ch1",
	type: "channel",
	name: "News",
	ownerId: "owner:test",
	members: [{ id: "owner:test", nick: "owner", role: "owner" }],
	encryptionMode: "server",
	username: "news",
	myRole: "owner",
	createdAt: "2026-01-01T00:00:00Z",
};

const activeInvite: ChatInvite = {
	token: "active",
	chatId: "ch1",
	createdBy: "owner:test",
	createdAt: "2026-01-01T00:00:00Z",
	uses: 0,
};

const revokedInvite: ChatInvite = {
	...activeInvite,
	token: "revoked",
	revokedAt: "2026-01-02T00:00:00Z",
};

function renderModal(
	open: boolean,
	onRefresh = vi.fn(),
	onAddMember = vi.fn(),
	chatOverride: Chat = chat,
) {
	const result = render(
		<MantineProvider>
			<ChannelSettingsModal
				open={open}
				chat={chatOverride}
				onClose={() => {}}
				onRefresh={onRefresh}
				onAddMember={onAddMember}
				onUploadAvatar={() => {}}
				onRemoveMember={() => {}}
				onDelete={() => {}}
			/>
		</MantineProvider>,
	);
	return { ...result, onRefresh, onAddMember };
}

afterEach(cleanup);

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(listInvites).mockResolvedValue({
		invites: [activeInvite, revokedInvite],
	});
	vi.mocked(revokeInvite).mockResolvedValue({ status: "ok" });
});

describe("ChannelSettingsModal invites", () => {
	it("hides revoked invites returned by the server", async () => {
		renderModal(true);

		expect(
			await screen.findByText(`${window.location.origin}/join/active`),
		).toBeInTheDocument();
		expect(
			screen.queryByText(`${window.location.origin}/join/revoked`),
		).toBeNull();
	});

	it("keeps a revoked link hidden after a settings reload", async () => {
		const { rerender, onRefresh, onAddMember } = renderModal(true);
		await screen.findByText(`${window.location.origin}/join/active`);

		fireEvent.click(
			screen.getByRole("button", { name: "channel.revokeInvite" }),
		);
		await waitFor(() => {
			expect(revokeInvite).toHaveBeenCalledWith("tok", "ch1", "active");
		});
		expect(onRefresh).toHaveBeenCalled();
		expect(
			screen.queryByText(`${window.location.origin}/join/active`),
		).toBeNull();

		// Reopen the modal after the parent refresh; the server still returns
		// the revoked row for diagnostics, but the UI must filter it again.
		const revokedList = [
			{ ...activeInvite, revokedAt: "2026-01-03T00:00:00Z" },
			revokedInvite,
		];
		vi.mocked(listInvites).mockResolvedValue({ invites: revokedList });
		rerender(
			<MantineProvider>
				<ChannelSettingsModal
					open={false}
					chat={chat}
					onClose={() => {}}
					onRefresh={onRefresh}
					onAddMember={onAddMember}
					onUploadAvatar={() => {}}
					onRemoveMember={() => {}}
					onDelete={() => {}}
				/>
			</MantineProvider>,
		);
		rerender(
			<MantineProvider>
				<ChannelSettingsModal
					open
					chat={chat}
					onClose={() => {}}
					onRefresh={onRefresh}
					onAddMember={onAddMember}
					onUploadAvatar={() => {}}
					onRemoveMember={() => {}}
					onDelete={() => {}}
				/>
			</MantineProvider>,
		);

		await waitFor(() => {
			expect(listInvites).toHaveBeenCalledTimes(2);
		});
		expect(
			screen.queryByText(`${window.location.origin}/join/active`),
		).toBeNull();
		expect(
			screen.queryByText(`${window.location.origin}/join/revoked`),
		).toBeNull();
	});
});

describe("ChannelSettingsModal channel ID", () => {
	it("shows the channel ID with a copy button to admins", () => {
		renderModal(true, vi.fn(), vi.fn(), { ...chat, myRole: "admin" });

		expect(screen.getByText("channel.id")).toBeInTheDocument();
		expect(screen.getByText("ch1")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "channel.copyId" }),
		).toBeInTheDocument();
	});

	it("hides the channel ID from subscribers", () => {
		renderModal(true, vi.fn(), vi.fn(), {
			...chat,
			ownerId: "owner:other",
			myRole: "subscriber",
		});

		expect(screen.queryByText("channel.id")).toBeNull();
		expect(screen.queryByText("ch1")).toBeNull();
	});
});

describe("ChannelSettingsModal bots", () => {
	it("searches only bots and adds the selected bot admin", async () => {
		vi.mocked(searchUsers).mockResolvedValue({
			users: [
				{
					id: "alert_bot:test",
					username: "alert_bot",
					nick: "alert_bot",
					displayName: "Alert Bot",
					isBot: true,
					online: false,
				},
				{
					id: "bob:test",
					username: "bob",
					nick: "bob",
					isBot: false,
					online: false,
				},
				{
					id: "owner:test",
					username: "owner",
					nick: "owner",
					isBot: true,
					online: false,
				},
			],
		});
		const onRefresh = vi.fn();
		const onAddMember = vi.fn(() => Promise.resolve());
		renderModal(true, onRefresh, onAddMember);

		fireEvent.change(
			screen.getByPlaceholderText("channel.botSearchPlaceholder"),
			{ target: { value: "bot" } },
		);
		expect(await screen.findByText("@alert_bot")).toBeInTheDocument();
		expect(screen.queryByText("@bob")).toBeNull();
		// The owner is already in the members list, not in the bot results.
		expect(screen.getAllByText("@owner")).toHaveLength(1);

		fireEvent.click(screen.getByText("@alert_bot"));
		await waitFor(() => {
			expect(onAddMember).toHaveBeenCalledWith("alert_bot:test");
		});
		await waitFor(() => {
			expect(onRefresh).toHaveBeenCalled();
		});
	});
});
