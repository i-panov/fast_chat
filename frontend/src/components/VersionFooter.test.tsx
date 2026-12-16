import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n.ts";
import { VersionFooter } from "./VersionFooter.tsx";

// Full-string assertions: a template placeholder left unresolved (e.g.
// "client v7 ({{commit}})") must fail here instead of passing a substring
// match.
const CLIENT_FULL_RE = /client v7 \(abc1234\)|клиент v7 \(abc1234\)/;
const SERVER_FULL_RE = /server v42|сервер v42/;

vi.mock("@fastchat/shared/api", () => ({
	getConfig: vi.fn(() =>
		Promise.resolve({ messageEditTTL: 0, messageDeleteTTL: 0 }),
	),
}));

vi.mock("../appVersion.ts", () => ({
	APP_VERSION: "7",
	APP_COMMIT: "abc1234567",
}));

import { getConfig } from "@fastchat/shared/api";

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

	it("renders the client build with its short commit and no placeholders", async () => {
		renderFooter();
		expect(await screen.findByText(CLIENT_FULL_RE)).toBeInTheDocument();
	});

	it("adds the server build once /api/config resolves", async () => {
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			buildNumber: "42",
		});
		renderFooter();
		expect(await screen.findByText(SERVER_FULL_RE)).toBeInTheDocument();
	});

	it("treats an empty buildNumber as unknown instead of rendering 'v'", async () => {
		mockedGetConfig.mockResolvedValue({
			messageEditTTL: 0,
			messageDeleteTTL: 0,
			buildNumber: "",
		});
		renderFooter();
		expect(await screen.findByText(CLIENT_FULL_RE)).toBeInTheDocument();
	});
});
