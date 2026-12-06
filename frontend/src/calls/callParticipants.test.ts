import { describe, expect, it } from "vitest";
import { directParticipants, groupParticipants } from "./callParticipants.ts";
import type { CallView } from "./callTypes.ts";

function stream(kind: "video" | "audio"): MediaStream {
	const make = () => ({
		enabled: true,
		readyState: "live" as MediaStreamTrackState,
	});

	return {
		getVideoTracks: () => (kind === "video" ? [make()] : []),
		getAudioTracks: () => (kind === "audio" ? [make()] : []),
	} as unknown as MediaStream;
}

function call(overrides: Partial<CallView> = {}): CallView {
	return {
		phase: "active",
		muted: false,
		cameraOn: true,
		...overrides,
	};
}

const me = { id: "me", name: "Me" };

describe("directParticipants", () => {
	it("resolves the caller's peer from the chat when peerId is absent", () => {
		const remoteStream = stream("video");
		const participants = directParticipants(
			call({ chatId: "chat-1", remoteStream }),
			me,
			{ id: "bob", name: "Bob" },
		);

		expect(participants).toHaveLength(2);
		expect(participants[1]).toMatchObject({
			id: "bob",
			name: "Bob",
			isLocal: false,
			isCameraEnabled: true,
			stream: remoteStream,
		});
	});

	it("keeps an audio-only remote participant", () => {
		const remoteStream = stream("audio");
		const participants = directParticipants(
			call({ peerId: "bob", peerNick: "Bob", remoteStream }),
			me,
		);

		expect(participants[1]).toMatchObject({
			id: "bob",
			isCameraEnabled: false,
			stream: remoteStream,
		});
	});

	it("does not invent a remote participant without a peer", () => {
		const participants = directParticipants(call(), me);

		expect(participants).toHaveLength(1);
		expect(participants[0].isLocal).toBe(true);
	});
});

describe("groupParticipants", () => {
	function participant(
		identity: string,
		overrides: Partial<{
			name: string;
			isLocal: boolean;
			isSpeaking: boolean;
			isMicrophoneEnabled: boolean;
			isCameraEnabled: boolean;
			isEncrypted: boolean;
			videoTrack: unknown;
		}> = {},
	) {
		const videoTrack = overrides.videoTrack;

		return {
			identity,
			name: overrides.name ?? "",
			isLocal: overrides.isLocal ?? false,
			isSpeaking: overrides.isSpeaking ?? false,
			isMicrophoneEnabled: overrides.isMicrophoneEnabled ?? true,
			isCameraEnabled: overrides.isCameraEnabled ?? true,
			isEncrypted: overrides.isEncrypted ?? false,
			getTrackPublication: (source: string) =>
				source === "camera" && videoTrack !== undefined
					? { videoTrack }
					: undefined,
		};
	}

	it("puts the local participant first and falls back to the identity", () => {
		const track = { kind: "video" };
		const mapped = groupParticipants([
			participant("bob", { name: "Bob", videoTrack: track }),
			participant("me", { isLocal: true, isEncrypted: true }),
		] as never);

		expect(mapped.map((entry) => entry.id)).toEqual(["me", "bob"]);
		expect(mapped[0]).toMatchObject({
			name: "me",
			isLocal: true,
			isCameraEnabled: true,
			encrypted: true,
		});
		expect(mapped[1]).toMatchObject({ name: "Bob", videoTrack: track });
	});

	it("keeps the input order when the local participant is missing", () => {
		const mapped = groupParticipants([
			participant("bob"),
			participant("carol", { isSpeaking: true }),
		] as never);

		expect(mapped.map((entry) => entry.id)).toEqual(["bob", "carol"]);
		expect(mapped[1].isSpeaking).toBe(true);
	});
});
