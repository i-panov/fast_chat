import { useEffect } from "react";

interface ReadableMessage {
	id: string;
	fromId: string;
	deliveryStatus?: string;
}

// Virtuoso can emit its first range before the history arrives and never
// repeat it, which left an open chat without any read receipt. An opened chat
// is expected to be read, so the loaded page is a safe fallback.
export function useMarkLoadedAsRead(
	messages: ReadableMessage[],
	userId: string,
	markVisibleAsRead: (messageIds: string[]) => void,
): void {
	useEffect(() => {
		if (messages.length === 0) return;
		const unreadIds = messages
			.filter(
				(message) =>
					message.fromId !== userId && message.deliveryStatus !== "read",
			)
			.map((message) => message.id);
		if (unreadIds.length > 0) {
			markVisibleAsRead(unreadIds);
		}
	}, [messages, userId, markVisibleAsRead]);
}
