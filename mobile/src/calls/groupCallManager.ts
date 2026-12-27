import {
	type CallQuality,
	isWeakCallDevice,
	nextVideoCap,
	orderRemoteParticipants,
} from "@fastchat/shared/calls/groupCallPolicy";
import {
	AudioSession,
	RNE2EEManager,
	RNKeyProvider,
} from "@livekit/react-native";
import type { MediaStreamTrack } from "@livekit/react-native-webrtc";
import {
	ConnectionQuality,
	type DisconnectReason,
	type Participant,
	type RemoteTrackPublication,
	Room,
	RoomEvent,
	Track,
} from "livekit-client";
import { getNativeDeviceProfile } from "../../modules/fastchat-unified-push/index.ts";

export type GroupCallPhase =
	| "idle"
	| "connecting"
	| "connected"
	| "reconnecting"
	| "disconnected";

export interface GroupCallMediaState {
	micEnabled: boolean;
	cameraEnabled: boolean;
	warning: "microphone" | "camera" | "both" | null;
}

// VersionedKeyProvider stores every published group-call key in its own ring
// slot. The previous version stays decryptable for frames that are already in
// flight; replacing slot 0 instead produces decrypt errors until the next
// keyframe. On React Native the frame cryptor lives in the native WebRTC fork,
// so the shared key goes straight to RNKeyProvider.
class VersionedKeyProvider extends RNKeyProvider {
	constructor() {
		super({ sharedKey: true, ratchetWindowSize: 0, failureTolerance: -1 });
	}

	async setKeyVersion(key: Uint8Array, keyIndex: number): Promise<void> {
		await this.setSharedKey(key, keyIndex);
	}
}

// GroupCallManager owns one LiveKit room and its E2EE key ring. It exposes
// plain participant state; the hook and the screen decide what to render.
export class GroupCallManager {
	private readonly provider = new VersionedKeyProvider();
	private readonly listeners = new Set<() => void>();
	private phase: GroupCallPhase = "idle";
	private keyIndex = 0;
	private activeSpeakerIds: string[] = [];
	private disconnectReason: DisconnectReason | undefined;
	private videoCap = 9;
	private baseVideoCap = 9;
	private lowQuality = false;
	private audioOnly = false;
	private videoParticipantIds: string[] = [];
	private canSwitchCamera = false;
	private facingMode: "user" | "environment" = "user";
	private screenShareEnabled = false;
	private audioStarted = false;

	readonly room: Room;

	constructor() {
		const nativeProfile = getNativeDeviceProfile();
		const nav =
			typeof navigator === "undefined"
				? undefined
				: (navigator as {
						hardwareConcurrency?: number;
						deviceMemory?: number;
					});
		const nativeCores =
			typeof nativeProfile?.cores === "number" && nativeProfile.cores > 0
				? nativeProfile.cores
				: undefined;
		const nativeMemoryGb =
			typeof nativeProfile?.totalMemMb === "number" &&
			nativeProfile.totalMemMb > 0
				? nativeProfile.totalMemMb / 1024
				: undefined;
		const navCores =
			typeof nav?.hardwareConcurrency === "number"
				? nav.hardwareConcurrency
				: undefined;
		const navMemory =
			typeof nav?.deviceMemory === "number" ? nav.deviceMemory : undefined;
		const cores = nativeCores ?? navCores;
		const memory = nativeMemoryGb ?? navMemory;
		// React Native's navigator does not expose either metric. Without a
		// native profile, assume a weak device and start with a conservative
		// video ladder instead of sending full quality to an unknown phone.
		if (cores === undefined || memory === undefined) {
			this.baseVideoCap = 4;
			this.videoCap = 4;
			this.lowQuality = true;
		} else if (isWeakCallDevice(cores, memory)) {
			this.baseVideoCap = 4;
			this.videoCap = 4;
			this.lowQuality = true;
		}

		this.room = new Room({
			adaptiveStream: true,
			dynacast: true,
			encryption: {
				e2eeManager: new RNE2EEManager(this.provider, false),
			},
		});

		this.room
			.on(RoomEvent.Connected, () => this.setPhase("connected"))
			.on(RoomEvent.Reconnecting, () => this.setPhase("reconnecting"))
			.on(RoomEvent.Reconnected, () => this.setPhase("connected"))
			.on(RoomEvent.Disconnected, (reason) => {
				this.disconnectReason = reason;
				this.setPhase("disconnected");
			})
			.on(RoomEvent.ParticipantConnected, () => this.afterTopologyChange())
			.on(RoomEvent.ParticipantDisconnected, () => this.afterTopologyChange())
			.on(RoomEvent.TrackPublished, () => this.afterTopologyChange())
			.on(RoomEvent.TrackUnpublished, () => this.afterTopologyChange())
			.on(RoomEvent.TrackSubscribed, () => this.emit())
			.on(RoomEvent.TrackUnsubscribed, () => this.emit())
			.on(RoomEvent.TrackMuted, () => this.emit())
			.on(RoomEvent.TrackUnmuted, () => this.emit())
			.on(RoomEvent.LocalTrackPublished, () => this.syncScreenShareState())
			.on(RoomEvent.LocalTrackUnpublished, () => this.syncScreenShareState())
			.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
				this.activeSpeakerIds = speakers.map((speaker) => speaker.identity);
				this.afterTopologyChange();
			})
			.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
				if (!participant.isLocal) return;
				this.applyQuality(quality);
			})
			.on(RoomEvent.ParticipantEncryptionStatusChanged, () => this.emit())
			.on(RoomEvent.EncryptionError, (error) => {
				console.error("group call encryption error", error);
			});
	}

	static isSupported(): boolean {
		return true;
	}

	async connect(
		url: string,
		token: string,
		key: Uint8Array,
		keyVersion: number,
	): Promise<GroupCallMediaState> {
		this.setPhase("connecting");
		await this.provider.setKeyVersion(key, keyVersion);
		this.keyIndex = keyVersion;
		try {
			await AudioSession.startAudioSession();
			this.audioStarted = true;
			await this.room.connect(url, token);
		} catch (err) {
			await this.stopAudio();
			throw err;
		}
		// E2EE must be on before any track is published: a track published
		// earlier would leave the device as plaintext for that frame window.
		await this.room.setE2EEEnabled(true);
		if (!this.room.localParticipant.isE2EEEnabled) {
			throw new Error("e2eeUnsupported");
		}

		// A denied camera/microphone permission must not abort the call:
		// joining audio-only (or camera-only) is allowed and explained in the
		// UI. The user can retry from the controls later.
		let micEnabled = true;
		try {
			await this.room.localParticipant.setMicrophoneEnabled(true);
		} catch {
			micEnabled = false;
		}

		let cameraEnabled = true;
		try {
			await this.room.localParticipant.setCameraEnabled(true);
		} catch {
			cameraEnabled = false;
		}

		this.syncScreenShareState();
		await this.refreshCameraCapability();
		this.applyVideoPolicy();
		this.emit();

		let warning: GroupCallMediaState["warning"] = null;
		if (!micEnabled && !cameraEnabled) warning = "both";
		else if (!micEnabled) warning = "microphone";
		else if (!cameraEnabled) warning = "camera";

		return { micEnabled, cameraEnabled, warning };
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
		if (enabled) await this.refreshCameraCapability();
		this.emit();
	}

	// switchCamera flips the device camera on the published video track
	// without touching the E2EE pipeline.
	async switchCamera(): Promise<void> {
		const publication = this.room.localParticipant.getTrackPublication(
			Track.Source.Camera,
		);
		const track = publication?.track?.mediaStreamTrack as
			| (MediaStreamTrack & { _switchCamera?: () => void })
			| undefined;
		if (track !== undefined && typeof track._switchCamera === "function") {
			track._switchCamera();
			this.facingMode = this.facingMode === "user" ? "environment" : "user";
			this.canSwitchCamera = true;
			this.emit();
		}
	}

	private async refreshCameraCapability(): Promise<void> {
		const publication = this.room.localParticipant.getTrackPublication(
			Track.Source.Camera,
		);
		if (publication?.track === undefined) {
			this.canSwitchCamera = false;
			this.facingMode = "user";
			return;
		}
		const settings = publication.track.mediaStreamTrack.getSettings();
		if (settings.facingMode === "environment") {
			this.facingMode = "environment";
		}
		this.canSwitchCamera = true;
	}

	async setScreenShareEnabled(enabled: boolean): Promise<void> {
		await this.room.localParticipant.setScreenShareEnabled(enabled);
		this.syncScreenShareState();
	}

	private syncScreenShareState(): void {
		this.screenShareEnabled =
			this.room.localParticipant.isScreenShareEnabled === true ||
			this.room.localParticipant.getTrackPublication(Track.Source.ScreenShare)
				?.track !== undefined;
		this.emit();
	}

	isScreenShareEnabled(): boolean {
		return this.screenShareEnabled;
	}

	async setAudioOnly(enabled: boolean): Promise<void> {
		this.audioOnly = enabled;
		if (enabled) {
			if (this.screenShareEnabled) {
				await this.room.localParticipant
					.setScreenShareEnabled(false)
					.catch(() => undefined);
				this.syncScreenShareState();
			}
			await this.room.localParticipant.setCameraEnabled(false).catch(() => {});
		}
		this.applyVideoPolicy();
		this.emit();
	}

	isAudioOnly(): boolean {
		return this.audioOnly;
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

	getDisconnectReason(): DisconnectReason | undefined {
		return this.disconnectReason;
	}

	getActiveSpeakerIds(): string[] {
		return this.activeSpeakerIds;
	}

	getVideoCap(): number {
		return this.audioOnly ? 0 : this.videoCap;
	}

	getVideoParticipantIds(): string[] {
		return this.videoParticipantIds;
	}

	isMicrophoneEnabled(): boolean {
		return this.room.localParticipant.isMicrophoneEnabled;
	}

	isCameraEnabled(): boolean {
		return this.room.localParticipant.isCameraEnabled;
	}

	getCanSwitchCamera(): boolean {
		return this.canSwitchCamera;
	}

	getFacingMode(): "user" | "environment" {
		return this.facingMode;
	}

	// isE2EEEnabled is true only while the local participant and every remote
	// participant are actually encrypted. A plaintext remote track must make
	// the badge disappear instead of lying.
	isE2EEEnabled(): boolean {
		if (!this.room.localParticipant.isE2EEEnabled) return false;
		for (const participant of this.room.remoteParticipants.values()) {
			if (!participant.isEncrypted) return false;
		}

		return true;
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);

		return () => {
			this.listeners.delete(listener);
		};
	}

	async disconnect(): Promise<void> {
		await this.room.disconnect();
		await this.stopAudio();
		this.setPhase("disconnected");
	}

	private async stopAudio(): Promise<void> {
		if (!this.audioStarted) return;
		this.audioStarted = false;
		try {
			await AudioSession.stopAudioSession();
		} catch {
			// Best-effort: the room is already gone.
		}
	}

	private applyQuality(quality: ConnectionQuality): void {
		let kind: CallQuality = "good";
		if (quality === ConnectionQuality.Poor) kind = "poor";
		else if (quality === ConnectionQuality.Lost) kind = "lost";
		const next = nextVideoCap(kind, this.baseVideoCap);
		this.videoCap = next.videoCap;
		this.lowQuality = next.lowQuality;
		this.applyVideoPolicy();
		this.emit();
	}

	private afterTopologyChange(): void {
		this.applyVideoPolicy();
		this.emit();
	}

	// applyVideoPolicy caps remote video subscriptions at the current ladder
	// step, keeping active speakers first. It never touches audio, so a
	// capped participant remains audible.
	private applyVideoPolicy(): void {
		const participants = this.participants();
		const ordered = orderRemoteParticipants(
			participants.map((participant) => ({
				identity: participant.identity,
				isLocal: participant.isLocal,
				participant,
			})),
			this.activeSpeakerIds,
		);
		const cap = this.audioOnly ? 0 : this.videoCap;
		const visibleIds: string[] = [];

		for (const entry of ordered) {
			const participant = entry.participant;
			const publication = participant.getTrackPublication(
				Track.Source.Camera,
			) as RemoteTrackPublication | undefined;
			if (
				publication === undefined ||
				typeof publication.setSubscribed !== "function"
			) {
				continue;
			}

			const allow = visibleIds.length < cap;
			if (publication.isSubscribed !== allow) {
				publication.setSubscribed(allow);
			}
			const screenPublication = participant.getTrackPublication(
				Track.Source.ScreenShare,
			) as RemoteTrackPublication | undefined;
			if (
				screenPublication !== undefined &&
				typeof screenPublication.setSubscribed === "function" &&
				screenPublication.isSubscribed !== !this.audioOnly
			) {
				screenPublication.setSubscribed(!this.audioOnly);
			}
			if (allow) {
				visibleIds.push(participant.identity);
				publication.setVideoDimensions(
					this.lowQuality
						? { width: 320, height: 180 }
						: { width: 1280, height: 720 },
				);
			}
		}

		this.videoParticipantIds = visibleIds;
	}

	private setPhase(phase: GroupCallPhase): void {
		this.phase = phase;
		this.emit();
	}

	private emit(): void {
		for (const listener of this.listeners) listener();
	}
}
