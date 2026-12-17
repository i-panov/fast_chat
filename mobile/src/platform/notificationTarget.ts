export type NotificationTapTarget =
	| { kind: "chat"; chatId: string; threadId?: string }
	| { kind: "invite"; token: string }
	| { kind: "none" };

export function notificationTapTarget(
	data: Record<string, unknown> | undefined,
): NotificationTapTarget {
	if (data === undefined) return { kind: "none" };
	const chatId = typeof data.chatId === "string" ? data.chatId.trim() : "";
	if (chatId !== "") {
		const threadId =
			typeof data.threadId === "string" ? data.threadId.trim() : "";
		return threadId !== ""
			? { kind: "chat", chatId, threadId }
			: { kind: "chat", chatId };
	}
	const url = typeof data.url === "string" ? data.url : "";
	const chatMatch = /(?:^|\/)chat\/([A-Za-z0-9_-]+)/.exec(url);
	if (chatMatch !== null) return { kind: "chat", chatId: chatMatch[1] };
	const match = /(?:^|\/)join\/([A-Za-z0-9_-]+)/.exec(url);
	if (match !== null) return { kind: "invite", token: match[1] };
	return { kind: "none" };
}
