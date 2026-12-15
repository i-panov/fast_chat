import { MantineProvider } from "@mantine/core";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MultiDeviceKeyModal } from "./MultiDeviceKeyModal.tsx";

const createNewKey = vi.fn();
const confirmIdentityReplacement = vi.fn();
const clearPendingKeyConfirmations = vi.fn();
const showNotification = vi.fn();
let newKeyHandler: ((token: string, scope?: string) => void) | null = null;
let identityHandler: ((token: string, scope?: string) => void) | null = null;

vi.mock("../../e2ee/keys.ts", () => ({
	// eslint-disable-next-line @typescript-eslint/no-unsafe-return
	createNewKey: (...args: unknown[]) => createNewKey(...args),
	// eslint-disable-next-line @typescript-eslint/no-unsafe-return
	confirmIdentityReplacement: () => confirmIdentityReplacement(),
	clearPendingKeyConfirmations: () => {
		clearPendingKeyConfirmations();
	},
	onNewKeyConfirmationNeeded: (fn: (token: string, scope?: string) => void) => {
		newKeyHandler = fn;
		return () => {
			newKeyHandler = null;
		};
	},
	onIdentityReplacementNeeded: (
		fn: (token: string, scope?: string) => void,
	) => {
		identityHandler = fn;
		return () => {
			identityHandler = null;
		};
	},
}));

vi.mock("@mantine/notifications", () => ({
	// eslint-disable-next-line @typescript-eslint/no-unsafe-return
	notifications: { show: (...args: unknown[]) => showNotification(...args) },
}));

describe("MultiDeviceKeyModal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		newKeyHandler = null;
		identityHandler = null;
	});

	it("calls createNewKey once for the active token and closes", async () => {
		createNewKey.mockResolvedValue({ publicKey: "p", privateKey: "s" });
		const reload = vi.fn();
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...originalLocation, reload },
		});
		try {
			render(
				<MantineProvider>
					<MultiDeviceKeyModal activeToken="token-a" />
				</MantineProvider>,
			);
			act(() => newKeyHandler?.("token-a"));
			await screen.findByRole("dialog");
			const buttons = await screen.findAllByRole("button");
			fireEvent.click(buttons[buttons.length - 1]);
			await waitFor(() => expect(createNewKey).toHaveBeenCalledTimes(1));
			expect(createNewKey).toHaveBeenCalledWith("token-a");
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
			expect(reload).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(window, "location", {
				configurable: true,
				value: originalLocation,
			});
		}
	});

	it("ignores a confirmation event for another account", () => {
		render(
			<MantineProvider>
				<MultiDeviceKeyModal activeToken="token-a" />
			</MantineProvider>,
		);
		act(() => newKeyHandler?.("token-b"));
		// No dialog for a token that belongs to another account. The role
		// check is real: the first test proves the dialog does appear for
		// the active token.
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("ignores a confirmation event for another scope with the active token", () => {
		render(
			<MantineProvider>
				<MultiDeviceKeyModal activeToken="token-a" activeScope="user-a" />
			</MantineProvider>,
		);
		act(() => newKeyHandler?.("token-a", "user-b"));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("accepts a rotated token with a stale token id from the same scope", async () => {
		createNewKey.mockResolvedValue({ publicKey: "p", privateKey: "s" });
		const { rerender } = render(
			<MantineProvider>
				<MultiDeviceKeyModal activeToken="token-a" activeScope="user-a" />
			</MantineProvider>,
		);
		rerender(
			<MantineProvider>
				<MultiDeviceKeyModal activeToken="token-b" activeScope="user-a" />
			</MantineProvider>,
		);
		act(() => newKeyHandler?.("token-a", "user-a"));
		await screen.findByRole("dialog");
		const buttons = await screen.findAllByRole("button");
		fireEvent.click(buttons[buttons.length - 1]);
		await waitFor(() => expect(createNewKey).toHaveBeenCalledTimes(1));
		expect(createNewKey).toHaveBeenCalledWith("token-b");
	});

	it("clears a pending prompt when closed", async () => {
		render(
			<MantineProvider>
				<MultiDeviceKeyModal activeToken="token-a" activeScope="user-a" />
			</MantineProvider>,
		);
		act(() => newKeyHandler?.("token-a", "user-a"));
		await screen.findByRole("dialog");
		fireEvent.click(screen.getByRole("button", { name: "backup.close" }));
		expect(clearPendingKeyConfirmations).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("shows an error and stays mounted when creation fails", async () => {
		createNewKey.mockRejectedValue(new Error("boom"));
		render(
			<MantineProvider>
				<MultiDeviceKeyModal activeToken="token-a" />
			</MantineProvider>,
		);
		act(() => newKeyHandler?.("token-a"));
		const buttons = await screen.findAllByRole("button");
		fireEvent.click(buttons[buttons.length - 1]);
		await waitFor(() => expect(showNotification).toHaveBeenCalled());
		expect(createNewKey).toHaveBeenCalledTimes(1);
	});

	it("requires the identity replacement confirmation before creating the key", async () => {
		createNewKey.mockResolvedValue({ publicKey: "p", privateKey: "s" });
		render(
			<MantineProvider>
				<MultiDeviceKeyModal activeToken="token-a" />
			</MantineProvider>,
		);
		act(() => identityHandler?.("token-a"));
		await screen.findByRole("dialog");
		// The stronger warning must be the visible one.
		expect(screen.queryByText("backup.identityReplaceAlertTitle")).toBeTruthy();
		const buttons = await screen.findAllByRole("button");
		fireEvent.click(buttons[buttons.length - 1]);
		await waitFor(() => expect(createNewKey).toHaveBeenCalledTimes(1));
		expect(confirmIdentityReplacement).toHaveBeenCalledTimes(1);
		expect(confirmIdentityReplacement.mock.invocationCallOrder[0]).toBeLessThan(
			createNewKey.mock.invocationCallOrder[0],
		);
	});
});
