import { ReadStatusController } from "@fastchat/shared/chat/readStatuses";
import { useCallback, useEffect, useRef } from "react";
import { useAuth } from "./useAuth.tsx";

interface UseMessageReadStatusesParams {
	token: string | undefined;
	chatId: string | null;
	isInThread?: boolean;
}

export function useMessageReadStatuses({
	token,
	chatId,
	isInThread,
}: UseMessageReadStatusesParams) {
	const { activeAccount } = useAuth();
	const userId = activeAccount?.user.id;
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
