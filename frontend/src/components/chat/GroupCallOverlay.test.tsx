import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Participant } from "livekit-client";
import { describe, expect, it, vi } from "vitest";
import { GroupCallAudio, GroupCallOverlay } from "./GroupCallOverlay.tsx";

const MUTE_RE = /call.mute/;
const UNMUTE_RE = /call.unmute/;
const CAMERA_OFF_RE = /call.cameraOff/;
const HANGUP_RE = /call.leave/;
const SPEAKING_RE = /call\.speaking/;
const SPEAKER_NAME_RE = /bob: call\.speaking/;

function renderOverlay(overrides: Record<string, unknown> = {}) {
	return render(
		<MantineProvider>
			<GroupCallOverlay
				open
				participants={[] as Participant[]}
				encrypted
				micEnabled
				cameraEnabled
				mediaWarning={null}
				audioOnly={false}
				activeSpeakerIds={[]}
				videoParticipantIds={[]}
				onToggleMic={vi.fn()}
				onToggleAudioOnly={vi.fn()}
				onToggleCamera={vi.fn()}
				onLeave={vi.fn()}
				onMinimize={vi.fn()}
				{...overrides}
			/>
		</MantineProvider>,
	);
}

describe("GroupCallOverlay", () => {
	it("renders the E2EE badge and controls", () => {
		renderOverlay();

		expect(screen.getByText("E2EE")).toBeTruthy();
		expect(screen.getByRole("button", { name: MUTE_RE })).toBeTruthy();
		expect(screen.getByRole("button", { name: CAMERA_OFF_RE })).toBeTruthy();
		expect(screen.getByRole("button", { name: HANGUP_RE })).toBeTruthy();
	});

	it("hides the badge when encryption is off", () => {
		renderOverlay({ encrypted: false });

		expect(screen.queryByText("E2EE")).toBeNull();
	});

	it("wires the controls", () => {
		const onToggleMic = vi.fn();
		const onLeave = vi.fn();
		renderOverlay({ onToggleMic, onLeave, micEnabled: false });

		fireEvent.click(screen.getByRole("button", { name: UNMUTE_RE }));
		fireEvent.click(screen.getByRole("button", { name: HANGUP_RE }));

		expect(onToggleMic).toHaveBeenCalled();
		expect(onLeave).toHaveBeenCalled();
	});
});

describe("GroupCallAudio", () => {
	it("attaches remote microphones outside the video grid", () => {
		const attach = vi.fn();
		const detach = vi.fn();
		const participant = {
			identity: "bob",
			isLocal: false,
			getTrackPublication: () => ({ audioTrack: { attach, detach } }),
		} as unknown as Participant;

		render(<GroupCallAudio participants={[participant]} />);

		expect(attach).toHaveBeenCalledWith(expect.any(HTMLAudioElement));
	});
});

function fakeParticipant(identity: string, isLocal = false) {
	return {
		identity,
		name: identity,
		isLocal,
		isEncrypted: true,
		isMicrophoneEnabled: true,
		getTrackPublication: () => undefined,
	} as unknown as Participant;
}

describe("GroupCallOverlay grid", () => {
	it("shows only the manager-approved remote video tiles plus self", () => {
		renderOverlay({
			participants: [
				fakeParticipant("me", true),
				fakeParticipant("bob"),
				fakeParticipant("carol"),
			],
			videoParticipantIds: ["bob"],
		});

		expect(screen.getByTestId("local-video")).toBeTruthy();
		expect(screen.getAllByTestId("remote-video")).toHaveLength(1);
	});

	it("announces the active speaker to screen readers", () => {
		renderOverlay({
			participants: [fakeParticipant("me", true), fakeParticipant("bob")],
			videoParticipantIds: ["bob"],
			activeSpeakerIds: ["bob"],
		});

		expect(screen.getAllByText(SPEAKING_RE)).toHaveLength(1);
		expect(screen.getByText(SPEAKER_NAME_RE)).toBeTruthy();
	});

	it("minimizes on Escape and explains the hint", () => {
		const onMinimize = vi.fn();
		renderOverlay({ onMinimize });

		expect(screen.getByText("call.escapeHint")).toBeTruthy();

		fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });

		expect(onMinimize).toHaveBeenCalledTimes(1);
	});

	it("closes the participant list on Escape without minimizing the call", async () => {
		const onMinimize = vi.fn();
		renderOverlay({
			participants: [fakeParticipant("me", true), fakeParticipant("bob")],
			onMinimize,
		});

		fireEvent.click(
			screen.getByRole("button", { name: "call.participantsList" }),
		);
		await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(2));

		fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });

		await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(1));
		expect(onMinimize).not.toHaveBeenCalled();
	});

	it("keeps remote audio participants as avatars in audio-only mode", () => {
		renderOverlay({
			participants: [fakeParticipant("me", true), fakeParticipant("bob")],
			videoParticipantIds: ["bob"],
			audioOnly: true,
		});

		expect(screen.getByTestId("local-video")).toBeTruthy();
		expect(screen.queryByTestId("remote-video")).toBeNull();
	});
});
