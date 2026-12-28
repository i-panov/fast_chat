import { describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { GroupCallCard } from "./GroupCallCard.tsx";

const call = {
	id: "call-1",
	chatId: "chat-1",
	room: "room-1",
	status: "active" as const,
	startedBy: "alice:test",
	startedAt: "2026-12-20T00:00:00Z",
	participantCount: 2,
	peakParticipants: 2,
};

describe("GroupCallCard", () => {
	it("renders an active call and joins on press", async () => {
		const onJoin = vi.fn();
		const rendered = await renderScreen(
			<GroupCallCard call={call} starterNick="alice" onJoin={onJoin} />,
		);
		try {
			expect(
				findAllByText(rendered.container, "alice started a call").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "group-call-card-join");
			expect(onJoin).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});
});
