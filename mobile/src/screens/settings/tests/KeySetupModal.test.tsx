import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { KeySetupModal } from "../KeySetupModal.tsx";

type NewKeyListener = (token: string, scope?: string) => void;

const mocks = vi.hoisted(() => ({
	newKeyListeners: new Set<NewKeyListener>(),
	identityListeners: new Set<NewKeyListener>(),
	createNewKey: vi.fn(async () => undefined),
	clearPendingKeyConfirmations: vi.fn(),
}));

vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		onNewKeyConfirmationNeeded: (listener: NewKeyListener) => {
			mocks.newKeyListeners.add(listener);
			return () => mocks.newKeyListeners.delete(listener);
		},
		onIdentityReplacementNeeded: (listener: NewKeyListener) => {
			mocks.identityListeners.add(listener);
			return () => mocks.identityListeners.delete(listener);
		},
		createNewKey: mocks.createNewKey,
		clearPendingKeyConfirmations: mocks.clearPendingKeyConfirmations,
		confirmIdentityReplacement: vi.fn(),
	};
});

async function emit(listeners: Set<NewKeyListener>, scope: string) {
	await act(async () => {
		for (const listener of listeners) listener("tok", scope);
		await Promise.resolve();
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.newKeyListeners.clear();
	mocks.identityListeners.clear();
});

describe("KeySetupModal", () => {
	it("ignores key events from another account scope", async () => {
		const rendered = await renderScreen(
			<KeySetupModal activeToken="tok" activeScope="u1" />,
		);
		try {
			await emit(mocks.newKeyListeners, "u2");
			expect(
				findAllByText(rendered.container, "Create a new key?").length,
			).toBe(0);

			await emit(mocks.newKeyListeners, "u1");
			expect(
				findAllByText(rendered.container, "Create a new key?").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "key-create");
			expect(mocks.createNewKey).toHaveBeenCalledWith("tok");
		} finally {
			await rendered.unmount();
		}
	});
});
