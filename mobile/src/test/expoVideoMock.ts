import React from "react";

export function useVideoPlayer(
	_source?: unknown,
	setup?: (player: unknown) => void,
) {
	const player = {
		loop: false,
		status: "readyToPlay",
		duration: 10,
		play: () => undefined,
		pause: () => undefined,
		remove: () => undefined,
		addListener: () => ({ remove: () => undefined }),
		generateThumbnailsAsync: async () => [],
	};
	setup?.(player);
	return player;
}

export function VideoView(props: Record<string, unknown>) {
	return React.createElement("VideoView", props);
}
