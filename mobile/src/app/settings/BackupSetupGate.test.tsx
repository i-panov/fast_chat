import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByTestId,
	findByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { BackupSetupGate } from "./BackupSetupGate.tsx";

const mocks = vi.hoisted(() => ({
	getMyKeyPair: vi.fn(async () => ({
		publicKey: "pub",
		privateKey: "priv",
	})),
	getServerBackupState: vi.fn(async () => "none"),
	requestRecoveryAfterForgotPin: vi.fn(),
}));

vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		getMyKeyPair: mocks.getMyKeyPair,
		getServerBackupState: mocks.getServerBackupState,
		requestRecoveryAfterForgotPin: mocks.requestRecoveryAfterForgotPin,
		onServerBackupChanged: () => () => undefined,
		uploadKeyBackup: vi.fn(async () => undefined),
		clearServerKeyBackup: vi.fn(async () => undefined),
		notifyServerBackupChanged: vi.fn(),
	};
});

vi.mock("../hooks/useLocalLockRevision.ts", () => ({
	useLocalLockRevision: () => 0,
}));

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getMyKeyPair.mockResolvedValue({
		publicKey: "pub",
		privateKey: "priv",
	});
	mocks.getServerBackupState.mockResolvedValue("none");
});

const PASSWORD_INPUT = "backup-password";

describe("BackupSetupGate", () => {
	it("blocks a new key without a server backup", async () => {
		const rendered = await renderScreen(
			<BackupSetupGate token="tok" scope="u1" />,
		);
		try {
			await flush();
			expect(findByTestId(rendered.container, PASSWORD_INPUT)).toBeDefined();
			expect(findByTestId(rendered.container, "backup-save")).toBeDefined();
		} finally {
			await rendered.unmount();
		}
	});

	it("stays hidden when a server backup exists", async () => {
		mocks.getServerBackupState.mockResolvedValue("backup");
		const rendered = await renderScreen(
			<BackupSetupGate token="tok" scope="u1" />,
		);
		try {
			await flush();
			expect(findAllByTestId(rendered.container, PASSWORD_INPUT).length).toBe(
				0,
			);
		} finally {
			await rendered.unmount();
		}
	});

	it("starts recovery for a newer server backup", async () => {
		mocks.getServerBackupState.mockResolvedValue("local-stale");
		const rendered = await renderScreen(
			<BackupSetupGate token="tok" scope="u1" />,
		);
		try {
			await flush();
			expect(mocks.requestRecoveryAfterForgotPin).toHaveBeenCalledWith("tok");
			expect(findAllByTestId(rendered.container, PASSWORD_INPUT).length).toBe(
				0,
			);
		} finally {
			await rendered.unmount();
		}
	});
});
