import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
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
		} finally {
			await rendered.unmount();
		}
	});
});
