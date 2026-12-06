import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setActiveAccountKey } from "../../db/init.ts";
import "../../i18n.ts";
import type { Message } from "../../types/api.ts";
import {
	collectIdentityChanges,
	IdentityChangeBanner,
} from "./IdentityChangeBanner.tsx";

const trustSenderIdentity = vi.fn();

vi.mock("../../e2ee/identityTrust.ts", () => ({
	// eslint-disable-next-line @typescript-eslint/no-unsafe-return
	trustSenderIdentity: (...args: unknown[]) => trustSenderIdentity(...args),
}));

vi.mock("../../utils/notify.ts", () => ({
	emitNotification: vi.fn(),
}));

function identityMessage(
	id: string,
	fromId: string,
	fromNick: string,
	pinned: string,
	received: string,
): Message {
	return {
		id,
		chatId: "chat-1",
		fromId,
		fromNick,
		text: "Waiting for key confirmation",
		createdAt: "2026-01-01T00:00:00Z",
		undecryptable: true,
		undecryptableReason: "identity-changed",
		identityChange: {
			fromId,
			own: false,
			pinnedIdentityKey: pinned,
			receivedIdentityKey: received,
		},
	};
}

const pinned = btoa("a".repeat(32));
const received = btoa("b".repeat(32));
const receivedB = btoa("c".repeat(32));

function changesFor(receivedKeys: string[]) {
	return [
		{
			fromId: "bob:test",
			nick: "Bob",
			pinnedIdentityKey: pinned,
			receivedIdentityKeys: receivedKeys,
		},
	];
}

describe("collectIdentityChanges", () => {
	it("groups messages by sender and deduplicates identities", () => {
		const changes = collectIdentityChanges([
			identityMessage("m1", "bob:test", "Bob", pinned, received),
			identityMessage("m2", "bob:test", "Bob", pinned, received),
			identityMessage("m3", "bob:test", "Bob", pinned, receivedB),
			identityMessage("m4", "carol:test", "Carol", pinned, received),
			{
				id: "m5",
				chatId: "chat-1",
				fromId: "dave:test",
				fromNick: "Dave",
				text: "plain",
				createdAt: "2026-01-01T00:00:00Z",
			},
		]);
		expect(changes).toHaveLength(2);
		expect(changes.map((change) => change.fromId)).toEqual([
			"bob:test",
			"carol:test",
		]);
		expect(changes[0]?.receivedIdentityKeys).toEqual([received, receivedB]);
	});

	it("ignores own identity changes and ordinary failures", () => {
		const own: Message = {
			...identityMessage("m1", "alice:test", "Alice", pinned, received),
			undecryptableReason: "own-identity-changed",
			identityChange: {
				fromId: "alice:test",
				own: true,
				pinnedIdentityKey: pinned,
				receivedIdentityKey: received,
			},
		};
		const changes = collectIdentityChanges([own]);
		expect(changes).toEqual([]);
	});
});

describe("IdentityChangeBanner", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActiveAccountKey("alice:test");
		trustSenderIdentity.mockResolvedValue(undefined);
	});

	it("confirms every pending identity of the sender once", async () => {
		render(
			<MantineProvider>
				<IdentityChangeBanner changes={changesFor([received, receivedB])} />
			</MantineProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
		await screen.findByText("Current key");
		expect(screen.getByText("Key from message 1")).toBeTruthy();
		expect(screen.getByText("Key from message 2")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Confirm key" }));

		await waitFor(() =>
			expect(trustSenderIdentity).toHaveBeenCalledWith(
				"alice:test",
				"bob:test",
				[received, receivedB],
				pinned,
			),
		);
	});

	it("does not trust after the account switched under the dialog", async () => {
		render(
			<MantineProvider>
				<IdentityChangeBanner changes={changesFor([received])} />
			</MantineProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
		await screen.findByText("Current key");
		setActiveAccountKey("carol:test");
		fireEvent.click(screen.getByRole("button", { name: "Confirm key" }));

		await waitFor(() => expect(trustSenderIdentity).not.toHaveBeenCalled());
	});

	it("does not reopen a stale dialog when another sender appears", async () => {
		const { rerender } = render(
			<MantineProvider>
				<IdentityChangeBanner changes={changesFor([received])} />
			</MantineProvider>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
		await screen.findByText("Current key");

		rerender(
			<MantineProvider>
				<IdentityChangeBanner changes={[]} />
			</MantineProvider>,
		);
		rerender(
			<MantineProvider>
				<IdentityChangeBanner
					changes={[
						{
							fromId: "carol:test",
							nick: "Carol",
							pinnedIdentityKey: pinned,
							receivedIdentityKeys: [receivedB],
						},
					]}
				/>
			</MantineProvider>,
		);

		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("collapses to a summary line without closing", () => {
		render(
			<MantineProvider>
				<IdentityChangeBanner changes={changesFor([received])} />
			</MantineProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Collapse" }));
		expect(screen.getByText("Contacts with a new key: 1")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
	});
});
