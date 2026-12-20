import { createThreadSession } from "@fastchat/shared/chat/threads";
import { useCallback, useEffect, useState } from "react";
import type { MobilePlatform } from "../../platform/runtime.ts";
import type { ChatMessage } from "./useLiveData.ts";

export interface ChatThreadSummary {
	id: string;
	parentMessageId: string;
	messageCount: number;
}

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
	const [threadsByParent, setThreadsByParent] = useState<
		Map<string, ChatThreadSummary>
	>(() => new Map());

	const loadThreads = useCallback(async () => {
		try {
			const rows = await platform.storage.threads.getByChat(chatId);
			setThreadsByParent(
				new Map(
					rows.map((thread) => [
						thread.parentMessageId,
						{
							id: thread.id,
							parentMessageId: thread.parentMessageId,
							messageCount: thread.messageCount,
						},
					]),
				),
			);
		} catch {
			// A missing index keeps the thread links hidden until the next sync.
		}
	}, [chatId, platform.storage.threads]);

	useEffect(() => {
		let alive = true;
		void loadThreads().then(() => {
			if (!alive) return;
		});
		const unsubscribe = platform.subscribeChanges(() => {
			if (alive) void loadThreads();
		});
		return () => {
			alive = false;
			unsubscribe();
		};
	}, [loadThreads, platform]);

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
					void loadThreads();
				}
			} catch (err) {
				onError(err instanceof Error ? err.message : "Could not open thread");
			}
		},
		[chatId, loadThreads, onError, platform.storage.threads, token],
	);

	return {
		activeThread,
		threadsByParent,
		openThread,
		clearThread: () => setActiveThread(null),
	};
}
