import { getChatGroupCall, joinGroupCall } from "@fastchat/shared/api";
import {
	ensureGroupCallKey,
	publishNextGroupCallKey,
} from "@fastchat/shared/calls/groupCallKeyExchange";
import {
	type GroupCallEnvelope,
	openGroupCallKey,
} from "@fastchat/shared/calls/groupCallKeys";
import {
	accountOwner,
	errorCode,
	keyBinding,
} from "@fastchat/shared/calls/groupCallSession";
import { fetchServerConfig } from "@fastchat/shared/config/serverConfig";
import type { GroupCall, GroupCallKeyEvent } from "@fastchat/shared/types/api";
import { DisconnectReason, type Participant } from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	GroupCallManager,
	type GroupCallMediaState,
} from "../../../calls/groupCallManager.ts";
import type { GroupCallBus } from "./groupCallBus.ts";

export type GroupCallPhaseState =
	| "idle"
	| "joining"
	| "active"
	| "moved"
	| "ended"
	| "error";

export type GroupMediaWarning = "microphone" | "camera" | "both" | null;

export interface MobileGroupCall {
	phase: GroupCallPhaseState;
	call: GroupCall | null;
	activeCall: GroupCall | null;
	error: string | null;
	participants: Participant[];
	micEnabled: boolean;
	cameraEnabled: boolean;
	screenShareEnabled: boolean;
	encrypted: boolean;
	mediaWarning: GroupMediaWarning;
	audioOnly: boolean;
	activeSpeakerIds: string[];
	videoCap: number;
	videoParticipantIds: string[];
	canSwitchCamera: boolean;
	facingMode: "user" | "environment";
	livekitEnabled: boolean;
	configLoaded: boolean;
	toggleAudioOnly: () => Promise<void>;
	join: () => Promise<void>;
	leave: () => Promise<void>;
	setMicEnabled: (enabled: boolean) => Promise<void>;
	setCameraEnabled: (enabled: boolean) => Promise<void>;
	setScreenShareEnabled: (enabled: boolean) => Promise<void>;
	switchCamera: () => Promise<void>;
}

export interface UseMobileGroupCallOptions {
	token: string | undefined;
	chatId: string | null;
	userId: string | undefined;
	memberIds: string[];
	bus: GroupCallBus;
	managerFactory?: () => GroupCallManager;
	supported?: boolean;
}

// eslint-disable-next-line max-lines-per-function -- one hook owns joining, key distribution, rekey and room lifecycle; splitting it would leak the state.
export function useMobileGroupCall({
	token,
	chatId,
	userId,
	memberIds,
	bus,
	managerFactory,
	supported,
}: UseMobileGroupCallOptions): MobileGroupCall {
	const [phase, setPhase] = useState<GroupCallPhaseState>("idle");
	const [call, setCall] = useState<GroupCall | null>(null);
	const [activeCall, setActiveCall] = useState<GroupCall | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [participants, setParticipants] = useState<Participant[]>([]);
	const [micEnabled, setMicEnabled] = useState(true);
	const [cameraEnabled, setCameraEnabled] = useState(true);
	const [screenShareEnabled, setScreenShareEnabled] = useState(false);
	const [encrypted, setEncrypted] = useState(false);
	const [mediaWarning, setMediaWarning] = useState<GroupMediaWarning>(null);
	const [audioOnly, setAudioOnly] = useState(false);
	const [activeSpeakerIds, setActiveSpeakerIds] = useState<string[]>([]);
	const [videoCap, setVideoCap] = useState(9);
	const [videoParticipantIds, setVideoParticipantIds] = useState<string[]>([]);
	const [canSwitchCamera, setCanSwitchCamera] = useState(false);
	const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
	const [livekitEnabled, setLivekitEnabled] = useState(false);
	const [configLoaded, setConfigLoaded] = useState(false);
	const managerRef = useRef<GroupCallManager | null>(null);
	const unsubscribeRef = useRef<(() => void) | null>(null);
	const phaseRef = useRef<GroupCallPhaseState>("idle");
	const callRef = useRef<GroupCall | null>(null);
	const joiningCallIdRef = useRef<string | null>(null);
	const joinGenerationRef = useRef(0);
	const joinInFlightRef = useRef(false);
	const pendingKeyRef = useRef<{
		callId: string;
		version: number;
		key: Uint8Array;
	} | null>(null);
	const keyVersionRef = useRef(0);
	const rekeyChainRef = useRef<Promise<void>>(Promise.resolve());
	const memberIdsRef = useRef(memberIds);
	useEffect(() => {
		memberIdsRef.current = memberIds;
	}, [memberIds]);

	// A failed join in one chat must not keep an error banner in the next one.
	// biome-ignore lint/correctness/useExhaustiveDependencies: chatId is the reset trigger, not a value read inside the effect
	useEffect(() => {
		setError(null);
	}, [chatId]);

	useEffect(() => {
		phaseRef.current = phase;
	}, [phase]);

	// The server tells whether the SFU is enabled. While the response is in
	// flight the banner stays hidden instead of flashing "unavailable".
	useEffect(() => {
		let cancelled = false;
		void fetchServerConfig().then((config) => {
			if (cancelled) return;
			setLivekitEnabled(config?.livekitEnabled === true);
			setConfigLoaded(true);
		});
		return () => {
			cancelled = true;
		};
	}, []);

	// The chat may already have an active group call (started before this
	// screen opened, or synced from SSE while the chat stays open).
	useEffect(() => {
		if (token === undefined || chatId === null) {
			setActiveCall(null);
			return;
		}
		let cancelled = false;
		void getChatGroupCall(token, chatId)
			.then((result) => {
				if (cancelled) return;
				setActiveCall(result.call?.status === "active" ? result.call : null);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [token, chatId]);

	const detachManager = useCallback(async () => {
		unsubscribeRef.current?.();
		unsubscribeRef.current = null;
		const manager = managerRef.current;
		managerRef.current = null;
		if (manager !== null) await manager.disconnect();
	}, []);

	const attachManager = useCallback(
		(manager: GroupCallManager) => {
			managerRef.current = manager;
			unsubscribeRef.current = manager.onChange(() => {
				setParticipants(manager.participants());
				setMicEnabled(manager.isMicrophoneEnabled());
				setCameraEnabled(manager.isCameraEnabled());
				setScreenShareEnabled(manager.isScreenShareEnabled());
				setEncrypted(manager.isE2EEEnabled());
				setAudioOnly(manager.isAudioOnly());
				setActiveSpeakerIds(manager.getActiveSpeakerIds());
				setVideoCap(manager.getVideoCap());
				setVideoParticipantIds(manager.getVideoParticipantIds());
				setCanSwitchCamera(manager.getCanSwitchCamera());
				setFacingMode(manager.getFacingMode());

				if (manager.getPhase() !== "disconnected") return;
				if (
					manager.getDisconnectReason() === DisconnectReason.DUPLICATE_IDENTITY
				) {
					callRef.current = null;
					pendingKeyRef.current = null;
					joiningCallIdRef.current = null;
					void detachManager();
					setParticipants([]);
					setPhase("moved");
					setCall(null);
					return;
				}
				callRef.current = null;
				pendingKeyRef.current = null;
				joiningCallIdRef.current = null;
				void detachManager();
				setParticipants([]);
				setCall(null);
				setPhase("ended");
			});
		},
		[detachManager],
	);

	useEffect(() => {
		return () => {
			joinGenerationRef.current += 1;
			void detachManager();
		};
	}, [detachManager]);

	// Switching the active account keeps the same chat mounted. The old room
	// must stop publishing the previous account's microphone and camera.
	// Token rotation is NOT an account switch: keying this effect by token tore
	// down the active call every time the session refreshed.
	const identityRef = useRef(userId ?? "");
	useEffect(() => {
		const identity = userId ?? "";
		if (identityRef.current === identity) return;
		identityRef.current = identity;
		joinGenerationRef.current += 1;
		joinInFlightRef.current = false;
		callRef.current = null;
		void detachManager();
		setParticipants([]);
		setCall(null);
		setPhase("idle");
	}, [userId, detachManager]);

	const join = useCallback(async () => {
		if (token === undefined || chatId === null || userId === undefined) return;
		if (joinInFlightRef.current || phaseRef.current === "joining") return;
		const currentCall = callRef.current;
		if (
			currentCall !== null &&
			currentCall.chatId !== chatId &&
			phaseRef.current === "active"
		) {
			setError("selfBusy");
			return;
		}
		if (supported === false || GroupCallManager.isSupported() === false) {
			setError("e2eeUnsupported");
			setPhase("error");
			return;
		}

		const generation = joinGenerationRef.current + 1;
		joinGenerationRef.current = generation;
		joinInFlightRef.current = true;
		setPhase("joining");
		setError(null);

		try {
			const joined = await joinGroupCall(token, chatId);
			if (generation !== joinGenerationRef.current) return;
			joiningCallIdRef.current = joined.call.id;
			const { key, version } = await ensureGroupCallKey({
				token,
				userId,
				callId: joined.call.id,
				chatId: joined.call.chatId,
				fallbackMemberIds: memberIdsRef.current,
			});
			if (generation !== joinGenerationRef.current) return;

			const openRoom = async (): Promise<{
				manager: GroupCallManager;
				media: GroupCallMediaState;
			}> => {
				await detachManager();
				const manager = managerFactory?.() ?? new GroupCallManager();
				attachManager(manager);
				try {
					const media = await manager.connect(
						joined.livekitUrl,
						joined.token,
						key,
						version,
					);
					return { manager, media };
				} catch (err) {
					await detachManager();
					throw err;
				}
			};

			let room: { manager: GroupCallManager; media: GroupCallMediaState };
			try {
				room = await openRoom();
			} catch (err) {
				if (generation !== joinGenerationRef.current) return;
				if (err instanceof Error && err.message === "e2eeUnsupported") {
					throw err;
				}
				room = await openRoom();
			}
			const { manager, media } = room;
			if (generation !== joinGenerationRef.current) {
				await detachManager();
				return;
			}
			keyVersionRef.current = version;

			const pending = pendingKeyRef.current;
			if (pending !== null && pending.callId === joined.call.id) {
				await manager.setKey(pending.version, pending.key);
				pendingKeyRef.current = null;
			}

			callRef.current = joined.call;
			joiningCallIdRef.current = null;
			setCall(joined.call);
			setActiveCall(joined.call);
			setPhase("active");
			setParticipants(manager.participants());
			setMicEnabled(media.micEnabled);
			setCameraEnabled(media.cameraEnabled);
			setScreenShareEnabled(manager.isScreenShareEnabled());
			setMediaWarning(media.warning);
			setEncrypted(manager.isE2EEEnabled());
			setAudioOnly(manager.isAudioOnly());
			setActiveSpeakerIds(manager.getActiveSpeakerIds());
			setVideoCap(manager.getVideoCap());
			setVideoParticipantIds(manager.getVideoParticipantIds());
			setCanSwitchCamera(manager.getCanSwitchCamera());
			setFacingMode(manager.getFacingMode());
		} catch (err) {
			if (generation !== joinGenerationRef.current) return;
			console.error("group call join failed", err);
			setError(errorCode(err));
			setPhase("error");
			await detachManager();
		} finally {
			if (generation === joinGenerationRef.current) {
				joinInFlightRef.current = false;
			}
		}
	}, [
		token,
		chatId,
		userId,
		supported,
		managerFactory,
		attachManager,
		detachManager,
	]);

	const leave = useCallback(async () => {
		joinGenerationRef.current += 1;
		joinInFlightRef.current = false;
		joiningCallIdRef.current = null;
		callRef.current = null;
		pendingKeyRef.current = null;
		await detachManager();
		setParticipants([]);
		setCall(null);
		setPhase("ended");
	}, [detachManager]);

	const publishNextKey = useCallback(
		(activeCall: GroupCall): Promise<void> => {
			const run = rekeyChainRef.current.then(async () => {
				try {
					const version = await publishNextGroupCallKey({
						token,
						userId,
						callId: activeCall.id,
						chatId: activeCall.chatId,
						fallbackMemberIds: memberIdsRef.current,
						getTarget: () => managerRef.current,
					});
					if (version !== null) keyVersionRef.current = version;
				} catch (err) {
					console.error("group call rekey failed", err);
					setError("keyUnavailable");
					await leave();
				}
			});
			rekeyChainRef.current = run.catch(() => undefined);
			return run;
		},
		[token, userId, leave],
	);

	const handleCallUpdate = useCallback(
		async (updated: GroupCall, event: string) => {
			if (updated.chatId === chatId) {
				setActiveCall(updated.status === "active" ? updated : null);
			}
			if (callRef.current === null || updated.id !== callRef.current.id) {
				return;
			}
			setCall(updated);
			if (updated.status === "ended") {
				await leave();
				return;
			}
			if (
				event === "group_call_updated" &&
				phaseRef.current === "active" &&
				updated.rekeyBy === userId
			) {
				await publishNextKey(updated);
			}
		},
		[chatId, userId, leave, publishNextKey],
	);

	const handleKeyEvent = useCallback(
		async (payload: GroupCallKeyEvent) => {
			const currentId = callRef.current?.id ?? joiningCallIdRef.current;
			if (currentId === null || payload.callId !== currentId) return;
			if (token === undefined || userId === undefined) return;
			const owner = await accountOwner(userId);
			if (owner === null) return;

			const key = await openGroupCallKey(
				payload.envelopes as GroupCallEnvelope[],
				owner,
				keyBinding(payload.callId, payload.version),
				memberIdsRef.current,
			);
			if (key === null) {
				setError("keyUnavailable");
				await leave();
				return;
			}

			const manager = managerRef.current;
			if (manager === null) {
				pendingKeyRef.current = {
					callId: payload.callId,
					version: payload.version,
					key,
				};
				return;
			}
			await manager.setKey(payload.version, key);
			keyVersionRef.current = payload.version;
		},
		[token, userId, leave],
	);

	useEffect(() => {
		return bus.subscribe({
			onKey: (payload) => handleKeyEvent(payload),
			onUpdated: (updated, event) => handleCallUpdate(updated, event),
		});
	}, [bus, handleKeyEvent, handleCallUpdate]);

	const switchCamera = useCallback(async () => {
		await managerRef.current?.switchCamera().catch(() => undefined);
	}, []);

	const setMic = useCallback(async (enabled: boolean) => {
		await managerRef.current?.setMicrophoneEnabled(enabled);
	}, []);
	const setCamera = useCallback(async (enabled: boolean) => {
		await managerRef.current?.setCameraEnabled(enabled);
	}, []);

	const setScreenShare = useCallback(async (enabled: boolean) => {
		try {
			await managerRef.current?.setScreenShareEnabled(enabled);
		} catch (err) {
			// A denied MediaProjection/ReplayKit picker is a normal user choice:
			// keep the call alive and leave the button in its off state.
			console.warn("screen share failed", err);
		}
	}, []);

	const toggleAudioOnly = useCallback(async () => {
		const manager = managerRef.current;
		if (manager === null) return;
		await manager.setAudioOnly(!manager.isAudioOnly());
	}, []);

	return {
		phase,
		call,
		activeCall,
		error,
		participants,
		micEnabled,
		cameraEnabled,
		screenShareEnabled,
		encrypted,
		mediaWarning,
		audioOnly,
		activeSpeakerIds,
		videoCap,
		videoParticipantIds,
		canSwitchCamera,
		facingMode,
		livekitEnabled,
		configLoaded,
		toggleAudioOnly,
		join,
		leave,
		setMicEnabled: setMic,
		setCameraEnabled: setCamera,
		setScreenShareEnabled: setScreenShare,
		switchCamera,
	};
}
