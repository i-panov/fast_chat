import { getNetwork, getNotifications } from "../runtime.ts";

export const OFFLINE_CALL_MESSAGE_KEY = "call.offlineUnavailable";

export type CallSwitchTarget =
	| { kind: "group"; chatId: string | null }
	| { kind: "direct"; chatId: string };

function blockedOffline(): boolean {
	if (getNetwork().isOnline()) return false;
	getNotifications().notify(OFFLINE_CALL_MESSAGE_KEY);
	return true;
}

export function requestGroupCallAction(params: {
	otherCall: "none" | "direct" | "group";
	activeChatId: string | null;
	setSwitchTarget: (target: CallSwitchTarget) => void;
	joinGroupCall: (() => Promise<void> | void) | undefined;
}): void {
	if (blockedOffline()) return;
	if (params.otherCall !== "none") {
		params.setSwitchTarget({ kind: "group", chatId: params.activeChatId });
		return;
	}
	void params.joinGroupCall?.();
}

export function requestDirectCallAction(params: {
	chatId: string;
	otherCall: "none" | "direct" | "group";
	setSwitchTarget: (target: CallSwitchTarget) => void;
	startCall: (chatId: string) => Promise<void> | void;
}): void {
	if (blockedOffline()) return;
	if (params.otherCall !== "none") {
		params.setSwitchTarget({ kind: "direct", chatId: params.chatId });
		return;
	}
	void params.startCall(params.chatId);
}

export async function confirmCallSwitchAction(params: {
	target: CallSwitchTarget | null;
	otherCall: "none" | "direct" | "group";
	setSwitchTarget: (target: CallSwitchTarget | null) => void;
	hangupCall: () => Promise<void>;
	leaveGroupCall: (() => Promise<void> | void) | undefined;
	joinGroupCall: (() => Promise<void> | void) | undefined;
	startCall: (chatId: string) => Promise<void>;
}): Promise<void> {
	const {
		target,
		otherCall,
		setSwitchTarget,
		hangupCall,
		leaveGroupCall,
		joinGroupCall,
		startCall,
	} = params;
	if (!getNetwork().isOnline()) {
		setSwitchTarget(null);
		getNotifications().notify(OFFLINE_CALL_MESSAGE_KEY);
		return;
	}
	setSwitchTarget(null);
	if (target === null) return;

	if (otherCall === "direct") {
		await hangupCall();
	} else if (otherCall === "group") {
		await leaveGroupCall?.();
	}

	if (target.kind === "group") {
		await joinGroupCall?.();
		return;
	}
	await startCall(target.chatId);
}
