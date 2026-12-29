import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsTab } from "./SettingsTab.tsx";

vi.mock("@fastchat/shared/api/admin", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/api/admin")>();

	return {
		...actual,
		adminGetServerSettings: vi.fn(),
		adminSetServerSettings: vi.fn(),
	};
});

const { adminGetServerSettings, adminSetServerSettings } = await import(
	"@fastchat/shared/api/admin"
);

const t = ((key: string) => key) as unknown as TFunction;

beforeEach(() => {
	vi.clearAllMocks();
});

describe("SettingsTab", () => {
	it("loads TTLs and saves limited/unlimited modes", async () => {
		vi.mocked(adminGetServerSettings).mockResolvedValue({
			settings: { messageEditTTL: 300, messageDeleteTTL: 0 },
		});
		vi.mocked(adminSetServerSettings).mockResolvedValue({ status: "ok" });

		render(
			<MantineProvider>
				<SettingsTab token="tok" t={t} />
			</MantineProvider>,
		);

		expect(await screen.findByDisplayValue("300")).toBeTruthy();
		expect(screen.getByDisplayValue("admin.settingsUnlimited")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "admin.settingsSave" }));

		await waitFor(() => {
			expect(adminSetServerSettings).toHaveBeenCalledWith("tok", {
				messageEditTTL: 300,
				messageDeleteTTL: 0,
			});
		});
		expect(await screen.findByText("admin.settingsSaved")).toBeTruthy();
	});

	it("keeps forbidden mode as -1 and rejects invalid seconds", async () => {
		vi.mocked(adminGetServerSettings).mockResolvedValue({
			settings: { messageEditTTL: -1, messageDeleteTTL: 120 },
		});
		vi.mocked(adminSetServerSettings).mockResolvedValue({ status: "ok" });

		render(
			<MantineProvider>
				<SettingsTab token="tok" t={t} />
			</MantineProvider>,
		);

		expect(
			await screen.findByDisplayValue("admin.settingsForbidden"),
		).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "admin.settingsSave" }));
		await waitFor(() => {
			expect(adminSetServerSettings).toHaveBeenCalledWith("tok", {
				messageEditTTL: -1,
				messageDeleteTTL: 120,
			});
		});

		vi.mocked(adminSetServerSettings).mockClear();
		fireEvent.change(screen.getByDisplayValue("120"), {
			target: { value: "0" },
		});
		fireEvent.click(screen.getByRole("button", { name: "admin.settingsSave" }));
		expect(await screen.findByText("admin.settingsInvalid")).toBeTruthy();
		expect(adminSetServerSettings).not.toHaveBeenCalled();
	});
});
