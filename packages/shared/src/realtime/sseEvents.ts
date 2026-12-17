/* eslint-disable max-statements, complexity -- one dispatch chain covers every event type. */
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "../e2ee/keys.ts";
import { decryptMessageContent } from "../e2ee/message.ts";
import {
	chatsRepo,
	messagesRepo,
	threadMessagesRepo,
	threadsRepo,
} from "../repositories.ts";
import { getChanges, getTranslator } from "../runtime.ts";
import { getActiveAccountKey } from "../storage.ts";
import {
	applyReactionsState,
	applyReadState,
	applyViewCount,
} from "../sync/messageStateMerges.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type {
	Chat,
	GroupCall,
	GroupCallKeyEvent,
	Message,
	ReactionSummary,
	Thread,
	TypingPayload,
} from "../types/api.ts";

const SYNC_CATCHUP_EVENTS: ReadonlySet<string> = new Set([
	"sse_closed",
	"resync",
]);

export interface SseNotice {
	id: string;
	message: string;
	color?: string;
}

export interface SseEventContext {
	updateAccountUser: (user: {
		id: string;
		nick?: string;
		isAdmin?: boolean;
	}) => void;
	addTypingUser: (payload: TypingPayload) => void;
	clearTyping: (chatId: string, userId: string) => void;
	onTokenExpiring: (currentToken: string) => Promise<void>;
	onTokenExpired: () => void;
	onCallEvent?: (event: string, data: unknown) => void;
	onGroupCallKey?: (payload: GroupCallKeyEvent) => void;
	onGroupCallUpdated?: (call: GroupCall, event: string) => void;
	showNotice: (notice: SseNotice) => void;
}

export interface SseEventState {
	token: string;
	userId?: string;
}

export interface SseEventProcessor {
	/** Update callbacks without recreating the processor (connection state survives). */
	setContext(next: SseEventContext): void;
	resetConnection(): void;
	handle(event: string, data: unknown, state: SseEventState): Promise<void>;
}

async function applyChatPinEvent(data: {
	chatId: string;
	messageId: string;
	pinned: boolean;
}): Promise<void> {
	const chat = await chatsRepo.getById(data.chatId);
	if (chat === undefined) return;
	const current = chat.pinnedMessageIds ?? [];
	const ids = data.pinned
		? current.includes(data.messageId)
			? current
			: [data.messageId, ...current]
		: current.filter((id) => id !== data.messageId);
	await chatsRepo.upsert({ ...chat, pinnedMessageIds: ids });
}

function groupCallFromEvent(data: unknown): GroupCall | null {
	if (data === null || typeof data !== "object") return null;

	const payload = data as { call?: GroupCall } & Partial<GroupCall>;
	const call = payload.call ?? (data as GroupCall);
	if (
		call === null ||
		typeof call !== "object" ||
		typeof call.id !== "string" ||
		typeof call.chatId !== "string" ||
		typeof call.status !== "string"
	) {
		return null;
	}

	return call;
}

function startedByName(data: unknown, startedBy: string): string | undefined {
	if (data === null || typeof data !== "object") return;

	const value = (data as { startedByName?: unknown }).startedByName;
	return typeof value === "string" && value !== "" && value !== startedBy
		? value
		: undefined;
}

async function applyGroupCallEvent(
	event: string,
	data: unknown,
	currentUserId: string | undefined,
	ctx: SseEventContext,
): Promise<boolean> {
	if (!event.startsWith("group_call_") || event === "group_call_key") {
		return false;
	}

	const call = groupCallFromEvent(data);
	if (call === null) {
		console.warn("ignored malformed group-call event", event);
		return true;
	}

	const chat = await chatsRepo.getById(call.chatId);
	if (chat !== undefined) {
		await chatsRepo.upsert({
			...chat,
			activeGroupCall: call.status === "active" ? call : undefined,
		});
	}

	if (
		event === "group_call_started" &&
		call.startedBy !== currentUserId &&
		chat !== undefined
	) {
		const starter =
			startedByName(data, call.startedBy) ??
			chat.members.find((member) => member.id === call.startedBy)?.nick ??
			call.startedBy;
		ctx.showNotice({
			id: "group-call-started",
			message: getTranslator().translate("call.startedNotification", {
				nick: starter,
				chat: chat.name,
			}),
		});
	}

	const messages = await messagesRepo.getByChat(call.chatId);
	for (const message of messages) {
		if (message.kind !== "group_call" || message.callId !== call.id) continue;
		const { status, ...stored } = message;
		if (status === "deleted") continue;
		await messagesRepo.upsert({ ...stored, status, groupCall: call });
	}

	getChanges().notify();

	return true;
}

async function handleGroupCallSse(
	event: string,
	data: unknown,
	userId: string | undefined,
	ctx: SseEventContext,
): Promise<boolean> {
	if (event === "group_call_key") {
		ctx.onGroupCallKey?.(data as GroupCallKeyEvent);
		return true;
	}
	if (!(await applyGroupCallEvent(event, data, userId, ctx))) return false;

	const call = groupCallFromEvent(data);
	if (call !== null) ctx.onGroupCallUpdated?.(call, event);

	return true;
}

export function isCallEvent(event: string): boolean {
	return (
		event === "call_incoming" ||
		event === "call_accepted" ||
		event === "call_ended" ||
		event === "call_ice"
	);
}

function messageFromEvent(data: unknown): Message | null {
	if (data === null || typeof data !== "object") return null;

	const wrapped = (data as { message?: unknown }).message;
	const candidate =
		wrapped !== undefined && wrapped !== null ? wrapped : (data as unknown);
	if (candidate === null || typeof candidate !== "object") return null;

	const message = candidate as Partial<Message>;
	if (typeof message.id !== "string" || typeof message.chatId !== "string") {
		return null;
	}

	return candidate as Message;
}

async function applyMessageEvent(
	event: string,
	data: unknown,
): Promise<boolean> {
	if (event !== "new_message" && event !== "message_updated") return false;

	const message = messageFromEvent(data);
	if (message === null) {
		console.warn("ignored malformed SSE message", event);
		return true;
	}
	await messagesRepo.upsert(message);

	return true;
}

function chatFromEvent(data: unknown): Chat | null {
	const payload = data as { chat?: Chat; id?: string } | null;
	if (payload === null || typeof payload !== "object") return null;

	if (payload.chat !== undefined && payload.chat !== null) {
		return payload.chat;
	}

	if (typeof payload.id === "string") {
		return payload as unknown as Chat;
	}

	return null;
}

async function upsertThreadMessage(
	message: Message,
	threadId: string,
): Promise<void> {
	const existing = await threadMessagesRepo.getByIdAny(message.id);
	await threadMessagesRepo.upsert(message, threadId);
	if (existing !== undefined) return;

	const thread = await threadsRepo.getById(threadId);
	if (thread === undefined) return;
	await threadsRepo.upsert({
		...thread,
		messageCount: (thread.messageCount ?? 0) + 1,
	});
}

async function showBotCallbackAnswer(
	data: unknown,
	userId: string | undefined,
	ctx: SseEventContext,
): Promise<void> {
	const answer = data as {
		text?: string;
		showAlert?: boolean;
		encrypted?: boolean;
		encryptedPayload?: string;
		botId?: string;
		chatId?: string;
		messageId?: string;
	};
	if (answer.text === undefined || answer.text === "") return;
	if ((await hasLocalLock()) && !isLocalLockUnlocked()) return;
	let text = answer.text;
	if (answer.encrypted === true && answer.encryptedPayload !== undefined) {
		if (
			userId === undefined ||
			answer.botId === undefined ||
			answer.chatId === undefined ||
			answer.messageId === undefined
		) {
			return;
		}
		try {
			const key = await getMyKeyPair();
			if (key === null) return;
			const content = await decryptMessageContent(
				{
					text: answer.text,
					encryptedPayload: answer.encryptedPayload,
					chatId: answer.chatId,
					id: answer.messageId,
					fromId: answer.botId,
				},
				userId,
				key,
			);
			if (content === null) return;
			text = content.text;
		} catch {
			return;
		}
	}
	ctx.showNotice({
		id: "bot-callback-answer",
		message: text,
		color: answer.showAlert === true ? "red" : "teal",
	});
}

async function applyUserEvent(
	event: string,
	data: unknown,
	selfId: string | undefined,
	ctx: SseEventContext,
): Promise<boolean> {
	if (event === "user_status_changed") {
		const { userId, online, lastSeenAt } = data as {
			userId: string;
			online: boolean;
			lastSeenAt?: string;
		};
		await chatsRepo.updateMemberStatus(userId, online, lastSeenAt);
		return true;
	}
	if (event === "user_role_updated") {
		const { id, isAdmin } = data as { id: string; isAdmin?: boolean };
		if (id === selfId) ctx.updateAccountUser({ id, isAdmin: isAdmin === true });
		return true;
	}
	if (event === "user_updated") {
		const { id, displayName, nick } = data as {
			id: string;
			displayName?: string;
			nick?: string;
		};
		const name = displayName ?? nick;
		if (name === undefined) return true;
		await chatsRepo.updateMemberProfile(id, name);
		if (id === selfId) ctx.updateAccountUser({ id, nick: name });
		return true;
	}
	return false;
}

export function createSseEventProcessor(
	initialCtx: SseEventContext,
): SseEventProcessor {
	let ctx = initialCtx;
	let connected = false;

	const handle = async (
		event: string,
		data: unknown,
		state: SseEventState,
	): Promise<void> => {
		if (event === "connected") {
			if (connected) {
				scheduleSync();
			} else {
				connected = true;
			}
			return;
		}
		if (SYNC_CATCHUP_EVENTS.has(event)) {
			scheduleSync();
			return;
		}

		if (state.userId !== undefined && getActiveAccountKey() !== state.userId) {
			return;
		}

		if (isCallEvent(event)) {
			ctx.onCallEvent?.(event, data);
			return;
		}
		if (await handleGroupCallSse(event, data, state.userId, ctx)) {
			return;
		}
		if (event === "bot_callback_answer") {
			void showBotCallbackAnswer(data, state.userId, ctx);
			return;
		}
		if (await applyMessageEvent(event, data)) return;
		if (event === "thread_message_updated") {
			const { threadId, message } = data as {
				threadId: string;
				message: Message;
			};
			await upsertThreadMessage(message, threadId);
			return;
		}
		if (event === "message_reactions_updated") {
			const payload = data as {
				messageId: string;
				reactions: ReactionSummary[];
			};
			await applyReactionsState(payload.messageId, payload.reactions);
			return;
		}
		if (event === "message_deleted") {
			const { chatId, messageId } = data as {
				chatId: string;
				messageId: string;
			};
			await messagesRepo.applyDelete(chatId, messageId);
			const threadMessage = await threadMessagesRepo.getByIdAny(messageId);
			if (threadMessage !== undefined) {
				await threadMessagesRepo.applyDelete(threadMessage.threadId, messageId);
			}
			return;
		}
		if (event === "message_delivered") {
			const { messageId } = data as { messageId: string };
			await messagesRepo.updateDeliveryStatus(messageId, "delivered");
			await threadMessagesRepo.updateDeliveryStatus(messageId, "delivered");
			return;
		}
		if (event === "message_read") {
			const payload = data as { messageId: string; readerId: string };
			await applyReadState(payload.messageId, payload.readerId);
			return;
		}
		if (event === "message_views_updated") {
			const { messageId, viewCount } = data as {
				messageId: string;
				viewCount: number;
			};
			if (typeof viewCount === "number") {
				await applyViewCount(messageId, viewCount);
			}
			return;
		}
		if (
			event === "chat_created" ||
			event === "chat_updated" ||
			event === "chat_member_added" ||
			event === "chat_member_removed"
		) {
			const chat = chatFromEvent(data);
			if (chat !== null) {
				await chatsRepo.mergeServerChat(chat);
			}
			return;
		}
		if (event === "chat_pinned") {
			await applyChatPinEvent(
				data as { chatId: string; messageId: string; pinned: boolean },
			);
			return;
		}
		if (event === "chat_deleted") {
			const { chatId } = data as { chatId: string };
			await chatsRepo.remove(chatId);
			return;
		}
		if (event === "thread_created") {
			const thread = data as Thread;
			await threadsRepo.upsert(thread);
			return;
		}
		if (event === "thread_message_new") {
			const { threadId, message } = data as {
				threadId: string;
				message: Message;
			};
			await upsertThreadMessage(message, threadId);
			return;
		}
		if (await applyUserEvent(event, data, state.userId, ctx)) return;
		if (event === "typing") {
			ctx.addTypingUser(data as TypingPayload);
			return;
		}
		if (event === "typing_stop") {
			const { chatId, userId } = data as {
				chatId: string;
				userId: string;
			};
			ctx.clearTyping(chatId, userId);
			return;
		}
		if (event === "token_expiring") {
			void ctx.onTokenExpiring(state.token);
			return;
		}
		if (event === "token_expired") {
			ctx.onTokenExpired();
			return;
		}
	};

	return {
		setContext(next) {
			ctx = next;
		},
		resetConnection() {
			connected = false;
		},
		handle,
	};
}
