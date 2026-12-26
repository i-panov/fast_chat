import {
	type CallQuality,
	isWeakCallDevice,
	nextVideoCap,
	orderRemoteParticipants,
} from "@fastchat/shared/calls/groupCallPolicy";
import {
	BaseKeyProvider,
	ConnectionQuality,
	type DisconnectReason,
	isE2EESupported,
	type Participant,
	type RemoteTrackPublication,
	Room,
	RoomEvent,
	Track,
} from "livekit-client";
import type { MediaWarning } from "../types/groupCall.ts";

export type GroupCallPhase =
	"idle" | "connecting" | "connected" | "reconnecting" | "disconnected";

export interface GroupCallMediaState {
	micEnabled: boolean;
	cameraEnabled: boolean;
	warning: MediaWarning;
}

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

	readonly room: Room;

	constructor() {
		// A weak device starts one ladder step lower instead of waiting for
		// the first poor-connection event. ConnectionQuality then adjusts it.
		if (typeof navigator !== "undefined") {
			const cores = navigator.hardwareConcurrency ?? 8;
			const memory =
				(navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
			if (isWeakCallDevice(cores, memory)) {
				this.baseVideoCap = 4;
				this.videoCap = 4;
				this.lowQuality = true;
			}
		}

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
			.on(RoomEvent.Disconnected, (reason) => {
				this.disconnectReason = reason;
				this.setPhase("disconnected");
			})
			.on(RoomEvent.ParticipantConnected, () => this.afterTopologyChange())
			.on(RoomEvent.ParticipantDisconnected, () => this.afterTopologyChange())
			.on(RoomEvent.TrackPublished, () => this.afterTopologyChange())
			.on(RoomEvent.TrackUnpublished, () => this.afterTopologyChange())
			.on(RoomEvent.LocalTrackPublished, () => this.emit())
			.on(RoomEvent.LocalTrackUnpublished, () => this.emit())
			.on(RoomEvent.TrackSubscribed, () => this.emit())
			.on(RoomEvent.TrackUnsubscribed, () => this.emit())
			.on(RoomEvent.TrackMuted, () => this.emit())
			.on(RoomEvent.TrackUnmuted, () => this.emit())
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
		return isE2EESupported();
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
		await this.room.connect(url, token);
		// E2EE must be on before any track is published: a track published
		// earlier would leave the browser as plaintext for that frame window.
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

		this.screenShareEnabled = this.room.localParticipant.isScreenShareEnabled;
		await this.refreshCameraCapability();
		this.applyVideoPolicy();
		this.emit();

		let warning: MediaWarning = null;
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

	async setScreenShareEnabled(enabled: boolean): Promise<void> {
		try {
			await this.room.localParticipant.setScreenShareEnabled(enabled);
		} finally {
			this.screenShareEnabled =
				this.room.localParticipant.isScreenShareEnabled === true;
			this.emit();
		}
	}

	isScreenShareEnabled(): boolean {
		return this.screenShareEnabled;
	}

	// switchCamera cycles the active video input. switchActiveDevice keeps
	// the published track and its E2EE pipeline intact.
	async switchCamera(): Promise<void> {
		const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
			(device) => device.kind === "videoinput",
		);
		if (devices.length < 2) return;

		const publication = this.room.localParticipant.getTrackPublication(
			Track.Source.Camera,
		);
		const currentId =
			publication?.track?.mediaStreamTrack.getSettings().deviceId;
		const index = Math.max(
			0,
			devices.findIndex((device) => device.deviceId === currentId),
		);
		const next = devices[(index + 1) % devices.length];

		await this.room.switchActiveDevice("videoinput", next.deviceId);
		await this.refreshCameraCapability();
		this.emit();
	}

	private async refreshCameraCapability(): Promise<void> {
		const publication = this.room.localParticipant.getTrackPublication(
			Track.Source.Camera,
		);
		const settings = publication?.track?.mediaStreamTrack.getSettings();
		this.facingMode =
			settings?.facingMode === "environment" ? "environment" : "user";

		try {
			const devices = await navigator.mediaDevices.enumerateDevices();
			this.canSwitchCamera =
				devices.filter((device) => device.kind === "videoinput").length > 1;
		} catch {
			this.canSwitchCamera = false;
		}
	}

	async setAudioOnly(enabled: boolean): Promise<void> {
		this.audioOnly = enabled;
		if (enabled) {
			if (this.screenShareEnabled) {
				await this.room.localParticipant
					.setScreenShareEnabled(false)
					.catch(() => {});
				this.screenShareEnabled = false;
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

		return () => this.listeners.delete(listener);
	}

	async disconnect(): Promise<void> {
		await this.room.disconnect();
		this.setPhase("disconnected");
	}

	private applyQuality(quality: ConnectionQuality): void {
		// The ladder only changes subscriptions and simulcast dimensions; it
		// never disables E2EE. Lost is the last step before an audio-only
		// fallback that the user can force from the controls.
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
	// step, keeping active speakers and the pinned participant first. It never
	// touches audio subscriptions, so a capped participant remains audible.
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
