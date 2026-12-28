import type { Participant } from "livekit-client";
import { NativeModules, Platform } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileGroupCall } from "../../app/hooks/call/useMobileGroupCall.ts";
import {
	findAllByTestId,
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { GroupCallScreen } from "./GroupCallScreen.tsx";

const ALICE = "alice:test";
const FULL_ALICE = "group-call-full-alice:test";

function makeParticipant(
	identity: string,
	name: string,
	isLocal: boolean,
): Participant {
	return {
		identity,
		name,
		isLocal,
		isCameraEnabled: false,
		isMicrophoneEnabled: true,
		isEncrypted: true,
		isE2EEEnabled: true,
		getTrackPublication: () => undefined,
	} as unknown as Participant;
}

function makeGroupCall(
	overrides: Partial<MobileGroupCall> = {},
): MobileGroupCall {
	return {
		phase: "active",
		call: {
			id: "call-1",
			chatId: "chat-1",
			room: "room-1",
			status: "active",
			startedBy: ALICE,
			startedAt: "2026-12-20T00:00:00Z",
			participantCount: 2,
			peakParticipants: 2,
		},
		activeCall: null,
		error: null,
		participants: [
			makeParticipant(ALICE, "alice", true),
			makeParticipant("bob:test", "bob", false),
		],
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

beforeEach(() => {
	vi.clearAllMocks();
});

describe("GroupCallScreen", () => {
	it("renders participants, encryption and controls", async () => {
		const groupCall = makeGroupCall();
		const onMinimize = vi.fn();
		const rendered = await renderScreen(
			<GroupCallScreen
				groupCall={groupCall}
				title="Team"
				onMinimize={onMinimize}
			/>,
		);
		try {
			expect(findAllByText(rendered.container, "Team").length).toBeGreaterThan(
				0,
			);
			expect(findAllByText(rendered.container, "alice").length).toBeGreaterThan(
				0,
			);
			expect(findAllByText(rendered.container, "bob").length).toBeGreaterThan(
				0,
			);
			expect(
				findAllByText(rendered.container, "2 in call · E2EE").length,
			).toBeGreaterThan(0);

			await pressByTestId(rendered.container, "group-call-mute");
			expect(groupCall.setMicEnabled).toHaveBeenCalledWith(false);
			await pressByTestId(rendered.container, "group-call-camera");
			expect(groupCall.setCameraEnabled).toHaveBeenCalledWith(false);
			await pressByTestId(rendered.container, "group-call-screen-share");
			expect(groupCall.setScreenShareEnabled).toHaveBeenCalledWith(true);
			await pressByTestId(rendered.container, "group-call-switch-camera");
			expect(groupCall.switchCamera).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "group-call-audio-only");
			expect(groupCall.toggleAudioOnly).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "group-call-minimize");
			expect(onMinimize).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "group-call-leave");
			expect(groupCall.leave).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("opens the ReplayKit picker before sharing the screen on iOS", async () => {
		const platform = Platform as unknown as { OS: string };
		const originalOS = platform.OS;
		const modules = NativeModules as Record<string, unknown>;
		const originalModules = modules.LKRNScreenCapturePickerViewManager;
		const show = vi.fn(async () => undefined);
		platform.OS = "ios";
		modules.LKRNScreenCapturePickerViewManager = { show };
		const groupCall = makeGroupCall();
		const rendered = await renderScreen(
			<GroupCallScreen
				groupCall={groupCall}
				title="Team"
				onMinimize={vi.fn()}
			/>,
		);
		try {
			await pressByTestId(rendered.container, "group-call-screen-share");
			await Promise.resolve();
			expect(show).toHaveBeenCalledWith(1);
			expect(groupCall.setScreenShareEnabled).toHaveBeenCalledWith(true);
		} finally {
			await rendered.unmount();
			platform.OS = originalOS;
			modules.LKRNScreenCapturePickerViewManager = originalModules;
		}
	});

	it("shows the media warning when camera access was denied", async () => {
		const rendered = await renderScreen(
			<GroupCallScreen
				groupCall={makeGroupCall({ mediaWarning: "camera" })}
				title="Team"
				onMinimize={vi.fn()}
			/>,
		);
		try {
			expect(
				findAllByText(
					rendered.container,
					"Camera access was denied; the call continues audio-only.",
				).length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("fills the stage for a solo participant", async () => {
		const groupCall = makeGroupCall({
			participants: [makeParticipant(ALICE, "alice", true)],
		});
		const rendered = await renderScreen(
			<GroupCallScreen
				groupCall={groupCall}
				title="Team"
				onMinimize={vi.fn()}
			/>,
		);
		try {
			expect(findAllByTestId(rendered.container, FULL_ALICE).length).toBe(1);
			expect(
				findAllByTestId(rendered.container, "group-call-pip-bob:test").length,
			).toBe(0);
			expect(
				findAllByTestId(rendered.container, "group-call-card-alice:test")
					.length,
			).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("uses a remote full screen and local PiP for two participants", async () => {
		const rendered = await renderScreen(
			<GroupCallScreen
				groupCall={makeGroupCall()}
				title="Team"
				onMinimize={vi.fn()}
			/>,
		);
		try {
			expect(
				findAllByTestId(rendered.container, "group-call-full-bob:test").length,
			).toBe(1);
			expect(
				findAllByTestId(rendered.container, "group-call-pip-alice:test").length,
			).toBe(1);

			await pressByTestId(rendered.container, "group-call-pip-alice:test");
			expect(findAllByTestId(rendered.container, FULL_ALICE).length).toBe(1);
			expect(
				findAllByTestId(rendered.container, "group-call-pip-bob:test").length,
			).toBe(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("focuses a preferred video participant and switches focus from the filmstrip", async () => {
		const groupCall = makeGroupCall({
			participants: [
				makeParticipant(ALICE, "alice", true),
				makeParticipant("bob:test", "bob", false),
				makeParticipant("carol:test", "carol", false),
			],
			videoParticipantIds: ["carol:test"],
			activeSpeakerIds: ["bob:test"],
		});
		const rendered = await renderScreen(
			<GroupCallScreen
				groupCall={groupCall}
				title="Team"
				onMinimize={vi.fn()}
			/>,
		);
		try {
			expect(
				findAllByTestId(rendered.container, "group-call-full-carol:test")
					.length,
			).toBe(1);
			const bobCard = findByTestId(
				rendered.container,
				"group-call-card-bob:test",
			);
			const bobStyle = bobCard.props.style as Array<Record<
				string,
				unknown
			> | null>;
			expect(bobStyle.some((entry) => entry?.borderColor === "#51cf66")).toBe(
				true,
			);

			await pressByTestId(rendered.container, "group-call-card-alice:test");
			expect(findAllByTestId(rendered.container, FULL_ALICE).length).toBe(1);
		} finally {
			await rendered.unmount();
		}
	});
});
