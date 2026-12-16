import {
	createSseEventProcessor,
	type SseNotice,
} from "@fastchat/shared/realtime/sseEvents";
import { notifications } from "@mantine/notifications";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CallManager } from "../calls/callManager.ts";
import { handleCallEvent } from "../calls/handleCallEvent.ts";
import type {
	GroupCall,
	GroupCallKeyEvent,
	TypingPayload,
} from "../types/api.ts";
import { useAuth } from "./useAuth.tsx";
import { useSse } from "./useSse.ts";

interface UseSseEventsParams {
	token: string;
	userId?: string;
	addTypingUser: (payload: TypingPayload) => void;
	clearTyping: (chatId: string, userId: string) => void;
	onTokenExpiring: (currentToken: string) => Promise<void>;
	onTokenExpired: () => void;
	callManager?: CallManager;
	onGroupCallKey?: (payload: GroupCallKeyEvent) => void;
	onGroupCallUpdated?: (call: GroupCall, event: string) => void;
}

function upsertNotification({ id, message, color }: SseNotice): void {
	const data: Parameters<typeof notifications.show>[0] = {
		id,
		message,
		...(color === undefined ? {} : { color }),
	};
	notifications.show(data);
	notifications.update(data);
}

const EMPTY_SSE_CONTEXT = {
	updateAccountUser: () => {},
	addTypingUser: () => {},
	clearTyping: () => {},
	onTokenExpiring: () => Promise.resolve(),
	onTokenExpired: () => {},
	showNotice: upsertNotification,
};

export function useSseEvents({
	token,
	userId,
	addTypingUser,
	clearTyping,
	onTokenExpiring,
	onTokenExpired,
	callManager,
	onGroupCallKey,
	onGroupCallUpdated,
}: UseSseEventsParams) {
	const tokenRef = useRef(token);
	const userIdRef = useRef(userId);
	const { updateAccountUser } = useAuth();

	useEffect(() => {
		tokenRef.current = token;
	}, [token]);
	useEffect(() => {
		userIdRef.current = userId;
	}, [userId]);

	const [processor] = useState(() =>
		createSseEventProcessor(EMPTY_SSE_CONTEXT),
	);
	useEffect(() => {
		processor.setContext({
			updateAccountUser,
			addTypingUser,
			clearTyping,
			onTokenExpiring,
			onTokenExpired,
			onCallEvent: (event, data) => {
				if (callManager !== undefined) {
					handleCallEvent(callManager, event, data);
				}
			},
			onGroupCallKey,
			onGroupCallUpdated,
			showNotice: upsertNotification,
		});
	}, [
		processor,
		updateAccountUser,
		addTypingUser,
		clearTyping,
		onTokenExpiring,
		onTokenExpired,
		callManager,
		onGroupCallKey,
		onGroupCallUpdated,
	]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: token change resets the connection state.
	useEffect(() => {
		processor.resetConnection();
	}, [processor, token]);

	const handler = useCallback(
		async (event: string, data: unknown) => {
			await processor.handle(event, data, {
				token: tokenRef.current,
				userId: userIdRef.current,
			});
		},
		[processor],
	);

	useSse(token, handler);
}
