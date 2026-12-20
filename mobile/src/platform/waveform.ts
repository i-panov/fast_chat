import { computeNativeWaveform } from "../../modules/fastchat-unified-push/index.ts";

// computeWaveformPeaks asks the native module to decode the file and return
// normalized RMS bars. An unavailable method or a decode failure yields null
// so the audio attachment keeps its compact fallback instead of empty bars.
export async function computeWaveformPeaks(
	uri: string,
	bars: number,
): Promise<number[] | null> {
	const peaks = await computeNativeWaveform(uri, bars);
	if (peaks.length !== bars) return null;
	return peaks.map((peak) =>
		Number.isFinite(peak) ? Math.max(0.12, Math.min(1, peak)) : 0.12,
	);
}
