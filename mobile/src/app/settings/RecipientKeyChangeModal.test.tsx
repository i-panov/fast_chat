import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByTestId,
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { RecipientKeyChangeModal } from "./RecipientKeyChangeModal.tsx";

type Listener = (event: {
	userId: string;
	previousKey?: string;
	receivedKey?: string;
	confirmed?: boolean;
}) => void;

const mocks = vi.hoisted(() => ({
	listeners: new Set<Listener>(),
	confirmRecipientKeyChange: vi.fn(async () => undefined),
}));

vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		getAccountScope: () => "u1",
		onRecipientKeyChanged: (listener: Listener) => {
			mocks.listeners.add(listener);
			return () => mocks.listeners.delete(listener);
		},
		confirmRecipientKeyChange: mocks.confirmRecipientKeyChange,
	};
});

vi.mock("@fastchat/shared/e2ee/crypto", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/crypto")>();
	return {
		...actual,
		identityFingerprint: vi.fn(async (key: string) => `fp:${key}`),
	};
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.listeners.clear();
});

async function emit(event: Parameters<Listener>[0]): Promise<void> {
	await act(async () => {
		for (const listener of mocks.listeners) listener(event);
		await Promise.resolve();
		await Promise.resolve();
	});
}

const MODAL = "recipient-key-modal";

describe("RecipientKeyChangeModal", () => {
	it("shows both fingerprints and confirms the new recipient key", async () => {
		const rendered = await renderScreen(
			<RecipientKeyChangeModal activeToken="tok" activeScope="u1" />,
		);
		try {
			await emit({
				userId: "bob:test",
				previousKey: "old",
				receivedKey: "new",
			});
			expect(
				findAllByText(rendered.container, "fp:old").length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "fp:new").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "recipient-key-confirm");
			expect(mocks.confirmRecipientKeyChange).toHaveBeenCalledWith(
				"bob:test",
				"new",
			);
			expect(findAllByTestId(rendered.container, MODAL).length).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("can be cancelled without trusting the new key", async () => {
		const rendered = await renderScreen(
			<RecipientKeyChangeModal activeToken="tok" activeScope="u1" />,
		);
		try {
			await emit({
				userId: "bob:test",
				previousKey: "old",
				receivedKey: "new",
			});
			expect(findAllByTestId(rendered.container, MODAL).length).toBe(1);
			await pressByTestId(rendered.container, "recipient-key-cancel");
			expect(findAllByTestId(rendered.container, MODAL).length).toBe(0);
			expect(mocks.confirmRecipientKeyChange).not.toHaveBeenCalled();
		} finally {
			await rendered.unmount();
		}
	});

	it("closes when the change was confirmed elsewhere", async () => {
		const rendered = await renderScreen(
			<RecipientKeyChangeModal activeToken="tok" activeScope="u1" />,
		);
		try {
			await emit({
				userId: "bob:test",
				previousKey: "old",
				receivedKey: "new",
			});
			expect(findAllByTestId(rendered.container, MODAL).length).toBe(1);
			await emit({ userId: "bob:test", confirmed: true });
			expect(findAllByTestId(rendered.container, MODAL).length).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});
