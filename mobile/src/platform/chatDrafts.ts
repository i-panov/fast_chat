// In-memory per-account/per-conversation composer drafts. Switching chats or
// opening a thread must not silently discard text the user has typed. The
// store lives for the app session, matching the web ChatPage draft map.
const drafts = new Map<string, string>();

export function conversationDraftKey(
	accountId: string,
	chatId: string,
	threadId?: string,
): string {
	return threadId === undefined
		? `${accountId}:${chatId}`
		: `${accountId}:${chatId}:thread:${threadId}`;
}

export function readChatDraft(key: string | undefined): string {
	return key === undefined ? "" : (drafts.get(key) ?? "");
}

export function writeChatDraft(key: string | undefined, text: string): void {
	if (key === undefined) return;
	if (text === "") {
		drafts.delete(key);
		return;
	}
	drafts.set(key, text);
}

export function clearChatDraft(key: string | undefined): void {
	if (key !== undefined) drafts.delete(key);
}
