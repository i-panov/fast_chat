import { useEffect, useState } from "react";
import { computeWaveformPeaks } from "../../../platform/waveform.ts";

const MAX_CACHED_WAVEFORMS = 100;
const cache = new Map<string, number[]>();

export function useMobileAudioWaveform(
	uri: string | null,
	bars: number,
): number[] | null {
	const cacheKey = uri === null ? null : `${uri}|${bars}`;
	const [peaks, setPeaks] = useState<number[] | null>(() =>
		cacheKey === null ? null : (cache.get(cacheKey) ?? null),
	);

	useEffect(() => {
		if (uri === null || cacheKey === null) {
			setPeaks(null);
			return;
		}
		const cached = cache.get(cacheKey);
		if (cached !== undefined) {
			setPeaks(cached);
			return;
		}
		let cancelled = false;
		void computeWaveformPeaks(uri, bars).then((computed) => {
			if (cancelled || computed === null) return;
			cache.set(cacheKey, computed);
			if (cache.size > MAX_CACHED_WAVEFORMS) {
				const oldest = cache.keys().next().value;
				if (oldest !== undefined) cache.delete(oldest);
			}
			setPeaks(computed);
		});
		return () => {
			cancelled = true;
		};
	}, [bars, cacheKey, uri]);

	return peaks;
}
