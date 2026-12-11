import {
	BaseKeyProvider,
	isE2EESupported,
	type Participant,
	Room,
	RoomEvent,
} from "livekit-client";

export type GroupCallPhase =
	| "idle"
	| "connecting"
	| "connected"
	| "reconnecting"
	| "disconnected";

// VersionedKeyProvider keeps every published key in its own ring slot. The
// previous version stays decryptable for frames that are already in flight;
// replacing slot 0 instead produces decrypt errors until the next keyframe.
class VersionedKeyProvider extends BaseKeyProvider {
	constructor() {
		super({ sharedKey: true, ratchetWindowSize: 0, failureTolerance: -1 });
	}

	async setKeyVersion(key: Uint8Array, keyIndex: number): Promise<void> {
		const material = await crypto.subtle.importKey(
			"raw",
			key.slice(),
			"HKDF",
			false,
			["deriveBits", "deriveKey"],
		);
		this.onSetEncryptionKey(material, undefined, keyIndex);
	}
}

function createE2EEWorker(): Worker {
	return new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), {
		type: "module",
		name: "fastchat-group-call-e2ee",
	});
}

// GroupCallManager owns one LiveKit room and its E2EE key ring. It exposes
// plain participant state; the React hook and the overlay decide what to
// render and what to subscribe to.
export class GroupCallManager {
	private readonly provider = new VersionedKeyProvider();
	private readonly listeners = new Set<() => void>();
	private phase: GroupCallPhase = "idle";
	private keyIndex = 0;

	readonly room: Room;

	constructor() {
		this.room = new Room({
			adaptiveStream: true,
			dynacast: true,
			encryption: {
				keyProvider: this.provider,
				worker: createE2EEWorker(),
			},
		});

		this.room
			.on(RoomEvent.Connected, () => this.setPhase("connected"))
			.on(RoomEvent.Reconnecting, () => this.setPhase("reconnecting"))
			.on(RoomEvent.Reconnected, () => this.setPhase("connected"))
			.on(RoomEvent.Disconnected, () => this.setPhase("disconnected"))
			.on(RoomEvent.ParticipantConnected, () => this.emit())
			.on(RoomEvent.ParticipantDisconnected, () => this.emit())
			.on(RoomEvent.TrackSubscribed, () => this.emit())
			.on(RoomEvent.TrackUnsubscribed, () => this.emit())
			.on(RoomEvent.TrackMuted, () => this.emit())
			.on(RoomEvent.TrackUnmuted, () => this.emit())
			.on(RoomEvent.ActiveSpeakersChanged, () => this.emit())
			.on(RoomEvent.EncryptionError, (error) => {
				console.error("group call encryption error", error);
			});
	}

	static isSupported(): boolean {
		return isE2EESupported();
	}

	async connect(
		url: string,
		token: string,
		key: Uint8Array,
		keyVersion: number,
	): Promise<void> {
		this.setPhase("connecting");
		await this.provider.setKeyVersion(key, keyVersion);
		this.keyIndex = keyVersion;
		await this.room.connect(url, token);
		// E2EE must be on before any track is published: a track published
		// earlier would leave the browser as plaintext for that frame window.
		await this.room.setE2EEEnabled(true);
		await this.room.localParticipant.setMicrophoneEnabled(true);
		await this.room.localParticipant.setCameraEnabled(true);
	}

	async setKey(version: number, key: Uint8Array): Promise<void> {
		if (version <= this.keyIndex) return;
		await this.provider.setKeyVersion(key, version);
		this.keyIndex = version;
		this.emit();
	}

	async setMicrophoneEnabled(enabled: boolean): Promise<void> {
		await this.room.localParticipant.setMicrophoneEnabled(enabled);
		this.emit();
	}

	async setCameraEnabled(enabled: boolean): Promise<void> {
		await this.room.localParticipant.setCameraEnabled(enabled);
		this.emit();
	}

	participants(): Participant[] {
		return [
			this.room.localParticipant,
			...this.room.remoteParticipants.values(),
		];
	}

	getPhase(): GroupCallPhase {
		return this.phase;
	}

	isMicrophoneEnabled(): boolean {
		return this.room.localParticipant.isMicrophoneEnabled;
	}

	isCameraEnabled(): boolean {
		return this.room.localParticipant.isCameraEnabled;
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);

		return () => this.listeners.delete(listener);
	}

	async disconnect(): Promise<void> {
		await this.room.disconnect();
		this.setPhase("disconnected");
	}

	private setPhase(phase: GroupCallPhase): void {
		this.phase = phase;
		this.emit();
	}

	private emit(): void {
		for (const listener of this.listeners) listener();
	}
}
