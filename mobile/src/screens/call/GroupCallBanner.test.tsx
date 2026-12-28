import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileGroupCall } from "../../app/hooks/call/useMobileGroupCall.ts";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { GroupCallBanner } from "./GroupCallBanner.tsx";

function makeGroupCall(
	overrides: Partial<MobileGroupCall> = {},
): MobileGroupCall {
	return {
		phase: "idle",
		call: null,
		activeCall: null,
		error: null,
		participants: [],
		micEnabled: true,
		cameraEnabled: true,
		screenShareEnabled: false,
		encrypted: true,
		mediaWarning: null,
		audioOnly: false,
		activeSpeakerIds: [],
		videoCap: 9,
		videoParticipantIds: [],
		canSwitchCamera: true,
		facingMode: "user",
		livekitEnabled: true,
		configLoaded: true,
		callTitle: "Team",
		toggleAudioOnly: vi.fn(async () => undefined),
		join: vi.fn(async () => undefined),
		leave: vi.fn(async () => undefined),
		setMicEnabled: vi.fn(async () => undefined),
		setCameraEnabled: vi.fn(async () => undefined),
		setScreenShareEnabled: vi.fn(async () => undefined),
		switchCamera: vi.fn(async () => undefined),
		...overrides,
	};
}

const activeGroupCall = {
	id: "call-1",
	chatId: "chat-1",
	room: "room-1",
	status: "active" as const,
	startedBy: "alice:test",
	startedAt: "2026-12-20T00:00:00Z",
	participantCount: 2,
	peakParticipants: 2,
};

beforeEach(() => {
	vi.clearAllMocks();
});

describe("GroupCallBanner", () => {
	it("shows an active call with join action for a non-participant", async () => {
		const onJoin = vi.fn();
		const state = makeGroupCall();
		const rendered = await renderScreen(
			<GroupCallBanner
				state={state}
				activeCall={activeGroupCall}
				onJoin={onJoin}
			/>,
		);
		try {
			expect(
				findAllByText(rendered.container, "Call in progress").length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "2 in call").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "group-call-join");
			expect(onJoin).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows leave and restore while this device is in the call", async () => {
		const state = makeGroupCall({
			phase: "active",
			call: activeGroupCall,
			participants: [{ identity: "alice:test" } as never],
		});
		const onRestore = vi.fn();
		const rendered = await renderScreen(
			<GroupCallBanner
				state={state}
				activeCall={undefined}
				onRestore={onRestore}
			/>,
		);
		try {
			await pressByTestId(rendered.container, "group-call-restore");
			expect(onRestore).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "group-call-leave");
			expect(state.leave).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("does not render a persistent banner when livekit is disabled", async () => {
		const rendered = await renderScreen(
			<GroupCallBanner
				state={makeGroupCall()}
				activeCall={undefined}
				enabled={false}
			/>,
		);
		try {
			expect(
				findAllByText(rendered.container, "The call server is unavailable")
					.length,
			).toBe(0);
			expect(findAllByText(rendered.container, "Call in progress").length).toBe(
				0,
			);
		} finally {
			await rendered.unmount();
		}
	});

	it("renders the error code for a failed join", async () => {
		const rendered = await renderScreen(
			<GroupCallBanner
				state={makeGroupCall({ phase: "error", error: "livekitDown" })}
				activeCall={undefined}
			/>,
		);
		try {
			expect(
				findAllByText(rendered.container, "The call server is unavailable")
					.length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
