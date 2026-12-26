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
import { DisconnectReason, type Participant } from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { joinGroupCall } from "../api.ts";
import {
	GroupCallManager,
	type GroupCallMediaState,
} from "../calls/groupCallManager.ts";
import type { GroupCall, GroupCallKeyEvent } from "../types/api.ts";
import type {
	GroupCallPhaseState,
	MediaWarning,
	UseGroupCallResult,
} from "../types/groupCall.ts";

export interface UseGroupCallOptions {
	token: string | undefined;
	chatId: string | null;
	userId: string | undefined;
	// memberIds is the current membership of the chat; a rekey seals only to
	// these accounts, so a removed member stops receiving envelopes.
	memberIds: string[];
	// managerFactory lets a test replace the LiveKit room. Production uses the
	// real manager.
	managerFactory?: () => GroupCallManager;
	// supported overrides the browser capability probe in tests.
	supported?: boolean;
}

// useGroupCall drives one group-call session: it joins through the backend,
// publishes or opens the E2EE key, and owns the LiveKit room.
// eslint-disable-next-line max-lines-per-function -- one hook owns joining, key distribution, rekey and room lifecycle; splitting it would leak the state.
export function useGroupCall({
	token,
	chatId,
	userId,
	memberIds,
	managerFactory,
	supported,
}: UseGroupCallOptions): UseGroupCallResult {
	const [phase, setPhase] = useState<GroupCallPhaseState>("idle");
	const [call, setCall] = useState<GroupCall | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [participants, setParticipants] = useState<Participant[]>([]);
	const [micEnabled, setMicEnabled] = useState(true);
	const [cameraEnabled, setCameraEnabled] = useState(true);
	const [screenShareEnabled, setScreenShareEnabled] = useState(false);
	const [encrypted, setEncrypted] = useState(false);
	const [mediaWarning, setMediaWarning] = useState<MediaWarning>(null);
	const [audioOnly, setAudioOnly] = useState(false);
	const [activeSpeakerIds, setActiveSpeakerIds] = useState<string[]>([]);
	const [videoCap, setVideoCap] = useState(9);
	const [videoParticipantIds, setVideoParticipantIds] = useState<string[]>([]);
	const [canSwitchCamera, setCanSwitchCamera] = useState(false);
	const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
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
	// Rekeys are serialized: the started SSE event and the participant_joined
	// webhook can arrive together, and two parallel publications race for the
	// same next version (409).
	const rekeyChainRef = useRef<Promise<void>>(Promise.resolve());
	const joinRef = useRef<() => Promise<void>>(async () => {});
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

	// Switching the active account keeps the same ChatPage mounted. The old
	// room must stop publishing the previous account's microphone and camera.
	const identityRef = useRef(`${token ?? ""}|${userId ?? ""}`);
	useEffect(() => {
		const identity = `${token ?? ""}|${userId ?? ""}`;
		if (identityRef.current === identity) return;
		identityRef.current = identity;
		joinGenerationRef.current += 1;
		joinInFlightRef.current = false;
		callRef.current = null;
		void detachManager();
		setParticipants([]);
		setCall(null);
		setPhase("idle");
	}, [token, userId, detachManager]);

	const join = useCallback(async () => {
		if (token === undefined || chatId === null || userId === undefined) return;
		if (joinInFlightRef.current || phaseRef.current === "joining") return;
		// A device is in one call at a time. Switching chats used to detach
		// the previous room silently; the header disables this button while
		// another call is live, and this guard keeps the programmatic path
		// honest.
		const currentCall = callRef.current;
		if (
			currentCall !== null &&
			currentCall.chatId !== chatId &&
			phaseRef.current === "active"
		) {
			// The page asks for confirmation before calling join; this is the
			// defensive path for any other caller. Never detach the running
			// room silently: keep it and report why the new join was refused.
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

			// A single-node SFU can briefly answer "no available nodes" while
			// it retires the previous room. One fresh attempt with the same
			// still-valid token recovers without involving the user; the key
			// and the created call are unchanged.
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

	useEffect(() => {
		joinRef.current = join;
	}, [join]);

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
			// SSE is account-wide; only the call this device is in may change
			// its state or trigger a leave.
			if (callRef.current === null || updated.id !== callRef.current.id) {
				return;
			}
			setCall(updated);
			if (updated.status === "ended") {
				await leave();
				return;
			}
			// Rekey on a real participant/membership update, not on the
			// started event that races the join's initial key publication.
			if (
				event === "group_call_updated" &&
				phaseRef.current === "active" &&
				updated.rekeyBy === userId
			) {
				await publishNextKey(updated);
			}
		},
		[userId, leave, publishNextKey],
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
				// The key won the race with connect(): apply it once the room
				// exists instead of dropping it.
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
			// A denied screen-capture picker is a normal user choice: keep the
			// call alive and leave the button in its off state.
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
		toggleAudioOnly,
		join,
		leave,
		setMicEnabled: setMic,
		setCameraEnabled: setCamera,
		setScreenShareEnabled: setScreenShare,
		switchCamera,
		handleCallUpdate,
		handleKeyEvent,
	};
}
