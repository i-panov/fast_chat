import type { VideoThumbnail } from "expo-video";
import { useVideoPlayer } from "expo-video";
import { useEffect, useState } from "react";

// useMobileVideoThumbnail decodes one frame of a local video through the
// native expo-video thumbnail generator. It only runs once the caller has the
// decrypted file on disk, so the poster never leaks ciphertext or loads a
// remote video twice.
export function useMobileVideoThumbnail(
	uri: string | null,
): VideoThumbnail | null {
	const player = useVideoPlayer(uri);
	const [thumbnail, setThumbnail] = useState<VideoThumbnail | null>(null);

	useEffect(() => {
		setThumbnail(null);
		if (uri === null) return;
		let cancelled = false;
		let requested = false;

		const generate = (): void => {
			if (cancelled || requested) return;
			requested = true;
			const duration = player.duration;
			const time = duration > 0 ? Math.min(0.1, duration / 2) : 0.1;
			void player
				.generateThumbnailsAsync(time, { maxWidth: 320 })
				.then((thumbs) => {
					const first = thumbs[0];
					if (!cancelled && first !== undefined) setThumbnail(first);
				})
				.catch(() => undefined);
		};

		if (player.status === "readyToPlay") {
			generate();
			return () => {
				cancelled = true;
			};
		}

		const subscription = player.addListener("statusChange", (payload) => {
			if (payload.status === "readyToPlay") generate();
		});
		return () => {
			cancelled = true;
			subscription.remove();
		};
	}, [player, uri]);

	return thumbnail;
}
