import type { Participant } from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getGroupCallKey, joinGroupCall, putGroupCallKey } from "../api.ts";
import {
	type GroupCallEnvelope,
	type GroupCallKeyOwner,
	generateGroupCallKey,
	nextGroupCallKeyVersion,
	openGroupCallKey,
	sealGroupCallKey,
} from "../calls/groupCallKeys.ts";
import { GroupCallManager } from "../calls/groupCallManager.ts";
import { getMyKeyPair, getRecipientDeviceKeys } from "../e2ee/keys.ts";
import type {
	GroupCall,
	GroupCallEnvelopes,
	GroupCallKeyEvent,
} from "../types/api.ts";

export type GroupCallPhaseState =
	| "idle"
	| "joining"
	| "active"
	| "ended"
	| "error";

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

export interface UseGroupCallResult {
	phase: GroupCallPhaseState;
	call: GroupCall | null;
	error: string | null;
	participants: Participant[];
	micEnabled: boolean;
	cameraEnabled: boolean;
	join: () => Promise<void>;
	leave: () => Promise<void>;
	setMicEnabled: (enabled: boolean) => Promise<void>;
	setCameraEnabled: (enabled: boolean) => Promise<void>;
	handleCallUpdate: (call: GroupCall) => Promise<void>;
	handleKeyEvent: (payload: GroupCallKeyEvent) => Promise<void>;
}

function errorCode(error: unknown): string {
	if (typeof error === "object" && error !== null && "code" in error) {
		const code = (error as { code?: unknown }).code;
		if (typeof code === "string") {
			if (code === "group-call-full") return "full";
			if (code === "group-call-not-local") return "notLocal";
			if (code === "group-call-unavailable") return "livekitDown";
		}
	}
	if (error instanceof Error) {
		if (error.message === "e2eeUnsupported") return "e2eeUnsupported";
		if (error.message === "noKeys") return "noKeys";
	}

	return "failed";
}

async function accountOwner(userId: string): Promise<GroupCallKeyOwner | null> {
	const keys = await getMyKeyPair();
	if (keys === null) return null;

	return { ...keys, keyId: userId };
}

async function sealForMembers(
	token: string,
	key: Uint8Array,
	memberIds: string[],
	owner: GroupCallKeyOwner,
): Promise<GroupCallEnvelopes> {
	const deviceKeys = await getRecipientDeviceKeys(token, memberIds);
	const recipients = [...deviceKeys.values()].flat();

	return sealGroupCallKey(key, recipients, owner);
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
	const managerRef = useRef<GroupCallManager | null>(null);
	const unsubscribeRef = useRef<(() => void) | null>(null);
	const memberIdsRef = useRef(memberIds);
	useEffect(() => {
		memberIdsRef.current = memberIds;
	}, [memberIds]);

	const attachManager = useCallback(
		(manager: GroupCallManager) => {
			managerRef.current = manager;
			unsubscribeRef.current = manager.onChange(() => {
				setParticipants(manager.participants());
				setMicEnabled(manager.isMicrophoneEnabled());
				setCameraEnabled(manager.isCameraEnabled());
				if (manager.getPhase() === "disconnected" && call !== null) {
					setPhase("ended");
				}
			});
		},
		[call],
	);

	const detachManager = useCallback(async () => {
		unsubscribeRef.current?.();
		unsubscribeRef.current = null;
		const manager = managerRef.current;
		managerRef.current = null;
		if (manager !== null) await manager.disconnect();
	}, []);

	useEffect(() => {
		return () => {
			void detachManager();
		};
	}, [detachManager]);

	const ensureKey = useCallback(
		async (
			activeCall: GroupCall,
		): Promise<{ key: Uint8Array; version: number }> => {
			if (token === undefined || userId === undefined) {
				throw new Error("noKeys");
			}
			const owner = await accountOwner(userId);
			if (owner === null) throw new Error("noKeys");

			let latestVersion: number | undefined;
			try {
				const latest = await getGroupCallKey(token, activeCall.id);
				latestVersion = latest.version;
				const opened = await openGroupCallKey(
					latest.envelopes as GroupCallEnvelope[],
					owner,
				);
				if (opened !== null) return { key: opened, version: latest.version };
			} catch {
				// No key yet: publish version 1 below.
			}

			const version = nextGroupCallKeyVersion(latestVersion);
			const key = await generateGroupCallKey();
			const envelopes = await sealForMembers(
				token,
				key,
				memberIdsRef.current,
				owner,
			);
			await putGroupCallKey(token, activeCall.id, version, envelopes);

			return { key, version };
		},
		[token, userId],
	);

	const join = useCallback(async () => {
		if (token === undefined || chatId === null || userId === undefined) return;
		if (supported === false || GroupCallManager.isSupported() === false) {
			setError("e2eeUnsupported");
			setPhase("error");
			return;
		}

		setPhase("joining");
		setError(null);

		try {
			const joined = await joinGroupCall(token, chatId);
			const { key, version } = await ensureKey(joined.call);

			await detachManager();
			const manager = managerFactory?.() ?? new GroupCallManager();
			attachManager(manager);
			await manager.connect(joined.livekitUrl, joined.token, key, version);

			setCall(joined.call);
			setPhase("active");
			setParticipants(manager.participants());
			setMicEnabled(manager.isMicrophoneEnabled());
			setCameraEnabled(manager.isCameraEnabled());
		} catch (err) {
			setError(errorCode(err));
			setPhase("error");
			await detachManager();
		}
	}, [
		token,
		chatId,
		userId,
		supported,
		ensureKey,
		managerFactory,
		attachManager,
		detachManager,
	]);

	const leave = useCallback(async () => {
		await detachManager();
		setParticipants([]);
		setPhase("ended");
	}, [detachManager]);

	const publishNextKey = useCallback(
		async (activeCall: GroupCall) => {
			if (token === undefined || userId === undefined) return;
			const owner = await accountOwner(userId);
			if (owner === null) return;

			let latestVersion: number | undefined;
			try {
				const latest = await getGroupCallKey(token, activeCall.id);
				latestVersion = latest.version;
			} catch {
				// No previous version.
			}

			const version = nextGroupCallKeyVersion(latestVersion);
			const key = await generateGroupCallKey();
			const envelopes = await sealForMembers(
				token,
				key,
				memberIdsRef.current,
				owner,
			);

			try {
				await putGroupCallKey(token, activeCall.id, version, envelopes);
				await managerRef.current?.setKey(version, key);
			} catch (err) {
				// Losing the rekey is security-critical: leave instead of
				// continuing with a key the removed member still holds.
				console.error("group call rekey failed", err);
				setError("keyUnavailable");
				await leave();
			}
		},
		[token, userId, leave],
	);

	const handleCallUpdate = useCallback(
		async (updated: GroupCall) => {
			setCall(updated);
			if (updated.status === "ended") {
				await leave();
				return;
			}
			if (updated.rekeyBy === userId) {
				await publishNextKey(updated);
			}
		},
		[userId, leave, publishNextKey],
	);

	const handleKeyEvent = useCallback(
		async (payload: GroupCallKeyEvent) => {
			if (token === undefined || userId === undefined) return;
			const owner = await accountOwner(userId);
			if (owner === null) return;

			const key = await openGroupCallKey(
				payload.envelopes as GroupCallEnvelope[],
				owner,
			);
			if (key === null) {
				setError("keyUnavailable");
				await leave();
				return;
			}
			await managerRef.current?.setKey(payload.version, key);
		},
		[token, userId, leave],
	);

	const setMic = useCallback(async (enabled: boolean) => {
		await managerRef.current?.setMicrophoneEnabled(enabled);
	}, []);
	const setCamera = useCallback(async (enabled: boolean) => {
		await managerRef.current?.setCameraEnabled(enabled);
	}, []);

	return {
		phase,
		call,
		error,
		participants,
		micEnabled,
		cameraEnabled,
		join,
		leave,
		setMicEnabled: setMic,
		setCameraEnabled: setCamera,
		handleCallUpdate,
		handleKeyEvent,
	};
}
