import type { Chat } from "../types/api.ts";

// Shared chat-level permission rules used by both clients. The backend remains
// authoritative; these helpers keep action visibility consistent between web
// and mobile so users are not offered actions the server will reject.

export function canPinChat(
	chat: Pick<Chat, "type" | "ownerId" | "myRole">,
	userId: string,
): boolean {
	if (chat.type === "group") return chat.ownerId === userId;
	if (chat.type === "channel") {
		return chat.myRole === "owner" || chat.myRole === "admin";
	}
	return true;
}

export function canDeleteChat(
	chat: Pick<Chat, "type" | "ownerId">,
	userId: string,
): boolean {
	if (chat.type === "self") return false;
	if (chat.type === "group" || chat.type === "channel") {
		return chat.ownerId === userId;
	}
	return true;
}
