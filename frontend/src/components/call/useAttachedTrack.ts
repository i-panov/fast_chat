import { useEffect, useRef } from "react";

// AttachableTrack is the part of a LiveKit track the hooks need. Keeping it
// structural makes the hooks testable without a room.
export interface AttachableTrack {
	attach: (element: HTMLMediaElement) => unknown;
	detach: (element: HTMLMediaElement) => unknown;
}

// useAttachedTrack keeps one LiveKit track attached to a media element for as
// long as the track lives. LiveKit calls attach/detach itself; React owns the
// element. A missing track leaves the element empty instead of throwing.
export function useAttachedTrack<T extends HTMLMediaElement>(
	track: AttachableTrack | undefined,
) {
	const ref = useRef<T | null>(null);

	useEffect(() => {
		const element = ref.current;
		if (element === null || track === undefined) return;

		track.attach(element);

		return () => {
			track.detach(element);
		};
	}, [track]);

	return ref;
}

// useAttachedStream is the browser-native half of the same idea: a
// MediaStream is assigned to srcObject and the explicit play() keeps the
// remote audio going when autoPlay is refused before a user gesture
// (iOS/Safari). A rejected play() is not an error the call can act on.
export function useAttachedStream<
	T extends HTMLMediaElement = HTMLVideoElement,
>(stream: MediaStream | undefined) {
	const ref = useRef<T | null>(null);

	useEffect(() => {
		const element = ref.current;
		if (element === null) return;

		element.srcObject = stream ?? null;
		if (stream !== undefined) {
			try {
				const playback = element.play?.();
				void playback?.catch(() => undefined);
			} catch {
				// A browser without play() on the element keeps autoPlay.
			}
		}

		return () => {
			element.srcObject = null;
		};
	}, [stream]);

	return ref;
}
