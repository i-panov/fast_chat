import { useCallback } from "react";

interface ChatActionsDeps {
	activeChatId: string | null;
	removeFile: (id: string) => void;
	cancelEdit: () => void;
	deleteMessage: (
		chatId: string,
		messageId: string,
		threadId?: string,
	) => Promise<void>;
	retryMessage: (
		chatId: string,
		messageId: string,
		threadId?: string,
	) => Promise<void>;
}

export function useChatActions({
	activeChatId,
	removeFile,
	cancelEdit,
	deleteMessage,
	retryMessage,
}: ChatActionsDeps) {
	const handleRemoveFile = useCallback(
		(id: string) => {
			removeFile(id);
		},
		[removeFile],
	);

	const handleCancelEdit = useCallback(() => {
		cancelEdit();
	}, [cancelEdit]);

	const handleDeleteThreadMessage = useCallback(
		(threadId: string, messageId: string) => {
			void deleteMessage(activeChatId ?? "", messageId, threadId);
		},
		[activeChatId, deleteMessage],
	);

	const handleRetryThreadMessage = useCallback(
		async (threadId: string, messageId: string) => {
			await retryMessage(activeChatId ?? "", messageId, threadId);
		},
		[activeChatId, retryMessage],
	);

	return {
		handleRemoveFile,
		handleCancelEdit,
		handleDeleteThreadMessage,
		handleRetryThreadMessage,
	};
}
