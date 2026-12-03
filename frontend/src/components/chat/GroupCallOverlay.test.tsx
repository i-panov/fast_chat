import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Participant } from "livekit-client";
import { describe, expect, it, vi } from "vitest";
import { GroupCallOverlay } from "./GroupCallOverlay.tsx";

const MUTE_RE = /call.mute/;
const UNMUTE_RE = /call.unmute/;
const CAMERA_OFF_RE = /call.cameraOff/;
const HANGUP_RE = /call.hangup/;

function renderOverlay(overrides: Record<string, unknown> = {}) {
	return render(
		<MantineProvider>
			<GroupCallOverlay
				open
				participants={[] as Participant[]}
				encrypted
				micEnabled
				cameraEnabled
				onToggleMic={vi.fn()}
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
