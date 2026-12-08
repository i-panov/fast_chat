import { useCallback } from "react";
import type { UseGroupCallResult } from "../types/groupCall.ts";

// CallMediaControlSource is the minimal transport a call surface needs for
// its microphone/camera/switch controls: exactly the group-call fields the
// hook reads, so a group call can be passed directly without an adapter. A
// direct (1-1) call is intentionally not covered: it exposes muted/cameraOn
// + toggleMute/toggleCamera, so it would need an adapter, and its overlay
// already receives stable callbacks from useCall.
export type CallMediaControlSource = Pick<
	UseGroupCallResult,
	| "micEnabled"
	| "cameraEnabled"
	| "setMicEnabled"
	| "setCameraEnabled"
	| "switchCamera"
>;

export interface CallMediaControls {
	toggleMic: () => void;
	toggleCamera: () => void;
	// switchCamera is absent when the transport has no camera to switch
	// to, so the surface can hide the control instead of a no-op.
	switchCamera?: () => void;
}

// useCallMediaControls is the single implementation of stable media-control
// callbacks. Each callback keeps its identity while the state it reads does
// not change, so a memoised overlay does not re-render on every parent
// render. The toggles invert the current state and forward it to the
// transport; a missing switchCamera is propagated as undefined so the
// surface can hide the control instead of calling a no-op.
export function useCallMediaControls(
	source: CallMediaControlSource,
): CallMediaControls {
	const { micEnabled, cameraEnabled, setMicEnabled, setCameraEnabled } = source;
	const { switchCamera: switchTransport } = source;

	const toggleMic = useCallback(() => {
		void setMicEnabled(!micEnabled);
	}, [setMicEnabled, micEnabled]);

	const toggleCamera = useCallback(() => {
		void setCameraEnabled(!cameraEnabled);
	}, [setCameraEnabled, cameraEnabled]);

	const switchCallback = useCallback(() => {
		void switchTransport?.();
	}, [switchTransport]);

	// No useMemo on the bundle: consumers destructure its stable fields, so the fresh object identity is harmless.
	return {
		toggleMic,
		toggleCamera,
		switchCamera: switchTransport === undefined ? undefined : switchCallback,
	};
}
