import { ReadStatusController } from "@fastchat/shared/chat/readStatuses";
import { useCallback, useEffect, useRef } from "react";

export function useMobileReadStatuses(params: {
	token: string | undefined;
	chatId: string | null;
	userId: string | undefined;
	isInThread?: boolean;
}): { markVisibleAsRead: (messageIds: string[]) => void } {
	const { token, chatId, userId, isInThread } = params;
	const controllerRef = useRef<ReadStatusController | null>(null);
	if (controllerRef.current === null) {
		controllerRef.current = new ReadStatusController({
			token,
			chatId,
			userId,
			isInThread,
		});
	}

	useEffect(() => {
		controllerRef.current?.configure({ token, chatId, userId, isInThread });
	}, [token, chatId, userId, isInThread]);

	const markVisibleAsRead = useCallback((messageIds: string[]) => {
		controllerRef.current?.markVisibleAsRead(messageIds);
	}, []);

	useEffect(() => {
		const controller = controllerRef.current;
		return () => controller?.dispose();
	}, []);

	return { markVisibleAsRead };
}

export function useMarkLoadedAsRead(
	messages: Array<{
		id: string;
		fromId: string;
		deliveryStatus?: string;
	}>,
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
		if (unreadIds.length > 0) markVisibleAsRead(unreadIds);
	}, [messages, userId, markVisibleAsRead]);
}
