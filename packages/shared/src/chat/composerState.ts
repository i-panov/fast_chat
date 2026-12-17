import type { EditingMessage, ReplyTarget } from "../types/chat.ts";

export const MAX_COMPOSER_DRAFTS = 50;

export function buildDraftKey(
	userId: string | undefined,
	chatId: string | null,
	activeThreadId: string | null,
	pendingChatWith: string | null,
): string {
	return `${userId ?? "anon"}::${chatId ?? "none"}::${activeThreadId ?? "main"}::${pendingChatWith ?? ""}`;
}

export function updateDraftMap(
	prev: Record<string, string>,
	key: string,
	value: string,
	maxDrafts: number = MAX_COMPOSER_DRAFTS,
): Record<string, string> {
	if (prev[key] === value) return prev;
	const next = { ...prev, [key]: value };
	const keys = Object.keys(next);
	if (keys.length > maxDrafts) {
		for (const k of keys.slice(0, keys.length - maxDrafts)) {
			delete next[k];
		}
	}
	return next;
}

export interface EditDraftSnapshot {
	text: string;
	reply: ReplyTarget | null;
}

export function captureEditDraft(params: {
	editingMessage: EditingMessage | null;
	inputText: string;
	replyToMessage: ReplyTarget | null;
}): EditDraftSnapshot | null {
	if (params.editingMessage !== null) return null;
	return { text: params.inputText, reply: params.replyToMessage };
}

export function restoreEditDraftValue(draft: EditDraftSnapshot | null): {
	text: string;
	reply: ReplyTarget | null;
} {
	return { text: draft?.text ?? "", reply: draft?.reply ?? null };
}
