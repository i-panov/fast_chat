import { MantineProvider } from "@mantine/core";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import i18n from "../../i18n.ts";
import { ChatHeader, type ChatIdentity } from "./ChatHeader.tsx";

function renderHeader(props: {
	title: string;
	subtitle?: string;
	identity?: ChatIdentity;
	peer?: { online?: boolean; lastSeenAt?: string };
	typingLabel?: string;
}) {
	return render(
		<MantineProvider>
			<ChatHeader {...props} />
		</MantineProvider>,
	);
}

const bot: ChatIdentity = {
	username: "fast_chat_bot",
	isBot: true,
	encryptionMode: "server",
};

const BOT_NAME_RE = /Fast Chat Bot/;
const BOB_NAME_RE = /Bob B\./;
const TEAM_NAME_RE = /Team/;

describe("ChatHeader", () => {
	it("shows the bot name, badge and the open lock without a handle", () => {
		renderHeader({ title: "Fast Chat Bot", identity: bot });

		expect(screen.getByText("Fast Chat Bot")).toBeTruthy();
		expect(screen.getByText(i18n.t("chat.botBadge"))).toBeTruthy();
		expect(screen.getByTestId("chat-lock-open")).toBeTruthy();
		expect(screen.queryByText("@fast_chat_bot")).toBeNull();
		// The handle lives in the popover; the accessible name must not leak
		// it back into the header.
		expect(
			screen
				.getByRole("button", { name: BOT_NAME_RE })
				.getAttribute("aria-label"),
		).not.toContain("@");
	});

	it("puts the handle and the warning into the identity popover", async () => {
		renderHeader({ title: "Fast Chat Bot", identity: bot });

		fireEvent.click(screen.getByRole("button", { name: BOT_NAME_RE }));

		expect(await screen.findByText("@fast_chat_bot")).toBeTruthy();
		expect(screen.getByText(i18n.t("chat.botPlaintext"))).toBeTruthy();
	});

	it("shows the closed lock for an E2EE bot", () => {
		renderHeader({
			title: "Fast Chat Bot",
			identity: { ...bot, encryptionMode: "e2ee" },
		});

		expect(screen.getByTestId("chat-lock-e2ee")).toBeTruthy();
	});

	it("opens the handle of a human peer without a bot badge", async () => {
		renderHeader({
			title: "Bob B.",
			identity: { username: "bob", isBot: false },
			peer: { online: true },
		});

		expect(screen.queryByText(i18n.t("chat.botBadge"))).toBeNull();
		expect(screen.queryByTestId("chat-lock-open")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: BOB_NAME_RE }));
		expect(await screen.findByText("@bob")).toBeTruthy();
	});

	it("renders the last-seen bucket of an offline peer", () => {
		renderHeader({
			title: "Bob B.",
			identity: { username: "bob", isBot: false },
			peer: { online: false, lastSeenAt: new Date().toISOString() },
		});

		expect(screen.getByText(i18n.t("chat.lastSeen.recent"))).toBeTruthy();
	});

	it("updates the last-seen label while the tab stays open", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 2, 12, 0));

		try {
			renderHeader({
				title: "Bob B.",
				peer: {
					online: false,
					lastSeenAt: new Date(2026, 11, 2, 11, 45).toISOString(),
				},
			});
			expect(screen.getByText(i18n.t("chat.lastSeen.recent"))).toBeTruthy();

			act(() => {
				vi.advanceTimersByTime(60 * 60 * 1000);
			});

			expect(screen.getByText(i18n.t("chat.lastSeen.today"))).toBeTruthy();
		} finally {
			vi.useRealTimers();
		}
	});

	it("replaces the subtitle with the typing line", () => {
		renderHeader({
			title: "Bob B.",
			peer: { online: true },
			typingLabel: i18n.t("chat.typingPrivate"),
		});

		expect(screen.queryByText(i18n.t("chat.status.online"))).toBeNull();
		expect(screen.getByText(i18n.t("chat.typingPrivate"))).toBeTruthy();
	});

	it("opens chat info from the title when the handler is provided", () => {
		const onOpenInfo = vi.fn();
		render(
			<MantineProvider>
				<ChatHeader title="Bob B." onOpenInfo={onOpenInfo} />
			</MantineProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: BOB_NAME_RE }));
		expect(onOpenInfo).toHaveBeenCalledTimes(1);
	});

	it("keeps the title plain when there is nothing to open", () => {
		renderHeader({ title: "Team", subtitle: "4 members" });

		expect(screen.queryByRole("button", { name: TEAM_NAME_RE })).toBeNull();
	});
});
