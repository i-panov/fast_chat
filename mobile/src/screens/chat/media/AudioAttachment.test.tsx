import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AudioPlayerProvider } from "../../../components/AudioPlayerProvider.tsx";
import {
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { AudioAttachment } from "./AudioAttachment.tsx";

const peaks = Array.from({ length: 28 }, (_, index) =>
	index % 2 === 0 ? 0.8 : 0.3,
);

const mocks = vi.hoisted(() => ({
	computeWaveformPeaks: vi.fn(async (): Promise<number[] | null> => peaks),
	player: {
		play: vi.fn(),
		pause: vi.fn(),
		replace: vi.fn(),
		seekTo: vi.fn(async (_seconds: number) => undefined),
	},
	status: {
		playing: false,
		currentTime: 0,
		duration: 7,
		didJustFinish: false,
	},
}));

vi.mock("expo-audio", () => ({
	useAudioPlayer: () => mocks.player,
	useAudioPlayerStatus: () => mocks.status,
}));

vi.mock("../../../platform/waveform.ts", () => ({
	computeWaveformPeaks: mocks.computeWaveformPeaks,
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.status.playing = false;
	mocks.status.currentTime = 0;
	mocks.status.duration = 7;
	mocks.status.didJustFinish = false;
	mocks.computeWaveformPeaks.mockResolvedValue(peaks);
});

describe("AudioAttachment", () => {
	it("renders a voice message label and toggles playback", async () => {
		const rendered = await renderScreen(
			<AudioPlayerProvider>
				<AudioAttachment
					uri="file:///cache/voice-7s.m4a"
					file={{
						id: "f1",
						originalName: "voice-7s.m4a",
						fileType: "audio",
						mimeType: "audio/mp4",
						size: 1000,
						url: "/api/files/f1",
					}}
				/>
			</AudioPlayerProvider>,
		);
		try {
			expect(
				findAllByText(rendered.container, "Voice message · 7s").length,
			).toBeGreaterThan(0);
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(mocks.computeWaveformPeaks).toHaveBeenCalledWith(
				"file:///cache/voice-7s.m4a",
				28,
			);
			expect(
				findByTestId(rendered.container, "audio-waveform-f1"),
			).toBeDefined();
			await pressByTestId(rendered.container, "audio-attachment-f1");
			expect(mocks.player.play).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("pauses while playing and shows the elapsed time", async () => {
		mocks.status.playing = true;
		mocks.status.currentTime = 3;
		const rendered = await renderScreen(
			<AudioPlayerProvider>
				<AudioAttachment
					uri="file:///cache/track.mp3"
					file={{
						id: "f2",
						originalName: "track.mp3",
						fileType: "audio",
						mimeType: "audio/mpeg",
						size: 1000,
						url: "/api/files/f2",
					}}
				/>
			</AudioPlayerProvider>,
		);
		try {
			expect(
				findAllByText(rendered.container, "track.mp3").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "audio-attachment-f2");
			expect(
				findAllByText(rendered.container, "0:03 / 0:07").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "audio-attachment-f2");
			expect(mocks.player.pause).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("rewinds a finished track", async () => {
		mocks.status.didJustFinish = true;
		const rendered = await renderScreen(
			<AudioPlayerProvider>
				<AudioAttachment
					uri="file:///cache/track.mp3"
					file={{
						id: "f3",
						originalName: "track.mp3",
						fileType: "audio",
						mimeType: "audio/mpeg",
						size: 1000,
						url: "/api/files/f3",
					}}
				/>
			</AudioPlayerProvider>,
		);
		try {
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(mocks.player.seekTo).toHaveBeenCalledWith(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("falls back to the audio icon when decoding fails", async () => {
		mocks.computeWaveformPeaks.mockResolvedValueOnce(null);
		const rendered = await renderScreen(
			<AudioPlayerProvider>
				<AudioAttachment
					uri="file:///cache/voice-9s.m4a"
					file={{
						id: "f9",
						originalName: "voice-9s.m4a",
						fileType: "audio",
						mimeType: "audio/mp4",
						size: 1000,
						url: "/api/files/f9",
					}}
				/>
			</AudioPlayerProvider>,
		);
		try {
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			expect(
				findAllByText(rendered.container, "Voice message · 9s").length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "audio-waveform-f9").length,
			).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});
