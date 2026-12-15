import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChannelSearchResult, User } from "../../types/api.ts";
import { SearchBox } from "./SearchBox.tsx";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string) => key,
	}),
}));

vi.mock("../../i18n.ts", () => ({
	default: {
		t: (key: string) => key,
	},
	getCurrentLocale: () => "ru",
}));

vi.mock("../../hooks/useAuth.tsx", () => ({
	useAuth: () => ({
		activeAccount: {
			token: "tok",
			user: { id: "me:test", nick: "me" },
		},
	}),
}));

const CHANNEL_OPTION_RE = /News/;

const user: User = {
	id: "bob:test",
	nick: "bob",
	username: "bob",
	online: false,
};
const channel: ChannelSearchResult = {
	chatId: "ch1",
	name: "News",
	username: "news@remote.test",
	domain: "remote.test",
	memberCount: 4,
	federated: true,
	subscribed: false,
};

function renderBox(overrides: Partial<Parameters<typeof SearchBox>[0]> = {}) {
	const onSelectUser = vi.fn();
	const onSelectChannel = vi.fn();
	render(
		<MantineProvider>
			<SearchBox
				query="news"
				results={[user]}
				channels={[channel]}
				showResults
				onQueryChange={() => {}}
				onSelectUser={onSelectUser}
				onSelectChannel={onSelectChannel}
				onCreateGroup={() => {}}
				onCreateChannel={() => {}}
				{...overrides}
			/>
		</MantineProvider>,
	);
	return { onSelectUser, onSelectChannel };
}

describe("SearchBox channels", () => {
	it("shows found channels with their handle and federation badge", () => {
		renderBox();

		expect(screen.getByText("News")).toBeInTheDocument();
		expect(screen.getByText("@news@remote.test")).toBeInTheDocument();
		expect(screen.getByText("search.federated")).toBeInTheDocument();
		expect(screen.getByText("@bob")).toBeInTheDocument();
	});

	it("selects a channel on click", () => {
		const { onSelectChannel, onSelectUser } = renderBox();

		fireEvent.click(screen.getByRole("option", { name: CHANNEL_OPTION_RE }));

		expect(onSelectChannel).toHaveBeenCalledWith(channel);
		expect(onSelectUser).not.toHaveBeenCalled();
	});

	it("navigates the combined list with the keyboard", () => {
		const { onSelectChannel, onSelectUser } = renderBox();

		fireEvent.keyDown(window, { key: "ArrowDown" });
		fireEvent.keyDown(window, { key: "Enter" });
		expect(onSelectChannel).toHaveBeenCalledWith(channel);

		fireEvent.keyDown(window, { key: "ArrowDown" });
		fireEvent.keyDown(window, { key: "Enter" });
		expect(onSelectUser).toHaveBeenCalledWith("bob:test", "bob", false);
	});
});
