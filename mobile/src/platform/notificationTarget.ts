export type NotificationTapTarget =
	| { kind: "chat"; chatId: string; threadId?: string }
	| { kind: "invite"; token: string }
	| { kind: "none" };

const SAFE_NOTIFICATION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function notificationTapTarget(
	data: Record<string, unknown> | undefined,
): NotificationTapTarget {
	if (data === undefined) return { kind: "none" };
	const rawChatId = typeof data.chatId === "string" ? data.chatId.trim() : "";
	const chatId = SAFE_NOTIFICATION_ID.test(rawChatId) ? rawChatId : "";
	if (chatId !== "") {
		const rawThreadId =
			typeof data.threadId === "string" ? data.threadId.trim() : "";
		const threadId = SAFE_NOTIFICATION_ID.test(rawThreadId) ? rawThreadId : "";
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
