import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GroupCall } from "../../types/api.ts";
import type { UseGroupCallResult } from "../../types/groupCall.ts";
import { GroupCallBanner } from "./GroupCallBanner.tsx";

function state(
	overrides: Partial<UseGroupCallResult> = {},
): UseGroupCallResult {
	return {
		phase: "idle",
		call: null,
		error: null,
		participants: [],
		micEnabled: true,
		cameraEnabled: true,
		encrypted: true,
		mediaWarning: null,
		audioOnly: false,
		activeSpeakerIds: [],
		videoCap: 9,
		videoParticipantIds: [],
		toggleAudioOnly: vi.fn(),
		join: vi.fn(),
		leave: vi.fn(),
		setMicEnabled: vi.fn(),
		setCameraEnabled: vi.fn(),
		handleCallUpdate: vi.fn(),
		handleKeyEvent: vi.fn(),
		...overrides,
	};
}

function call(): GroupCall {
	return {
		id: "call-1",
		chatId: "chat-1",
		room: "chat:chat-1",
		status: "active",
		startedBy: "alice",
		startedAt: "2026-01-01T00:00:00Z",
		participantCount: 2,
		peakParticipants: 2,
	};
}

function renderBanner(
	props: Partial<React.ComponentProps<typeof GroupCallBanner>> = {},
) {
	return render(
		<MantineProvider>
			<GroupCallBanner state={state()} activeCall={call()} {...props} />
		</MantineProvider>,
	);
}

describe("GroupCallBanner", () => {
	it("uses the caller-provided join handler", () => {
		const onJoin = vi.fn();
		const stateWithJoin = state();
		renderBanner({ state: stateWithJoin, onJoin });

		fireEvent.click(screen.getByRole("button", { name: "call.join" }));

		expect(onJoin).toHaveBeenCalledTimes(1);
		expect(stateWithJoin.join).not.toHaveBeenCalled();
	});

	it("does not offer a join while the server has no SFU", () => {
		renderBanner({ enabled: false });

		expect(screen.getByText("call.error.livekitDown")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "call.join" })).toBeNull();
	});

	it("stays quiet while the server config is still loading", () => {
		renderBanner({ enabled: false, configReady: false });

		expect(screen.queryByText("call.error.livekitDown")).toBeNull();
		expect(screen.queryByRole("button", { name: "call.join" })).toBeNull();
	});
});
