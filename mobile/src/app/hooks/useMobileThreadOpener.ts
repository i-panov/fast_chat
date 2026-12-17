import { createThreadSession } from "@fastchat/shared/chat/threads";
import { useCallback, useState } from "react";
import type { MobilePlatform } from "../../platform/runtime.ts";
import type { ChatMessage } from "./useLiveData.ts";

export function useMobileThreadOpener(params: {
	platform: MobilePlatform;
	chatId: string;
	token: string;
	onError: (message: string) => void;
}) {
	const { platform, chatId, token, onError } = params;
	const [activeThread, setActiveThread] = useState<{
		id: string;
		parent: ChatMessage;
	} | null>(null);

	const openThread = useCallback(
		async (message: ChatMessage) => {
			try {
				const existing = (
					await platform.storage.threads.getByChat(chatId)
				).find((thread) => thread.parentMessageId === message.id);
				if (existing !== undefined) {
					setActiveThread({ id: existing.id, parent: message });
					return;
				}
				let createdId: string | null = null;
				await createThreadSession({
					token,
					chatId,
					messageId: message.id,
					setActiveThreadId: (id) => {
						createdId = id;
					},
				});
				if (createdId !== null) {
					setActiveThread({ id: createdId, parent: message });
				}
			} catch (err) {
				onError(err instanceof Error ? err.message : "Could not open thread");
			}
		},
		[chatId, onError, platform.storage.threads, token],
	);

	return {
		activeThread,
		openThread,
		clearThread: () => setActiveThread(null),
	};
}
