import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listInvites, revokeInvite } from "../../api.ts";
import type { Chat, ChatInvite } from "../../types/api.ts";
import { ChannelSettingsModal } from "./ChannelSettingsModal.tsx";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => key,
	}),
}));

vi.mock("../../api.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../api.ts")>();
	return {
		...actual,
		createInvite: vi.fn(),
		listInvites: vi.fn(),
		revokeInvite: vi.fn(),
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

function renderModal(open: boolean, onRefresh = vi.fn()) {
	const result = render(
		<MantineProvider>
			<ChannelSettingsModal
				open={open}
				chat={chat}
				onClose={() => {}}
				onRefresh={onRefresh}
				onUploadAvatar={() => {}}
				onRemoveMember={() => {}}
				onDelete={() => {}}
			/>
		</MantineProvider>,
	);
	return { ...result, onRefresh };
}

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
		const { rerender, onRefresh } = renderModal(true);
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
