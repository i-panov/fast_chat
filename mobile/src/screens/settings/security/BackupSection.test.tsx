import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	changeTextByTestId,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { BackupSection } from "./BackupSection.tsx";

const mocks = vi.hoisted(() => ({
	getMyKeyPair: vi.fn(async () => ({
		publicKey: "pub",
		privateKey: "priv",
	})),
	getServerBackupState: vi.fn(async () => "none" as const),
	uploadKeyBackup: vi.fn(async () => undefined),
	clearServerKeyBackup: vi.fn(async () => undefined),
	notifyServerBackupChanged: vi.fn(),
}));

vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		getMyKeyPair: mocks.getMyKeyPair,
		getServerBackupState: mocks.getServerBackupState,
		uploadKeyBackup: mocks.uploadKeyBackup,
		clearServerKeyBackup: mocks.clearServerKeyBackup,
		notifyServerBackupChanged: mocks.notifyServerBackupChanged,
		onServerBackupChanged: () => () => undefined,
	};
});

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

const BACKUP_SAVE = "backup-save";

describe("BackupSection", () => {
	it("rejects a weak password and saves a strong one", async () => {
		const onSaved = vi.fn();
		const rendered = await renderScreen(
			<BackupSection token="tok" onSaved={onSaved} />,
		);
		try {
			await flush();
			expect(findByTestId(rendered.container, BACKUP_SAVE).props.disabled).toBe(
				true,
			);
			await changeTextByTestId(
				rendered.container,
				"backup-password",
				"password1234",
			);
			await changeTextByTestId(
				rendered.container,
				"backup-confirm",
				"password1234",
			);
			expect(findByTestId(rendered.container, BACKUP_SAVE).props.disabled).toBe(
				true,
			);

			const strong = "Correct-Horse-9!";
			await changeTextByTestId(rendered.container, "backup-password", strong);
			await changeTextByTestId(rendered.container, "backup-confirm", strong);
			expect(findByTestId(rendered.container, BACKUP_SAVE).props.disabled).toBe(
				false,
			);
			await pressByTestId(rendered.container, BACKUP_SAVE);
			await flush();
			expect(mocks.uploadKeyBackup).toHaveBeenCalledWith("tok", strong);
			expect(onSaved).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});
});
