import {
	doCancelSendMessage,
	doDeleteMessage,
	doEditMessage,
	doRetryMessage,
	doSendMessage,
	type EditMessageParams,
	encryptForChat,
	prepareFilePayloads,
	type SendMessageParams,
} from "@fastchat/shared/chat/messageSender";
import { useCallback } from "react";
import { useAuth } from "./useAuth";

interface UseMessageSenderParams {
	token?: string;
	maxFileBytes?: number;
}

interface UseMessageSenderReturn {
	sendMessage: (params: SendMessageParams) => Promise<boolean>;
	editMessage: (params: EditMessageParams) => Promise<boolean>;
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
	cancelSendMessage: (
		chatId: string,
		messageId: string,
		threadId?: string,
	) => Promise<void>;
}

export function useMessageSender({
	token,
	maxFileBytes,
}: UseMessageSenderParams): UseMessageSenderReturn {
	const { activeAccount } = useAuth();
	const user = activeAccount?.user ?? null;

	const sendMessage = useCallback(
		(params: SendMessageParams) =>
			doSendMessage(params, {
				user,
				prepareFilePayloads,
				encryptForChat,
				token,
				maxFileBytes,
			}),
		[user, token, maxFileBytes],
	);

	const editMessage = useCallback(
		(params: EditMessageParams) =>
			doEditMessage(params, {
				user,
				prepareFilePayloads,
				encryptForChat,
				token,
				maxFileBytes,
			}),
		[user, token, maxFileBytes],
	);

	const deleteMessage = useCallback(
		(chatId: string, messageId: string, threadId?: string) =>
			doDeleteMessage(chatId, messageId, threadId),
		[],
	);

	const retryMessage = useCallback(
		(chatId: string, messageId: string, threadId?: string) =>
			doRetryMessage(chatId, messageId, threadId),
		[],
	);

	const cancelSendMessage = useCallback(
		(chatId: string, messageId: string, threadId?: string) =>
			doCancelSendMessage(chatId, messageId, threadId),
		[],
	);

	return {
		sendMessage,
		editMessage,
		deleteMessage,
		retryMessage,
		cancelSendMessage,
	};
}
