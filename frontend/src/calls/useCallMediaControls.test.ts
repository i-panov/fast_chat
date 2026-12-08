import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	type CallMediaControlSource,
	useCallMediaControls,
} from "./useCallMediaControls.ts";

function source(
	overrides: Partial<CallMediaControlSource> = {},
): CallMediaControlSource {
	return {
		micEnabled: true,
		cameraEnabled: true,
		setMicEnabled: vi.fn(async () => {}),
		setCameraEnabled: vi.fn(async () => {}),
		switchCamera: vi.fn(async () => {}),
		...overrides,
	};
}

describe("useCallMediaControls", () => {
	it("keeps callbacks referentially stable when state does not change", () => {
		const s = source();
		const { result, rerender } = renderHook(
			({ current }: { current: CallMediaControlSource }) =>
				useCallMediaControls(current),
			{ initialProps: { current: s } },
		);

		const first = result.current;
		rerender({ current: s });

		expect(result.current.toggleMic).toBe(first.toggleMic);
		expect(result.current.toggleCamera).toBe(first.toggleCamera);
		expect(result.current.switchCamera).toBe(first.switchCamera);

		// A recreated source object with the same values (what a hook
		// returning a fresh object every render produces) must not
		// recreate the callbacks either.
		rerender({ current: { ...s } });

		expect(result.current.toggleMic).toBe(first.toggleMic);
		expect(result.current.toggleCamera).toBe(first.toggleCamera);
		expect(result.current.switchCamera).toBe(first.switchCamera);
	});

	it("forwards toggles to the underlying transport", () => {
		const setMicEnabled = vi.fn(async () => {});
		const setCameraEnabled = vi.fn(async () => {});
		const switchCamera = vi.fn(async () => {});
		const { result } = renderHook(() =>
			useCallMediaControls({
				micEnabled: true,
				cameraEnabled: false,
				setMicEnabled,
				setCameraEnabled,
				switchCamera,
			}),
		);

		result.current.toggleMic();
		expect(setMicEnabled).toHaveBeenCalledWith(false);

		result.current.toggleCamera();
		expect(setCameraEnabled).toHaveBeenCalledWith(true);

		const switchCameraControl = result.current.switchCamera;
		expect(switchCameraControl).toBeDefined();
		switchCameraControl?.();
		expect(switchCamera).toHaveBeenCalledTimes(1);
	});

	it("returns no switchCamera when the transport has none", () => {
		const { result } = renderHook(() =>
			useCallMediaControls({
				micEnabled: true,
				cameraEnabled: true,
				setMicEnabled: vi.fn(async () => {}),
				setCameraEnabled: vi.fn(async () => {}),
				switchCamera: undefined,
			}),
		);

		expect(result.current.switchCamera).toBeUndefined();
	});
});
