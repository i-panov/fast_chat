import {
	BaseKeyProvider,
	type E2eeRoomApi,
	ExternalE2EEKeyProvider,
	isE2EESupported,
	type RemoteTrack,
	Room,
	RoomEvent,
	Track,
} from "livekit-client";
import type {
	ConnectOptions,
	RotationMode,
	Sample,
	SpikeEvent,
	Stats,
} from "./types";

const localCanvas = document.querySelector<HTMLCanvasElement>("#local-canvas");
const remoteVideo = document.querySelector<HTMLVideoElement>("#remote-video");
const logElement = document.querySelector<HTMLPreElement>("#log");

if (!localCanvas || !remoteVideo) {
	throw new Error("spike page is missing its canvas or video element");
}

const canvas: HTMLCanvasElement = localCanvas;
const video: HTMLVideoElement = remoteVideo;

const events: SpikeEvent[] = [];
let samples: Sample[] = [];
let frameMarks: number[] = [];
let remoteFrames = 0;
let sampleTimer: number | undefined;
let drawTimer: number | undefined;

let room: Room | null = null;
let mode: RotationMode = "simple";
let simpleProvider: ExternalE2EEKeyProvider | null = null;
let versionedProvider: VersionedKeyProvider | null = null;

const log = (type: string, detail?: string) => {
	events.push({ t: Math.round(performance.now()), type, detail });
	if (logElement) {
		logElement.textContent = events
			.slice(-30)
			.map(
				(event) =>
					`${event.t}ms ${event.type}${event.detail ? ` ${event.detail}` : ""}`,
			)
			.join("\n");
	}
};

/**
 * The provider from the spec: one shared passphrase, no per-participant keys.
 * `setKey` writes the new material into ring slot 0 and makes it current, so
 * frames still carrying the previous slot-0 key are lost.
 */
class VersionedKeyProvider extends BaseKeyProvider {
	constructor() {
		super({ sharedKey: true, ratchetWindowSize: 0, failureTolerance: -1 });
	}

	async setKeyVersion(key: ArrayBuffer, keyIndex: number): Promise<void> {
		const material = await crypto.subtle.importKey("raw", key, "HKDF", false, [
			"deriveBits",
			"deriveKey",
		]);
		// A distinct slot keeps the previous version decryptable for in-flight
		// frames, which is what the design's rotation section assumes.
		this.onSetEncryptionKey(material, undefined, keyIndex);
	}
}

async function keyMaterial(version: number): Promise<ArrayBuffer> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(`fastchat-group-call-spike-key-v${version}`),
	);
	return digest;
}

function createWorker(): Worker {
	return new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), {
		type: "module",
		name: "livekit-e2ee-spike",
	});
}

async function createProvider(kind: RotationMode) {
	if (kind === "simple") {
		const provider = new ExternalE2EEKeyProvider();
		await provider.setKey(await keyMaterial(1));
		return provider;
	}
	const provider = new VersionedKeyProvider();
	await provider.setKeyVersion(await keyMaterial(1), 0);
	return provider;
}

function classify(r: number, g: number, b: number): string {
	if (g > 120 && r < 130 && b < 130 && g > r + 40) return "green";
	if (r > 120 && g < 130 && b < 130 && r > g + 40) return "red";
	return "other";
}

function startDrawing() {
	const context = canvas.getContext("2d");
	if (!context) throw new Error("canvas 2d context unavailable");
	const draw = () => {
		const phase = Math.floor(performance.now() / 500) % 2;
		context.fillStyle = phase === 0 ? "#00d000" : "#d00000";
		context.fillRect(0, 0, canvas.width, canvas.height);
		// A moving marker keeps the encoder busy so frame-rate checks are
		// meaningful even with a flat background.
		const x = (performance.now() / 8) % (canvas.width - 16);
		context.fillStyle = "#ffffff";
		context.fillRect(x, 4, 16, 16);
	};
	draw();
	drawTimer = window.setInterval(draw, 33);
}

function startSampling() {
	const probe = document.createElement("canvas");
	probe.width = 32;
	probe.height = 32;
	const context = probe.getContext("2d", { willReadFrequently: true });
	if (!context) throw new Error("probe 2d context unavailable");
	sampleTimer = window.setInterval(() => {
		if (video.readyState < 2) return;
		context.drawImage(video, 0, 0, probe.width, probe.height);
		const pixel = context.getImageData(16, 16, 1, 1).data;
		const r = pixel[0] ?? 0;
		const g = pixel[1] ?? 0;
		const b = pixel[2] ?? 0;
		samples.push({
			t: Math.round(performance.now()),
			r,
			g,
			b,
			kind: classify(r, g, b),
		});
		if (samples.length > 400) samples = samples.slice(-400);
	}, 100);
}

function startFrameCounter() {
	const count = () => {
		remoteFrames += 1;
		frameMarks.push(Math.round(performance.now()));
		if (frameMarks.length > 2000) frameMarks = frameMarks.slice(-2000);
		if (typeof video.requestVideoFrameCallback === "function") {
			video.requestVideoFrameCallback(count);
		}
	};
	if (typeof video.requestVideoFrameCallback === "function") {
		video.requestVideoFrameCallback(count);
	}
}

function stats(): Stats {
	if (!room) throw new Error("connect first");
	const remote = Array.from(room.remoteParticipants.values())[0];
	return {
		e2eeSupported: isE2EESupported(),
		e2eeEnabled: room.localParticipant.isE2EEEnabled,
		connectionState: room.state,
		remoteFrames,
		remoteCurrentTime: Math.round(video.currentTime * 1000) / 1000,
		remoteWidth: video.videoWidth,
		remoteHeight: video.videoHeight,
		encrypted: remote?.isEncrypted ?? false,
		participants: room.remoteParticipants.size,
		samples: [...samples],
		frameMarks: [...frameMarks],
		events: [...events],
	};
}

async function connect(options: ConnectOptions): Promise<Stats> {
	mode = options.mode;
	const provider = await createProvider(mode);
	if (provider instanceof ExternalE2EEKeyProvider) {
		simpleProvider = provider;
	} else {
		versionedProvider = provider;
	}

	room = new Room({
		adaptiveStream: false,
		dynacast: false,
		encryption: { keyProvider: provider, worker: createWorker() },
	});

	room.on(RoomEvent.ConnectionStateChanged, (state) =>
		log("connectionState", String(state)),
	);
	room.on(RoomEvent.Disconnected, (reason) =>
		log("disconnected", String(reason)),
	);
	room.on(RoomEvent.Reconnecting, () => log("reconnecting"));
	room.on(RoomEvent.Reconnected, () => log("reconnected"));
	room.on(RoomEvent.EncryptionError, (error, participant) =>
		log(
			"encryptionError",
			`${error.message} (${participant?.identity ?? "no identity"})`,
		),
	);
	room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
		log("trackSubscribed", `${track.kind} ${track.sid}`);
		if (track.kind === Track.Kind.Video) {
			track.attach(video);
			startFrameCounter();
			startSampling();
		}
	});
	room.on(RoomEvent.TrackUnsubscribed, (track) => {
		log("trackUnsubscribed", `${track.kind} ${track.sid}`);
	});
	room.on(
		RoomEvent.ParticipantEncryptionStatusChanged,
		(encrypted, participant) =>
			log("participantEncryption", `${participant?.identity} ${encrypted}`),
	);

	await room.connect(options.url, options.token);
	log("connected", room.state);

	// The E2EE extension adds this method to Room at runtime; the static Room
	// type does not include it.
	await (room as Room & E2eeRoomApi).setE2EEEnabled(true);
	log("e2eeEnabled", String(room.localParticipant.isE2EEEnabled));

	startDrawing();
	const stream = canvas.captureStream(30);
	const [track] = stream.getVideoTracks();
	if (!track) throw new Error("canvas captureStream produced no video track");
	track.contentHint = "motion";
	await room.localParticipant.publishTrack(track, {
		name: "spike-camera",
		source: Track.Source.Camera,
	});
	log("published", `e2ee=${room.localParticipant.isE2EEEnabled}`);

	return stats();
}

async function rotate(version: number): Promise<Stats> {
	if (mode === "simple") {
		if (!simpleProvider) throw new Error("simple provider is not configured");
		await simpleProvider.setKey(await keyMaterial(version));
	} else {
		if (!versionedProvider)
			throw new Error("versioned provider is not configured");
		await versionedProvider.setKeyVersion(
			await keyMaterial(version),
			version - 1,
		);
	}
	log("rotated", `v${version} mode=${mode}`);
	return stats();
}

window.spike = {
	connect,
	rotate,
	stats,
	clearSamples: () => {
		samples = [];
	},
	now: () => Math.round(performance.now()),
};

window.addEventListener("beforeunload", () => {
	if (drawTimer !== undefined) window.clearInterval(drawTimer);
	if (sampleTimer !== undefined) window.clearInterval(sampleTimer);
	void room?.disconnect();
});
