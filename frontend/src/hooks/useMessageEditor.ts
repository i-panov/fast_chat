import {
	buildEditingMessage,
	buildReplyTarget,
	findEditableMessage,
	removeExistingFile,
	removeExistingLocation,
} from "@fastchat/shared/chat/editor";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FileInfo, Message } from "../types/api.ts";
import type { EditingMessage, ReplyTarget } from "../types/chat.ts";

export interface UseMessageEditorReturn {
	editingMessage: EditingMessage | null;
	setEditingMessage: React.Dispatch<
		React.SetStateAction<EditingMessage | null>
	>;
	replyToMessage: ReplyTarget | null;
	setReplyToMessage: React.Dispatch<React.SetStateAction<ReplyTarget | null>>;
	handleStartEdit: (
		chatId: string,
		messageId: string,
		text: string,
		files?: FileInfo[],
		threadId?: string,
	) => void;
	handleRemoveExistingFile: (fileId: string) => void;
	handleRemoveExistingLocation: () => void;
	handleReply: (chatId: string, messageId: string) => void;
	cancelReply: () => void;
	clearEditing: () => void;
	clearReply: () => void;
}

export function useMessageEditor(
	activeMessages: Message[],
	activeThreadMessages: Message[] = [],
): UseMessageEditorReturn {
	const [editingMessage, setEditingMessage] = useState<EditingMessage | null>(
		null,
	);
	const [replyToMessage, setReplyToMessage] = useState<ReplyTarget | null>(
		null,
	);
	const activeMessagesRef = useRef(activeMessages);
	useEffect(() => {
		activeMessagesRef.current = activeMessages;
	}, [activeMessages]);
	const activeThreadMessagesRef = useRef(activeThreadMessages);
	useEffect(() => {
		activeThreadMessagesRef.current = activeThreadMessages;
	}, [activeThreadMessages]);

	const findMessage = useCallback(
		(messageId: string) =>
			findEditableMessage(
				messageId,
				activeMessagesRef.current,
				activeThreadMessagesRef.current,
			),
		[],
	);

	const handleStartEdit = useCallback(
		(
			chatId: string,
			messageId: string,
			text: string,
			files?: FileInfo[],
			threadId?: string,
		) => {
			const msg = findMessage(messageId);
			setEditingMessage(
				buildEditingMessage({
					chatId,
					messageId,
					text,
					files,
					threadId,
					message: msg,
				}),
			);
		},
		[findMessage],
	);

	const handleRemoveExistingFile = useCallback((fileId: string) => {
		setEditingMessage((prev) => removeExistingFile(prev, fileId));
	}, []);

	const handleRemoveExistingLocation = useCallback(() => {
		setEditingMessage((prev) => removeExistingLocation(prev));
	}, []);

	const handleReply = useCallback(
		(chatId: string, messageId: string) => {
			const target = buildReplyTarget(chatId, findMessage(messageId));
			if (target !== null) setReplyToMessage(target);
		},
		[findMessage],
	);

	const cancelReply = useCallback(() => {
		setReplyToMessage(null);
	}, []);

	const clearEditing = useCallback(() => {
		setEditingMessage(null);
	}, []);

	const clearReply = useCallback(() => {
		setReplyToMessage(null);
	}, []);

	return {
		editingMessage,
		setEditingMessage,
		replyToMessage,
		setReplyToMessage,
		handleStartEdit,
		handleRemoveExistingFile,
		handleRemoveExistingLocation,
		handleReply,
		cancelReply,
		clearEditing,
		clearReply,
	};
}
