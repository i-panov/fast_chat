import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CallParticipant } from "../../calls/callParticipants.ts";
import { CallOverlay } from "./CallOverlay.tsx";

vi.mock("./CallStage.tsx", () => ({
	CallStage: () => <div data-testid="call-stage" />,
}));

const participants: CallParticipant[] = [
	{
		id: "me",
		name: "Me",
		isLocal: true,
		isSpeaking: false,
		isMicEnabled: true,
		isCameraEnabled: true,
	},
	{
		id: "bob",
		name: "Bob",
		isLocal: false,
		isSpeaking: false,
		isMicEnabled: true,
		isCameraEnabled: true,
	},
];

function renderOverlay(
	overrides: Partial<React.ComponentProps<typeof CallOverlay>> = {},
) {
	const handlers = {
		onToggleMic: vi.fn(),
		onToggleCamera: vi.fn(),
		onToggleAudioOnly: vi.fn(),
		onEnd: vi.fn(),
		onMinimize: vi.fn(),
	};

	render(
		<MantineProvider>
			<CallOverlay
				open
				title="Call with Bob"
				participants={participants}
				encryption="e2ee"
				micEnabled
				cameraEnabled
				mediaWarning={null}
				audioOnly={false}
				canSwitchCamera={false}
				localFront
				endKind="leave"
				{...handlers}
				{...overrides}
			/>
		</MantineProvider>,
	);

	return handlers;
}

describe("CallOverlay", () => {
	it("renders the shared chrome and icon controls", () => {
		renderOverlay();

		expect(screen.getByTestId("call-stage")).toBeTruthy();
		expect(screen.getByText("E2EE")).toBeTruthy();
		for (const label of [
			"call.audioOnly",
			"call.participantsList",
			"call.minimize",
			"call.mute",
			"call.cameraOff",
			"call.leave",
		]) {
			expect(screen.getByRole("button", { name: label })).toBeTruthy();
		}
	});

	it("wires minimize, audio-only and leave", () => {
		const handlers = renderOverlay();

		fireEvent.click(screen.getByRole("button", { name: "call.minimize" }));
		fireEvent.click(screen.getByRole("button", { name: "call.audioOnly" }));
		fireEvent.click(screen.getByRole("button", { name: "call.leave" }));

		expect(handlers.onMinimize).toHaveBeenCalledTimes(1);
		expect(handlers.onToggleAudioOnly).toHaveBeenCalledTimes(1);
		expect(handlers.onEnd).toHaveBeenCalledTimes(1);
	});

	it("names the dialog after the call", () => {
		renderOverlay();

		expect(screen.getByRole("dialog", { name: "Call with Bob" })).toBeTruthy();
	});

	it("closes the participant list when the call is left", async () => {
		const handlers = renderOverlay();

		fireEvent.click(
			screen.getByRole("button", { name: "call.participantsList" }),
		);
		await waitFor(() => {
			expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(2);
		});

		fireEvent.click(
			screen.getByRole("button", { name: "call.leave", hidden: true }),
		);

		expect(handlers.onEnd).toHaveBeenCalledTimes(1);
		await waitFor(() => {
			expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(1);
		});
	});

	it("hides audio-only and camera controls when they are unavailable", () => {
		renderOverlay({
			canAudioOnly: false,
			canToggleCamera: false,
		});

		expect(screen.queryByRole("button", { name: "call.audioOnly" })).toBeNull();
		expect(screen.queryByRole("button", { name: "call.cameraOff" })).toBeNull();
	});
});
