import type { Track } from "livekit-client";
import { type CSSProperties, type Ref, useCallback } from "react";
import { useAttachedStream, useAttachedTrack } from "./useAttachedTrack.ts";

export interface VideoSurfaceProps {
	// ref is a regular React 19 ref prop, so a caller can read the element.
	ref?: Ref<HTMLVideoElement>;
	// stream is the 1-1 media source; track is the LiveKit one. Exactly one
	// of them is normally set.
	stream?: MediaStream;
	track?: Track;
	muted?: boolean;
	label?: string;
	// mirrored shows the local preview the way a mirror does.
	mirrored?: boolean;
	fit?: "cover" | "contain";
	testId?: string;
	encrypted?: boolean;
	style?: CSSProperties;
}

// VideoSurface is the one video element of the call UI: the 1-1 remote and
// local previews and the group-call tiles all render through it. It only
// owns the element; the caller positions it and adds avatars or labels.
export function VideoSurface({
	ref,
	stream,
	track,
	muted = false,
	label,
	mirrored = false,
	fit = "cover",
	testId,
	encrypted,
	style,
}: VideoSurfaceProps) {
	const streamRef = useAttachedStream(stream);
	const trackRef = useAttachedTrack<HTMLVideoElement>(track);

	const setRef = useCallback(
		(element: HTMLVideoElement | null) => {
			streamRef.current = element;
			trackRef.current = element;
			if (typeof ref === "function") {
				ref(element);
				return;
			}
			if (ref !== null && ref !== undefined) {
				ref.current = element;
			}
		},
		[ref, streamRef, trackRef],
	);

	return (
		<video
			ref={setRef}
			autoPlay
			playsInline
			muted={muted}
			aria-label={label}
			data-testid={testId}
			data-encrypted={encrypted}
			style={{
				width: "100%",
				height: "100%",
				objectFit: fit,
				transform: mirrored ? "scaleX(-1)" : undefined,
				background: "black",
				...style,
			}}
		/>
	);
}
