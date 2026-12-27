import {
	acceptCall,
	getCurrentCall,
	getIceServers,
	hangupCall,
	hangupCallOnLeave,
	rejectCall,
	sendCallIce,
	startCall,
} from "@fastchat/shared/api";
import { createCallIdentitySigner } from "@fastchat/shared/calls/callIdentity";
import { createCallStore } from "@fastchat/shared/calls/callStore";
import { callErrorKey } from "@fastchat/shared/calls/callUi";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useSyncExternalStore,
} from "react";
import { Alert, AppState, Vibration } from "react-native";
import {
	type CallManager,
	createCallManager,
} from "../../../calls/callManager.ts";
import type { CallApi, CallView } from "../../../calls/callTypes.ts";
import { translate } from "../../../i18n/store.ts";

const IDLE_STATE: CallView = { phase: "idle", muted: false, cameraOn: true };
const RING_TIMEOUT_MS = 60_000;
const RING_RECONCILE_MS = 5_000;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;

function isCallGone(error: unknown): boolean {
	const status = (error as { status?: unknown } | null)?.status;
	return status === HTTP_NOT_FOUND || status === HTTP_CONFLICT;
}

function nickOf(peer: string): string {
	return peer.split(":")[0] ?? "";
}

function endLocalRinging(manager: CallManager, local: CallView): void {
	manager.handleEnded({
		callId: local.callId,
		chatId: local.chatId,
		reason: local.phase === "incoming" ? "taken-elsewhere" : "hangup",
		peerId: local.peerId,
		peerNick: local.peerNick,
		role: local.role,
	});
}

// reconcile re-reads the call the server holds: events may have been lost
// while the app was in the background or offline.
async function reconcile(
	manager: CallManager,
	token: string,
	isCancelled: () => boolean,
	reportedEnd: { current: string | null },
): Promise<void> {
	const current = await getCurrentCall(token).catch(() => null);
	if (isCancelled()) return;

	const local = manager.state();
	if (local.phase !== "idle" && local.phase !== "ended") {
		if (
			(local.phase === "outgoing" || local.phase === "incoming") &&
			local.callId !== undefined &&
			(current === null ||
				current.callId !== local.callId ||
				current.state === "ended")
		) {
			endLocalRinging(manager, local);
		}
		return;
	}

	if (current === null) return;

	// A call that waits for an answer and the user was away: it can be
	// taken again.
	if (
		current.state === "ringing" &&
		current.offer !== undefined &&
		current.offer !== "" &&
		current.role === "callee"
	) {
		manager.handleIncoming({
			callId: current.callId,
			chatId: current.chatId ?? "",
			offer: current.offer,
			from: { id: current.peer, nick: nickOf(current.peer) },
			fromIdentityKey: current.fromIdentityKey,
			offerSignature: current.offerSignature,
		});
		return;
	}

	// An outgoing call left over from a previous process would ring for the
	// peer until its timeout: end it.
	if (current.state === "ringing" && current.role === "caller") {
		void hangupCall(token, current.callId, "hangup").catch(() => undefined);
		return;
	}

	// A missed call is reported once: the server keeps an ended call for a
	// short while, so the same ending must not pop up again after dismiss.
	if (
		current.state === "ended" &&
		current.reason === "timeout" &&
		reportedEnd.current !== current.callId
	) {
		reportedEnd.current = current.callId;
		manager.handleEnded({
			callId: current.callId,
			chatId: current.chatId,
			reason: current.reason,
			peerId: current.peer,
			peerNick: nickOf(current.peer),
			role: current.role,
		});
	}
}

export interface MobileCall {
	manager: CallManager | null;
	state: CallView;
	start: (chatId: string) => Promise<void>;
	accept: () => Promise<void>;
	reject: () => Promise<void>;
	hangup: () => Promise<void>;
	toggleMute: () => void;
	toggleCamera: () => void;
	switchCamera: () => void;
	dismiss: () => void;
	handleAction: (action: "accept" | "decline", callId: string) => Promise<void>;
}

export function useMobileCall(
	token: string | undefined,
	userId: string | undefined,
): MobileCall {
	const tokenRef = useRef(token);
	useEffect(() => {
		tokenRef.current = token;
	}, [token]);

	const manager = useMemo(() => {
		if (userId === undefined) return null;

		const api: CallApi = {
			get token() {
				return tokenRef.current ?? "";
			},
			getIceServers,
			startCall,
			acceptCall,
			rejectCall,
			hangupCall,
			sendCallIce,
		};

		return createCallManager(api, [], createCallIdentitySigner());
	}, [userId]);

	const store = useMemo(
		() => (manager === null ? null : createCallStore(manager)),
		[manager],
	);

	const subscribe = useCallback(
		(listener: () => void) => store?.subscribe(listener) ?? (() => undefined),
		[store],
	);
	const getSnapshot = useCallback(
		() => store?.getSnapshot() ?? IDLE_STATE,
		[store],
	);
	const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

	const reportedEndRef = useRef<string | null>(null);

	useEffect(() => {
		if (manager === null || token === undefined) return;
		let cancelled = false;
		const run = () => {
			void reconcile(
				manager,
				tokenRef.current ?? token,
				() => cancelled,
				reportedEndRef,
			);
		};
		run();
		const sub = AppState.addEventListener("change", (next) => {
			if (next === "active") run();
		});
		return () => {
			cancelled = true;
			sub.remove();
		};
	}, [manager, token]);

	// Release the media and tell the server when the account changes or the
	// component goes away.
	useEffect(() => {
		if (manager === null) return;
		return () => {
			const current = manager.state();
			if (current.callId !== undefined && current.phase !== "ended") {
				void hangupCallOnLeave(tokenRef.current ?? "", current.callId);
			}
			manager.end();
		};
	}, [manager]);

	const ringing = state.phase === "outgoing" || state.phase === "incoming";

	useEffect(() => {
		if (manager === null || token === undefined || !ringing) return;
		let cancelled = false;
		const interval = setInterval(() => {
			void reconcile(
				manager,
				tokenRef.current ?? token,
				() => cancelled,
				reportedEndRef,
			);
		}, RING_RECONCILE_MS);
		const timer = setTimeout(() => manager.timeout(), RING_TIMEOUT_MS);
		return () => {
			cancelled = true;
			clearInterval(interval);
			clearTimeout(timer);
		};
	}, [manager, token, ringing]);

	// Vibration stands in for the web ringtone while an incoming call rings.
	useEffect(() => {
		if (state.phase !== "incoming") return;
		Vibration.vibrate([0, 800, 800], true);
		return () => Vibration.cancel();
	}, [state.phase]);

	const reportError = useCallback((error: unknown) => {
		if (isCallGone(error)) return;
		Alert.alert(translate(callErrorKey(error)));
	}, []);

	const start = useCallback(
		async (chatId: string) => {
			if (manager === null) return;
			try {
				await manager.start(chatId);
			} catch (error) {
				reportError(error);
			}
		},
		[manager, reportError],
	);

	const accept = useCallback(async () => {
		if (manager === null) return;
		try {
			await manager.accept();
		} catch (error) {
			reportError(error);
		}
	}, [manager, reportError]);

	const reject = useCallback(async () => {
		if (manager === null) return;
		try {
			await manager.reject();
		} catch (error) {
			reportError(error);
		}
	}, [manager, reportError]);

	const hangup = useCallback(async () => {
		if (manager === null) return;
		try {
			await manager.hangup();
		} catch (error) {
			reportError(error);
		}
	}, [manager, reportError]);

	const toggleMute = useCallback(() => manager?.toggleMute(), [manager]);
	const toggleCamera = useCallback(() => manager?.toggleCamera(), [manager]);
	const switchCamera = useCallback(() => {
		void manager?.switchCamera().catch(() => undefined);
	}, [manager]);
	const dismiss = useCallback(() => manager?.dismiss(), [manager]);

	// A notification action may arrive while the app was in the background:
	// reconcile first so the server's ringing call is loaded into the manager
	// before accept/reject runs. Accepting never starts media without an
	// explicit in-app confirmation, even for a validated notification action.
	const handleAction = useCallback(
		async (action: "accept" | "decline", callId: string) => {
			if (manager === null) return;
			await reconcile(
				manager,
				tokenRef.current ?? "",
				() => false,
				reportedEndRef,
			);
			const current = manager.state();
			if (current.phase !== "incoming" || current.callId !== callId) return;
			if (action === "decline") {
				try {
					await manager.reject();
				} catch (error) {
					reportError(error);
				}
				return;
			}
			Alert.alert(
				translate("Accept call?"),
				translate("Accepting the call turns on your microphone and camera."),
				[
					{ text: translate("call.cancel"), style: "cancel" },
					{
						text: translate("call.accept"),
						onPress: () => {
							void manager.accept().catch(reportError);
						},
					},
				],
			);
		},
		[manager, reportError],
	);

	return {
		manager,
		state,
		start,
		accept,
		reject,
		hangup,
		toggleMute,
		toggleCamera,
		switchCamera,
		dismiss,
		handleAction,
	};
}
