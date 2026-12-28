import { useState } from "react";
import { Pressable, Text } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByTestId,
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../test/renderScreen.tsx";
import {
	AudioPlaybackBar,
	AudioPlayerProvider,
	useAudioPlayback,
	useResetAudioOnKey,
} from "./AudioPlayerProvider.tsx";

const mocks = vi.hoisted(() => ({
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

function Harness() {
	const { current, toggle } = useAudioPlayback();
	return (
		<>
			<Pressable
				testID="play-a"
				onPress={() => toggle({ id: "a", uri: "file:///a", name: "Track A" })}
			>
				<Text>A</Text>
			</Pressable>
			<Pressable
				testID="play-b"
				onPress={() => toggle({ id: "b", uri: "file:///b", name: "Track B" })}
			>
				<Text>B</Text>
			</Pressable>
			<Text>{current?.name ?? "none"}</Text>
			<AudioPlaybackBar />
		</>
	);
}

function ScopeHarness() {
	const [scopeKey, setScopeKey] = useState("u1:active");
	useResetAudioOnKey(scopeKey);
	const { current, toggle } = useAudioPlayback();
	return (
		<>
			<Pressable
				testID="play-scoped"
				onPress={() => toggle({ id: "a", uri: "file:///a", name: "Track A" })}
			>
				<Text>Play</Text>
			</Pressable>
			<Pressable testID="lock-scope" onPress={() => setScopeKey("u1:locked")}>
				<Text>Lock</Text>
			</Pressable>
			<Text>{current?.name ?? "none"}</Text>
			<AudioPlaybackBar />
		</>
	);
}

const PLAYBACK_BAR = "audio-playback-bar";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.status.playing = false;
	mocks.status.currentTime = 0;
	mocks.status.duration = 7;
	mocks.status.didJustFinish = false;
});

describe("AudioPlayerProvider", () => {
	it("keeps one active track app-level and switches tracks safely", async () => {
		const rendered = await renderScreen(
			<AudioPlayerProvider>
				<Harness />
			</AudioPlayerProvider>,
		);
		try {
			await pressByTestId(rendered.container, "play-a");
			expect(mocks.player.replace).toHaveBeenCalledWith("file:///a");
			expect(mocks.player.play).toHaveBeenCalledTimes(1);
			expect(
				findAllByText(rendered.container, "Track A").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "play-b");
			expect(mocks.player.pause).toHaveBeenCalledTimes(1);
			expect(mocks.player.replace).toHaveBeenLastCalledWith("file:///b");
			expect(mocks.player.play).toHaveBeenCalledTimes(2);
			expect(findByTestId(rendered.container, PLAYBACK_BAR)).toBeDefined();
			await pressByTestId(rendered.container, "audio-playback-close");
			expect(mocks.player.pause).toHaveBeenCalledTimes(2);
			expect(findAllByTestId(rendered.container, PLAYBACK_BAR).length).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("stops playback when the account or lock scope changes", async () => {
		const rendered = await renderScreen(
			<AudioPlayerProvider>
				<ScopeHarness />
			</AudioPlayerProvider>,
		);
		try {
			await pressByTestId(rendered.container, "play-scoped");
			expect(mocks.player.play).toHaveBeenCalledTimes(1);
			expect(findByTestId(rendered.container, PLAYBACK_BAR)).toBeDefined();
			await pressByTestId(rendered.container, "lock-scope");
			expect(mocks.player.pause).toHaveBeenCalledTimes(1);
			expect(mocks.player.seekTo).toHaveBeenCalledWith(0);
			expect(findAllByTestId(rendered.container, PLAYBACK_BAR).length).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});
