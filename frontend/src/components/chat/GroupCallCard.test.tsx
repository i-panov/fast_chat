import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GroupCall } from "../../types/api.ts";
import { GroupCallCard } from "./GroupCallCard.tsx";

const DURATION_RE = /call.duration/;
const PEAK_RE = /call.groupPeak/;

function activeCall(overrides: Partial<GroupCall> = {}): GroupCall {
	return {
		id: "call-1",
		chatId: "chat-1",
		room: "chat:chat-1",
		status: "active",
		startedBy: "alice:test",
		startedAt: "2026-12-02T10:00:00Z",
		participantCount: 3,
		peakParticipants: 4,
		...overrides,
	};
}

function renderCard(call: GroupCall, onJoin = vi.fn(), starterNick = "alice") {
	return render(
		<MantineProvider>
			<GroupCallCard call={call} starterNick={starterNick} onJoin={onJoin} />
		</MantineProvider>,
	);
}

describe("GroupCallCard", () => {
	it("renders an active call with join and participant count", () => {
		renderCard(activeCall());

		expect(screen.getByText("call.groupStarted")).toBeTruthy();
		expect(screen.getByText("call.participants")).toBeTruthy();
		expect(screen.getByRole("button", { name: "call.join" })).toBeTruthy();
	});

	it("joins the call by id", () => {
		const onJoin = vi.fn();
		renderCard(activeCall({ id: "call-42" }), onJoin);

		fireEvent.click(screen.getByRole("button", { name: "call.join" }));

		expect(onJoin).toHaveBeenCalledWith("call-42");
	});

	it("renders an ended call with its duration and peak instead of join", () => {
		renderCard(
			activeCall({
				status: "ended",
				endedAt: "2026-12-02T10:03:05Z",
				peakParticipants: 7,
			}),
		);

		expect(screen.getByText("call.groupEnded")).toBeTruthy();
		expect(screen.getByText(DURATION_RE)).toBeTruthy();
		expect(screen.getByText(PEAK_RE)).toBeTruthy();
		expect(screen.queryByRole("button", { name: "call.join" })).toBeNull();
	});
});
