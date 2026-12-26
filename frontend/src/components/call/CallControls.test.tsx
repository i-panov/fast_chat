import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CallControls } from "./CallControls.tsx";

function renderControls(
	props: Partial<React.ComponentProps<typeof CallControls>> = {},
) {
	return render(
		<MantineProvider>
			<CallControls
				micEnabled
				cameraEnabled
				onToggleMic={vi.fn()}
				onToggleCamera={vi.fn()}
				onEnd={vi.fn()}
				{...props}
			/>
		</MantineProvider>,
	);
}

describe("CallControls", () => {
	it("wires the microphone and camera controls", () => {
		const onToggleMic = vi.fn();
		const onToggleCamera = vi.fn();
		renderControls({ onToggleMic, onToggleCamera });

		fireEvent.click(screen.getByRole("button", { name: "call.mute" }));
		fireEvent.click(screen.getByRole("button", { name: "call.cameraOff" }));

		expect(onToggleMic).toHaveBeenCalledTimes(1);
		expect(onToggleCamera).toHaveBeenCalledTimes(1);
	});

	it("shows the mute label when the microphone is off", () => {
		const onToggleMic = vi.fn();
		renderControls({ micEnabled: false, onToggleMic });

		fireEvent.click(screen.getByRole("button", { name: "call.unmute" }));

		expect(onToggleMic).toHaveBeenCalledTimes(1);
	});

	it("hides the camera control when there is no video track", () => {
		renderControls({ canToggleCamera: false });

		expect(screen.queryByRole("button", { name: "call.cameraOff" })).toBeNull();
	});

	it("shows the camera switch only when another camera exists", () => {
		const onSwitchCamera = vi.fn();
		renderControls({ canSwitchCamera: true, onSwitchCamera });

		fireEvent.click(screen.getByRole("button", { name: "call.switchCamera" }));

		expect(onSwitchCamera).toHaveBeenCalledTimes(1);
	});

	it("hides the camera switch when there is only one camera", () => {
		renderControls({ canSwitchCamera: false });

		expect(
			screen.queryByRole("button", { name: "call.switchCamera" }),
		).toBeNull();
	});

	it("toggles screen sharing when the transport supports it", () => {
		const onToggleScreenShare = vi.fn();
		renderControls({
			canScreenShare: true,
			screenShareEnabled: false,
			onToggleScreenShare,
		});
		fireEvent.click(screen.getByRole("button", { name: "call.screenShareOn" }));
		expect(onToggleScreenShare).toHaveBeenCalledTimes(1);
	});

	it("ends a direct call", () => {
		const onEnd = vi.fn();
		renderControls({ onEnd });

		fireEvent.click(screen.getByRole("button", { name: "call.hangup" }));

		expect(onEnd).toHaveBeenCalledTimes(1);
	});

	it("leaves a group call instead of ending it", () => {
		const onEnd = vi.fn();
		renderControls({ endKind: "leave", onEnd });

		fireEvent.click(screen.getByRole("button", { name: "call.leave" }));

		expect(onEnd).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("button", { name: "call.hangup" })).toBeNull();
	});
});
