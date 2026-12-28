import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	changeTextByTestId,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { LocalPinSection } from "./LocalPinSection.tsx";

const mocks = vi.hoisted(() => ({
	backupState: "none",
	enableLocalPin: vi.fn(async () => undefined),
	getLocalLockSettings: vi.fn(async () => ({
		inactivityMs: 900_000,
		backgroundMs: null,
		lockOnFreeze: true,
		lockAfterSleep: true,
	})),
	setLocalLockSettings: vi.fn(async () => undefined),
}));

vi.mock("../../../app/hooks/useLocalLockRevision.ts", () => ({
	useLocalLockRevision: () => 0,
}));

vi.mock("@fastchat/shared/e2ee/keys", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/keys")>();
	return {
		...actual,
		hasPinLock: async () => false,
		getServerBackupState: async () => mocks.backupState,
		onServerBackupChanged: () => () => undefined,
	};
});

vi.mock("@fastchat/shared/e2ee/localLock", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/localLock")>();
	return {
		...actual,
		enableLocalPin: mocks.enableLocalPin,
		disableLocalPin: vi.fn(async () => undefined),
	};
});

vi.mock("@fastchat/shared/e2ee/localLockSettings", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@fastchat/shared/e2ee/localLockSettings")
		>();
	return {
		...actual,
		getLocalLockSettings: mocks.getLocalLockSettings,
		setLocalLockSettings: mocks.setLocalLockSettings,
		onLocalLockSettingsChanged: () => () => undefined,
	};
});

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.backupState = "none";
});

describe("LocalPinSection", () => {
	it("does not allow enabling PIN without a server backup", async () => {
		const rendered = await renderScreen(
			<LocalPinSection locked={false} token="tok" />,
		);
		try {
			await flush();
			await changeTextByTestId(rendered.container, "local-pin-new", "135790");
			await changeTextByTestId(
				rendered.container,
				"local-pin-confirm",
				"135790",
			);
			expect(
				findByTestId(rendered.container, "local-pin-enable").props.disabled,
			).toBe(true);
			await pressByTestId(rendered.container, "local-pin-enable");
			expect(mocks.enableLocalPin).not.toHaveBeenCalled();
		} finally {
			await rendered.unmount();
		}
	});
});
