import {
	ApiError,
	deleteChat,
	subscribeChannelByHandle,
} from "../api/index.ts";
import { chatsRepo, outboxRepo } from "../repositories.ts";
import { getCrypto, getNetwork, getNotifications } from "../runtime.ts";
import { dropIntentsForChat } from "../sync/outbox/chatIntents.ts";
import { purgeSupersededChatOps } from "../sync/outbox/outboxChatOps.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { ChannelSearchResult, Chat } from "../types/api.ts";

export async function deleteChatAction(
	token: string,
	chat: Chat,
): Promise<void> {
	if (getNetwork().isOnline()) {
		await deleteChat(token, chat.id);
		await chatsRepo.remove(chat.id);
	} else {
		await purgeSupersededChatOps(chat.id);
		await dropIntentsForChat(chat.id);
		await outboxRepo.enqueue({
			kind: "chatDelete",
			opId: getCrypto().randomUUID(),
			chatId: chat.id,
			createdAt: new Date().toISOString(),
			attempts: 0,
		});
		scheduleSync();
		getNotifications().notify("chat.pendingIntentQueued");
	}
}

export function selectChannelResultAction(params: {
	token: string | undefined;
	result: ChannelSearchResult;
	chats: Chat[];
	openChat: (chatId: string) => void;
}): void {
	const { token, result, chats, openChat } = params;
	if (token === undefined) return;
	const existing = chats.find((chat) => chat.id === result.chatId);
	if (existing !== undefined) {
		openChat(existing.id);
		return;
	}
	void (async () => {
		try {
			const { chat } = await subscribeChannelByHandle(token, result.username);
			await chatsRepo.upsert(chat);
			openChat(chat.id);
		} catch (err) {
			getNotifications().notify(
				err instanceof ApiError && err.status === 409
					? "error.channelFull"
					: "error.requestFailed",
			);
		}
	})();
}

export type ChatRouteTarget =
	| { to: "/favorite" }
	| { to: "/group/$groupId"; params: { groupId: string } }
	| { to: "/channel/$channelId"; params: { channelId: string } }
	| {
			to: "/chat/$chatRef";
			params: { chatRef: string };
			search: { chatId: undefined; threadId: undefined };
	  };

export function chatRouteTarget(chat: Chat, myId: string): ChatRouteTarget {
	if (chat.type === "self") return { to: "/favorite" };
	if (chat.type === "group") {
		return { to: "/group/$groupId", params: { groupId: chat.id } };
	}
	if (chat.type === "channel") {
		return { to: "/channel/$channelId", params: { channelId: chat.id } };
	}
	const other = chat.members.find((m) => m.id !== myId);
	const chatRef = other?.username || other?.id || chat.id;
	return {
		to: "/chat/$chatRef",
		params: { chatRef },
		search: { chatId: undefined, threadId: undefined },
	};
}

export async function deleteSelectedMessages(
	chatId: string,
	selected: Iterable<string>,
	deleteMessage: (chatId: string, messageId: string) => void | Promise<void>,
): Promise<void> {
	for (const messageId of selected) {
		await deleteMessage(chatId, messageId);
	}
}
