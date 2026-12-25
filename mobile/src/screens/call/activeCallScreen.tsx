import type { Chat } from "@fastchat/shared/types/api";
import { chatTitle } from "@fastchat/shared/utils/chat";
import type { useMobileClient } from "../../app/useMobileClient.ts";
import { translate } from "../../i18n/store.ts";
import { CallScreen } from "./CallScreen.tsx";

function callPeerName(
	call: ReturnType<typeof useMobileClient>["call"],
	chat: Chat | null,
	userId: string,
	fallback: string,
): string {
	if (call.state.peerNick !== undefined && call.state.peerNick !== "") {
		return call.state.peerNick;
	}
	if (
		chat !== null &&
		(chat.id === call.state.chatId ||
			chat.members.some((member) => member.id === call.state.peerId))
	) {
		const peer =
			chat.members.find((member) => member.id === call.state.peerId) ??
			chat.members.find((member) => member.id !== userId);
		if (peer !== undefined) return peer.nick;
		return chatTitle(chat, userId);
	}
	return fallback;
}

export function activeCallScreen(
	call: ReturnType<typeof useMobileClient>["call"],
	activeChat: Chat | null,
	userId: string,
	callMinimized: boolean,
	snoozedCallId: string | null,
	onMinimize: () => void,
	onSnoozeIncoming: () => void,
) {
	const phase = call.state.phase;
	if (phase === "incoming" && snoozedCallId === call.state.callId) return null;
	if (
		!callMinimized &&
		(phase === "active" || phase === "outgoing" || phase === "incoming")
	) {
		const peerName = callPeerName(
			call,
			activeChat,
			userId,
			translate("call.unknownPeer"),
		);
		return (
			<CallScreen
				call={call}
				peerName={peerName}
				onMinimize={onMinimize}
				onSnoozeIncoming={onSnoozeIncoming}
			/>
		);
	}
	return null;
}
