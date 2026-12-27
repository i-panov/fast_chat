/* eslint-disable max-statements, complexity, max-lines, max-lines-per-function -- one dispatch chain covers every event type. */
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

const SSE_THREAD_MESSAGE_INVALID = "ignored malformed SSE thread message";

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
	await chatsRepo.setPinnedMessageIds(data.chatId, ids);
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
	if (
		typeof message.id !== "string" ||
		message.id === "" ||
		typeof message.chatId !== "string" ||
		message.chatId === "" ||
		typeof message.fromId !== "string" ||
		message.fromId === "" ||
		typeof message.text !== "string" ||
		typeof message.createdAt !== "string" ||
		message.createdAt === "" ||
		(message.threadId !== undefined && typeof message.threadId !== "string") ||
		(message.files !== undefined && !Array.isArray(message.files)) ||
		(message.reactions !== undefined && !Array.isArray(message.reactions))
	) {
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
	const chat = await chatsRepo.getById(message.chatId);
	if (chat === undefined) {
		// A message for a chat this device does not know yet must not create
		// an orphan row or overwrite another chat. Pull the delta instead.
		console.warn("ignored SSE message for unknown chat", message.chatId);
		scheduleSync();
		return true;
	}
	await messagesRepo.upsert(message);

	return true;
}

function chatFromEvent(data: unknown): Chat | null {
	const payload = data as { chat?: Chat; id?: string } | null;
	if (payload === null || typeof payload !== "object") return null;

	const candidate =
		payload.chat !== undefined && payload.chat !== null
			? payload.chat
			: typeof payload.id === "string"
				? (payload as unknown as Chat)
				: null;
	if (candidate === null || typeof candidate !== "object") return null;
	if (
		typeof candidate.id !== "string" ||
		candidate.id === "" ||
		typeof candidate.type !== "string" ||
		typeof candidate.name !== "string" ||
		typeof candidate.ownerId !== "string" ||
		!Array.isArray(candidate.members)
	) {
		return null;
	}
	return candidate;
}

async function upsertThreadMessage(
	message: Message,
	threadId: string,
): Promise<void> {
	if (
		typeof threadId !== "string" ||
		threadId === "" ||
		(message.threadId !== undefined && message.threadId !== threadId)
	) {
		console.warn(SSE_THREAD_MESSAGE_INVALID, threadId);
		return;
	}
	const chat = await chatsRepo.getById(message.chatId);
	if (chat === undefined) {
		console.warn("ignored SSE thread message for unknown chat", message.chatId);
		scheduleSync();
		return;
	}
	const normalized =
		message.threadId === threadId ? message : { ...message, threadId };
	const existing = await threadMessagesRepo.getByIdAny(
		message.id,
		message.chatId,
	);
	await threadMessagesRepo.upsert(normalized, threadId);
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
	if (typeof answer.text !== "string" || answer.text === "") return;
	if ((await hasLocalLock()) && !isLocalLockUnlocked()) return;
	let text = answer.text;
	if (
		answer.encrypted === true &&
		typeof answer.encryptedPayload === "string"
	) {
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
	} else {
		// A plaintext bot answer is only legitimate in a server-mode chat.
		// In an E2EE chat the server could otherwise forge the bot's answer.
		let chatId = answer.chatId;
		if (chatId === undefined && answer.messageId !== undefined) {
			const local =
				(await messagesRepo.getByIdAny(answer.messageId, chatId)) ??
				(await threadMessagesRepo.getByIdAny(answer.messageId, chatId));
			chatId = local?.chatId;
		}
		if (chatId !== undefined) {
			const chat = await chatsRepo.getById(chatId);
			if (chat?.encryptionMode === "e2ee") {
				console.warn(
					"ignored plaintext bot callback answer in E2EE chat",
					chatId,
				);
				return;
			}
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
			if (event === "call_incoming") {
				const incoming = data as {
					chatId?: unknown;
					from?: { id?: unknown };
				};
				if (
					typeof incoming?.chatId !== "string" ||
					incoming.chatId === "" ||
					typeof incoming.from?.id !== "string" ||
					incoming.from.id === ""
				) {
					return;
				}
				const chat = await chatsRepo.getById(incoming.chatId);
				if (chat === undefined) {
					console.warn(
						"ignored incoming call for unknown chat",
						incoming.chatId,
					);
					scheduleSync();
					return;
				}
				if (!chat.members.some((member) => member.id === incoming.from?.id)) {
					console.warn(
						"ignored incoming call from a non-member",
						incoming.from.id,
					);
					return;
				}
				if (
					state.userId !== undefined &&
					!chat.members.some((member) => member.id === state.userId)
				) {
					return;
				}
			}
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
			const payload = data as { threadId?: unknown; message?: unknown };
			const message = messageFromEvent(payload.message);
			if (message === null || typeof payload.threadId !== "string") {
				console.warn(SSE_THREAD_MESSAGE_INVALID, event);
				return;
			}
			await upsertThreadMessage(message, payload.threadId);
			return;
		}
		if (event === "message_reactions_updated") {
			const payload = data as {
				messageId?: unknown;
				reactions?: unknown;
				chatId?: unknown;
			};
			if (
				typeof payload?.messageId !== "string" ||
				payload.messageId === "" ||
				!Array.isArray(payload.reactions)
			) {
				console.warn("ignored malformed SSE reaction update", payload);
				return;
			}
			await applyReactionsState(
				payload.messageId,
				payload.reactions as ReactionSummary[],
				typeof payload.chatId === "string" ? payload.chatId : undefined,
			);
			return;
		}
		if (event === "message_deleted") {
			const payload = data as { chatId?: unknown; messageId?: unknown };
			if (
				typeof payload?.chatId !== "string" ||
				payload.chatId === "" ||
				typeof payload.messageId !== "string" ||
				payload.messageId === ""
			) {
				console.warn("ignored malformed SSE deletion", payload);
				return;
			}
			await messagesRepo.applyDelete(payload.chatId, payload.messageId);
			const threadMessage = await threadMessagesRepo.getByIdAny(
				payload.messageId,
				payload.chatId,
			);
			if (threadMessage !== undefined) {
				await threadMessagesRepo.applyDelete(
					threadMessage.threadId,
					payload.messageId,
				);
			}
			return;
		}
		if (event === "message_delivered") {
			const payload = data as { messageId?: unknown; chatId?: unknown };
			if (typeof payload?.messageId !== "string" || payload.messageId === "") {
				console.warn("ignored malformed SSE delivery", payload);
				return;
			}
			const chatId =
				typeof payload.chatId === "string" ? payload.chatId : undefined;
			await messagesRepo.updateDeliveryStatus(
				payload.messageId,
				"delivered",
				undefined,
				chatId,
			);
			await threadMessagesRepo.updateDeliveryStatus(
				payload.messageId,
				"delivered",
				undefined,
				chatId,
			);
			return;
		}
		if (event === "message_read") {
			const payload = data as {
				messageId?: unknown;
				readerId?: unknown;
				chatId?: unknown;
			};
			if (
				typeof payload?.messageId !== "string" ||
				payload.messageId === "" ||
				typeof payload.readerId !== "string" ||
				payload.readerId === ""
			) {
				console.warn("ignored malformed SSE read receipt", payload);
				return;
			}
			await applyReadState(
				payload.messageId,
				payload.readerId,
				typeof payload.chatId === "string" ? payload.chatId : undefined,
			);
			return;
		}
		if (event === "message_views_updated") {
			const payload = data as {
				messageId?: unknown;
				viewCount?: unknown;
				chatId?: unknown;
			};
			if (
				typeof payload?.messageId === "string" &&
				typeof payload.viewCount === "number"
			) {
				await applyViewCount(
					payload.messageId,
					payload.viewCount,
					typeof payload.chatId === "string" ? payload.chatId : undefined,
				);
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
			const payload = data as {
				chatId?: unknown;
				messageId?: unknown;
				pinned?: unknown;
			};
			if (
				typeof payload?.chatId === "string" &&
				payload.chatId !== "" &&
				typeof payload.messageId === "string" &&
				payload.messageId !== "" &&
				typeof payload.pinned === "boolean"
			) {
				await applyChatPinEvent({
					chatId: payload.chatId,
					messageId: payload.messageId,
					pinned: payload.pinned,
				});
			}
			return;
		}
		if (event === "chat_deleted") {
			const payload = data as { chatId?: unknown };
			if (typeof payload?.chatId !== "string" || payload.chatId === "") {
				console.warn("ignored malformed SSE chat deletion", payload);
				return;
			}
			await chatsRepo.removeMany([payload.chatId]);
			return;
		}
		if (event === "thread_created") {
			const thread = data as Partial<Thread>;
			if (
				typeof thread?.id !== "string" ||
				thread.id === "" ||
				typeof thread.chatId !== "string" ||
				thread.chatId === "" ||
				typeof thread.parentMessageId !== "string" ||
				typeof thread.createdAt !== "string"
			) {
				console.warn("ignored malformed SSE thread", thread);
				return;
			}
			await threadsRepo.upsert({
				...(thread as Thread),
				messageCount:
					typeof thread.messageCount === "number" ? thread.messageCount : 0,
			});
			return;
		}
		if (event === "thread_message_new") {
			const payload = data as { threadId?: unknown; message?: unknown };
			const message = messageFromEvent(payload.message);
			if (message === null || typeof payload.threadId !== "string") {
				console.warn(SSE_THREAD_MESSAGE_INVALID, event);
				return;
			}
			await upsertThreadMessage(message, payload.threadId);
			return;
		}
		if (await applyUserEvent(event, data, state.userId, ctx)) return;
		if (event === "typing") {
			const payload = data as Partial<TypingPayload>;
			if (
				typeof payload?.chatId !== "string" ||
				typeof payload.userId !== "string" ||
				typeof payload.nick !== "string"
			) {
				return;
			}
			ctx.addTypingUser(payload as TypingPayload);
			return;
		}
		if (event === "typing_stop") {
			const payload = data as { chatId?: unknown; userId?: unknown };
			if (
				typeof payload?.chatId !== "string" ||
				typeof payload.userId !== "string"
			) {
				return;
			}
			ctx.clearTyping(payload.chatId, payload.userId);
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
