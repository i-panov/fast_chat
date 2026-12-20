import React from "react";

export const CameraView = React.forwardRef(function CameraView(
	props: Record<string, unknown>,
	ref: React.Ref<unknown>,
) {
	React.useImperativeHandle(ref, () => ({
		takePictureAsync: async () => ({ uri: "file:///tmp/camera-photo.jpg" }),
		recordAsync: async () => ({ uri: "file:///tmp/camera-video.mp4" }),
		stopRecording: () => undefined,
	}));
	return React.createElement("CameraView", props);
});

async function permissionGranted() {
	return { granted: true, status: "granted" };
}

function useGrantedPermission() {
	return [
		{ granted: true, status: "granted" },
		permissionGranted,
		permissionGranted,
	];
}

export const useCameraPermissions = useGrantedPermission;
export const useMicrophonePermissions = useGrantedPermission;
