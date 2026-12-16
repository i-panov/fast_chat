import { toggleChatPin } from "@fastchat/shared/chat/pin";
import { useCallback, useRef } from "react";
import type { Chat } from "../types/api.ts";

// useChatPin guards against double taps while the shared toggle is in flight.
export function useChatPin(token: string | undefined) {
	const pinningRef = useRef<string | null>(null);

	const togglePin = useCallback(
		async (chat: Chat): Promise<void> => {
			if (token === undefined || pinningRef.current !== null) return;
			pinningRef.current = chat.id;
			try {
				await toggleChatPin(token, chat);
			} finally {
				pinningRef.current = null;
			}
		},
		[token],
	);

	return togglePin;
}
