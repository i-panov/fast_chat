import {
	addMessageReaction,
	removeMessageReaction,
} from "@fastchat/shared/api";
import { forwardMessage } from "@fastchat/shared/chat/forward";
import {
	doCancelSendMessage,
	doDeleteMessage,
	doEditMessage,
	doRetryMessage,
	doSendMessage,
	type EditMessageParams,
	encryptForChat,
	type PendingFileForSend,
	prepareFilePayloads,
	type SendMessageParams,
} from "@fastchat/shared/chat/messageSender";
import { togglePinnedMessage } from "@fastchat/shared/chat/pins";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import type {
	Location as ApiLocation,
	Chat,
	Message,
	ReactionSummary,
} from "@fastchat/shared/types/api";
import { stripMeta } from "@fastchat/shared/utils/helpers";
import { useCallback } from "react";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { optimisticReactions } from "../chatReactions.ts";

export function useMobileMessageActions(params: {
	platform: MobilePlatform;
	token: string;
	userId: string;
	userNick: string;
	chatId: string;
	threadId?: string;
}) {
	const { platform, token, userId, userNick, chatId, threadId } = params;

	const send = useCallback(
		async (
			text: string,
			replyToId?: string,
			location?: ApiLocation,
			pendingFiles?: PendingFileForSend[],
		): Promise<boolean> =>
			doSendMessage(
				{
					chatId,
					text,
					replyToId,
					location,
					pendingFiles,
					threadId,
				} satisfies SendMessageParams,
				{
					user: { id: userId, nick: userNick },
					prepareFilePayloads,
					encryptForChat,
					token,
				},
			),
		[chatId, threadId, token, userId, userNick],
	);

	const edit = useCallback(
		async (params: {
			messageId: string;
			text: string;
			pendingFiles?: PendingFileForSend[];
			filesToRemove?: string[];
			clearLocation?: boolean;
		}): Promise<boolean> =>
			doEditMessage(
				{
					chatId,
					messageId: params.messageId,
					text: params.text,
					pendingFiles: params.pendingFiles,
					filesToRemove: params.filesToRemove,
					clearLocation: params.clearLocation,
					threadId,
				} satisfies EditMessageParams,
				{
					user: { id: userId, nick: userNick },
					prepareFilePayloads,
					encryptForChat,
					token,
				},
			),
		[chatId, threadId, token, userId, userNick],
	);

	const remove = useCallback(
		async (messageId: string): Promise<void> =>
			doDeleteMessage(chatId, messageId, threadId),
		[chatId, threadId],
	);

	const retry = useCallback(
		async (messageId: string): Promise<void> =>
			doRetryMessage(chatId, messageId, threadId),
		[chatId, threadId],
	);

	const cancel = useCallback(
		async (messageId: string): Promise<void> =>
			doCancelSendMessage(chatId, messageId, threadId),
		[chatId, threadId],
	);

	const applyReactions = useCallback(
		async (messageId: string, reactions: ReactionSummary[]): Promise<void> => {
			if (threadId === undefined) {
				await platform.storage.messages.updateReactions(
					chatId,
					messageId,
					reactions,
				);
			} else {
				await platform.storage.threadMessages.updateReactions(
					threadId,
					messageId,
					reactions,
				);
			}
		},
		[
			chatId,
			platform.storage.messages,
			platform.storage.threadMessages,
			threadId,
		],
	);

	const toggleReaction = useCallback(
		async (message: Message, emoji: string): Promise<void> => {
			const current = message.reactions ?? [];
			const mine = current.some(
				(reaction) => reaction.emoji === emoji && reaction.me === true,
			);
			if (!platform.network.isOnline()) {
				await platform.storage.outbox.enqueue({
					kind: "reaction",
					opId: platform.crypto.randomUUID(),
					chatId,
					messageId: message.id,
					emoji,
					action: mine ? "remove" : "add",
					previousReactions: current,
					threadId,
					createdAt: new Date().toISOString(),
					attempts: 0,
				});
				await applyReactions(
					message.id,
					optimisticReactions(current, emoji, mine),
				);
				scheduleSync();
				return;
			}
			try {
				const result = mine
					? await removeMessageReaction(token, chatId, message.id, emoji)
					: await addMessageReaction(token, chatId, message.id, emoji);
				await applyReactions(message.id, result.reactions);
			} catch {
				// The server remains authoritative; SSE/delta repairs the row.
			}
		},
		[
			applyReactions,
			chatId,
			platform.crypto,
			platform.network,
			platform.storage.outbox,
			threadId,
			token,
		],
	);

	const forward = useCallback(
		async (message: Message, targetChatId: string): Promise<boolean> => {
			if (message.undecryptable === true) return false;
			return forwardMessage({
				targetChatId,
				message,
				token,
				sendMessage: (opts) =>
					doSendMessage(opts, {
						user: { id: userId, nick: userNick },
						prepareFilePayloads,
						encryptForChat,
						token,
					}),
			});
		},
		[token, userId, userNick],
	);

	const togglePin = useCallback(
		async (chat: Chat, messageId: string): Promise<Chat | null> => {
			const stored = await platform.storage.chats.getById(chatId);
			const latest = stored === undefined ? chat : stripMeta(stored);
			await togglePinnedMessage({ token, chat: latest, chatId, messageId });
			const next = await platform.storage.chats.getById(chatId);
			return next === undefined ? null : stripMeta(next);
		},
		[chatId, platform.storage.chats, token],
	);

	return {
		send,
		edit,
		remove,
		retry,
		cancel,
		toggleReaction,
		forward,
		togglePin,
	};
}
