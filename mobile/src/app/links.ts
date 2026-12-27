const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function inviteTokenFromUrl(url: string): string | null {
	const match = /(?:^|\/)join\/([A-Za-z0-9_-]+)/.exec(url);
	return match === null ? null : match[1];
}

export function chatIdFromUrl(url: string): string | null {
	const match = /(?:^|\/)chat\/([A-Za-z0-9_-]+)/.exec(url);
	return match === null ? null : match[1];
}

export interface CallNotificationAction {
	callId: string;
	action: "accept" | "decline" | "join" | "open";
	chatId: string | null;
	nonce: string | null;
}

export function callActionFromUrl(url: string): CallNotificationAction | null {
	const match = /(?:^|\/)call\/([A-Za-z0-9_-]+)(?:\?([^#]*))?/.exec(url);
	if (match === null) return null;
	const callId = match[1];
	if (callId === undefined) return null;
	const params = new URLSearchParams(match[2] ?? "");
	const raw = params.get("action");
	const action =
		raw === "accept" || raw === "decline" || raw === "join" ? raw : "open";
	const rawChatId = params.get("chatId");
	const chatId =
		rawChatId !== null && SAFE_ID.test(rawChatId) ? rawChatId : null;
	const rawNonce = params.get("nonce");
	const nonce = rawNonce !== null && SAFE_ID.test(rawNonce) ? rawNonce : null;
	return { callId, action, chatId, nonce };
}
