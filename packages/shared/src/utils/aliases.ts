import type { Chat } from "../types/api.ts";
import { chatTitle } from "./chat.ts";

export type ContactAliasMap = Record<string, string>;

// chatTitleWithAliases applies a private peer alias to a 1-1 chat title.
// Group and channel names are shared, so aliases never rename them.
export function chatTitleWithAliases(
	chat: Chat,
	myId: string,
	aliases: ContactAliasMap,
): string {
	if (chat.type === "private" && chat.isBotChat !== true) {
		const peer = chat.members.find((member) => member.id !== myId);
		const alias = peer === undefined ? undefined : aliases[peer.id];
		if (alias !== undefined && alias !== "") return alias;
	}
	return chatTitle(chat, myId);
}

export function memberDisplayName(
	memberId: string,
	fallback: string,
	aliases: ContactAliasMap,
): string {
	const alias = aliases[memberId];
	return alias !== undefined && alias !== "" ? alias : fallback;
}
