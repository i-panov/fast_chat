import { act } from "react";
import { Alert } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pressByTestId, renderScreen } from "../../../test/renderScreen.tsx";
import { RecoveryScreen } from "../RecoveryScreen.tsx";

const mocks = vi.hoisted(() => ({
	discardRecoveryAndGenerate: vi.fn(async () => undefined),
	checkIdentityForDiscard: vi.fn(async () => "mismatch"),
	ensureAccountKeys: vi.fn(async () => undefined),
}));

vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		getServerBackupState: async () => "backup",
		hasLocalLock: async () => false,
		restoreKeyPairFromBackup: vi.fn(async () => undefined),
		verifyBackupPassword: vi.fn(async () => undefined),
		checkIdentityForDiscard: mocks.checkIdentityForDiscard,
		discardRecoveryAndGenerate: mocks.discardRecoveryAndGenerate,
		ensureAccountKeys: mocks.ensureAccountKeys,
	};
});

vi.mock("@fastchat/shared/e2ee/localLock", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/localLock")>();
	return {
		...actual,
		clearLocalLockAndKeys: vi.fn(async () => undefined),
	};
});

vi.mock("@fastchat/shared/sync/syncEngine", () => ({
	scheduleSync: vi.fn(),
}));

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("RecoveryScreen", () => {
	it("warns about identity replacement and allows rollback after confirmation", async () => {
		const alertSpy = vi
			.spyOn(Alert, "alert")
			.mockImplementation((_title, _message, buttons) => {
				const confirm = buttons?.find(
					(button) => button.style === "destructive",
				);
				confirm?.onPress?.();
			});
		const rendered = await renderScreen(
			<RecoveryScreen token="tok" onBack={vi.fn()} onDone={vi.fn()} />,
		);
		try {
			await flush();
			await pressByTestId(rendered.container, "recovery-fresh");
			await flush();
			expect(alertSpy).toHaveBeenCalledWith(
				"Start fresh?",
				expect.stringContaining("Contacts that already trusted the old key"),
				expect.any(Array),
			);
			expect(mocks.discardRecoveryAndGenerate).toHaveBeenCalledWith("tok", {
				resetLocalLock: true,
				allowIdentityRollback: true,
			});
			expect(mocks.ensureAccountKeys).toHaveBeenCalledWith("tok");
		} finally {
			alertSpy.mockRestore();
			await rendered.unmount();
		}
	});
});
