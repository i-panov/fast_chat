import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	changeTextByTestId,
	findAllByTestId,
	findByTestId,
	pressByTestId,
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
	uploadKeyBackup: vi.fn(async () => undefined),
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
		uploadKeyBackup: mocks.uploadKeyBackup,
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
	mocks.uploadKeyBackup.mockResolvedValue(undefined);
});

const PASSWORD_INPUT = "backup-password";
const STRONG_PASSWORD = "Correct-Horse-9!";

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

	it("blocks legacy and stale backups that cannot restore this device", async () => {
		for (const state of ["legacy", "stale"] as const) {
			mocks.getServerBackupState.mockResolvedValueOnce(state);
			const rendered = await renderScreen(
				<BackupSetupGate token="tok" scope={`scope-${state}`} />,
			);
			try {
				await flush();
				expect(findByTestId(rendered.container, PASSWORD_INPUT)).toBeDefined();
			} finally {
				await rendered.unmount();
			}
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

	it("offers an escape after a failed save and stays dismissed for that scope", async () => {
		mocks.uploadKeyBackup.mockRejectedValueOnce(new Error("network down"));
		const scope = "dismissed-after-save:test";
		const rendered = await renderScreen(
			<BackupSetupGate token="tok" scope={scope} />,
		);
		try {
			await flush();
			await changeTextByTestId(
				rendered.container,
				PASSWORD_INPUT,
				STRONG_PASSWORD,
			);
			await changeTextByTestId(
				rendered.container,
				"backup-confirm",
				STRONG_PASSWORD,
			);
			await pressByTestId(rendered.container, "backup-save");
			await flush();
			expect(mocks.uploadKeyBackup).toHaveBeenCalledWith(
				"tok",
				STRONG_PASSWORD,
			);
			expect(
				findByTestId(rendered.container, "backup-continue-without"),
			).toBeDefined();
			await pressByTestId(rendered.container, "backup-continue-without");
			expect(findAllByTestId(rendered.container, PASSWORD_INPUT).length).toBe(
				0,
			);
		} finally {
			await rendered.unmount();
		}

		const remounted = await renderScreen(
			<BackupSetupGate token="tok" scope={scope} />,
		);
		try {
			await flush();
			expect(findAllByTestId(remounted.container, PASSWORD_INPUT).length).toBe(
				0,
			);
		} finally {
			await remounted.unmount();
		}
	});
});
