import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n.ts";
import { ServiceWorkerUpdateBanner } from "./ServiceWorkerUpdateBanner.tsx";

const UPDATE_AVAILABLE_RE = /New version available|Доступна новая версия/;
const UPDATE_BUTTON_RE = /^(Update|Обновить)$/;
const LATER_BUTTON_RE = /^(Later|Позже)$/;

const state = {
	updateAvailable: false,
	serverVersion: null as string | null,
	applyUpdate: vi.fn(),
	dismissUpdate: vi.fn(),
};

vi.mock("../hooks/useAppUpdate.ts", () => ({
	useAppUpdate: () => state,
}));

function renderBanner() {
	return render(
		<MantineProvider>
			<ServiceWorkerUpdateBanner />
		</MantineProvider>,
	);
}

describe("ServiceWorkerUpdateBanner", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.updateAvailable = false;
		state.serverVersion = null;
	});

	it("renders nothing when there is no update", () => {
		const { queryByText } = renderBanner();
		expect(queryByText(UPDATE_AVAILABLE_RE)).toBeNull();
	});

	it("shows versions with Update and Later actions", async () => {
		state.updateAvailable = true;
		state.serverVersion = "12";
		renderBanner();

		expect(await screen.findByText(UPDATE_AVAILABLE_RE)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: UPDATE_BUTTON_RE }));
		expect(state.applyUpdate).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: LATER_BUTTON_RE }));
		expect(state.dismissUpdate).toHaveBeenCalledTimes(1);
	});
});
