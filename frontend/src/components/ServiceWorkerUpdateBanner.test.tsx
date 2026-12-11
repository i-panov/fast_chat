import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n.ts";
import { ServiceWorkerUpdateBanner } from "./ServiceWorkerUpdateBanner.tsx";

const VERSION_MESSAGE_RE = /New version available|Доступна новая версия/;
const CACHED_MESSAGE_RE =
	/A new version has been downloaded|Новая версия уже загружена/;
const UPDATE_BUTTON_RE = /^(Update|Обновить)$/;
const LATER_BUTTON_RE = /^(Later|Позже)$/;

const state = {
	updateAvailable: false,
	updateReason: "version" as "version" | "worker",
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
		state.updateReason = "version";
		state.serverVersion = null;
	});

	it("renders nothing when there is no update", () => {
		const { queryByText } = renderBanner();
		expect(queryByText(VERSION_MESSAGE_RE)).toBeNull();
		expect(queryByText(CACHED_MESSAGE_RE)).toBeNull();
	});

	it("prints the two builds when they are comparable", async () => {
		state.updateAvailable = true;
		state.serverVersion = "12";
		renderBanner();

		expect(await screen.findByText(VERSION_MESSAGE_RE)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: UPDATE_BUTTON_RE }));
		expect(state.applyUpdate).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: LATER_BUTTON_RE }));
		expect(state.dismissUpdate).toHaveBeenCalledTimes(1);
	});

	it("avoids naming builds when the update came from the worker", async () => {
		// A worker update carries no comparable numbers: "server v4, yours
		// v4" would be nonsense, so the wording drops the versions entirely.
		state.updateAvailable = true;
		state.updateReason = "worker";
		state.serverVersion = "12";
		renderBanner();

		expect(await screen.findByText(CACHED_MESSAGE_RE)).toBeInTheDocument();
		expect(screen.queryByText(VERSION_MESSAGE_RE)).toBeNull();
	});
});
