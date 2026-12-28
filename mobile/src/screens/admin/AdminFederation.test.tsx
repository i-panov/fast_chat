import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	changeTextByTestId,
	findAllByTestId,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { AdminFederation } from "./AdminFederation.tsx";

const mocks = vi.hoisted(() => {
	const peer = "peer.example";
	return {
		peer,
		adminGetFederationPolicy: vi.fn(async () => ({
			policy: { mode: "allowlist", allowlist: peer, blocklist: "" },
		})),
		adminListFederationPeers: vi.fn(async () => ({ peers: [peer] })),
		adminListPeerKeys: vi.fn(async () => ({
			keys: [
				{
					domain: peer,
					publicKey: "old-public-key",
					pinnedAt: "2026-12-28T10:00:00Z",
				},
			],
		})),
		adminSetFederationPolicy: vi.fn(async () => ({ status: "ok" })),
		adminDeletePeerKey: vi.fn(async () => ({ status: "ok" })),
		adminRotatePeerKey: vi.fn(async () => ({ status: "ok" })),
	};
});

const ROTATE_PEER = `admin-peer-key-rotate-${mocks.peer}`;

vi.mock("@fastchat/shared/api/admin", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/api/admin")>();
	return { ...actual, ...mocks };
});

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("AdminFederation peer keys", () => {
	it("rotates a pinned peer key and reloads the list", async () => {
		const rendered = await renderScreen(<AdminFederation token="tok" />);
		try {
			await flush();
			expect(mocks.adminListPeerKeys).toHaveBeenCalledTimes(1);
			expect(findAllByTestId(rendered.container, ROTATE_PEER).length).toBe(1);

			await pressByTestId(rendered.container, ROTATE_PEER);
			await changeTextByTestId(
				rendered.container,
				"admin-peer-key-input",
				"new-public-key",
			);
			await pressByTestId(rendered.container, "admin-peer-key-save");
			await flush();
			expect(mocks.adminRotatePeerKey).toHaveBeenCalledWith(
				"tok",
				mocks.peer,
				"new-public-key",
			);
			expect(mocks.adminListPeerKeys).toHaveBeenCalledTimes(2);
			expect(
				findAllByTestId(rendered.container, "admin-peer-key-input").length,
			).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});
