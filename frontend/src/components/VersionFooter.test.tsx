import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n.ts";
import { VersionFooter } from "./VersionFooter.tsx";

const CLIENT_RE = /клиент v7|client v7/;
const SERVER_RE = /сервер v42|server v42/;

vi.mock("../api.ts", () => ({
	getConfig: vi.fn(() =>
		Promise.resolve({ messageEditTTL: 0, messageDeleteTTL: 0 }),
	),
}));

vi.mock("../appVersion.ts", () => ({
	APP_VERSION: "7",
	APP_COMMIT: "abc1234567",
}));

import { getConfig } from "../api.ts";

const mockedGetConfig = vi.mocked(getConfig);

function renderFooter() {
	return render(
		<MantineProvider>
			<VersionFooter />
		</MantineProvider>,
	);
}

describe("VersionFooter", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
		});
	});

	it("shows the baked client build while the server build loads", async () => {
		renderFooter();
		expect(await screen.findByText(CLIENT_RE)).toBeInTheDocument();
	});

	it("adds the server build once /api/config resolves", async () => {
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			buildNumber: "42",
		});
		renderFooter();
		expect(await screen.findByText(SERVER_RE)).toBeInTheDocument();
	});
});
