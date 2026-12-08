/* eslint-disable max-lines -- one handler owns the whole SSE contract; splitting it would scatter the event ordering. */
import { notifications } from "@mantine/notifications";
import { useCallback, useEffect, useRef } from "react";
import type { CallManager } from "../calls/callManager.ts";
import { handleCallEvent } from "../calls/handleCallEvent.ts";
import { chatsRepo } from "../db/chatsRepo.ts";
import { getActiveAccountKey, getDB } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { notify } from "../db/notify.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import { threadsRepo } from "../db/threadsRepo.ts";
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "../e2ee/keys.ts";
import { decryptMessageContent } from "../e2ee/message.ts";
import i18n from "../i18n.ts";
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
import { useAuth } from "./useAuth.tsx";
import { useSse } from "./useSse.ts";

// Events that carry no chat state themselves but mean the client may have
// a gap in what it received: "sse_closed" fires when the stream dies,
// "resync" arrives when the hub dropped events for this connection.
const SYNC_CATCHUP_EVENTS: ReadonlySet<string> = new Set([
	"sse_closed",
	"resync",
]);

interface UseSseEventsParams {
	token: string;
	userId?: string;
	addTypingUser: (payload: TypingPayload) => void;
	clearTyping: (chatId: string, userId: string) => void;
	onTokenExpiring: (currentToken: string) => Promise<void>;
	onTokenExpired: () => void;
	// callManager receives the signaling events of the call domain. It may be
	// undefined when the calls are not available.
	callManager?: CallManager;
	// onGroupCallKey forwards a new E2EE key version to the in-memory key
	// manager. It is optional: the key never reaches IndexedDB.
	onGroupCallKey?: (payload: GroupCallKeyEvent) => void;
	// onGroupCallUpdated lets the call hook follow participant counts and
	// publish the next key when it becomes the rekey owner.
	onGroupCallUpdated?: (call: GroupCall, event: string) => void;
}

// applyReadEvent marks a message as read by a reader. The readers are
// merged inside a single readwrite transaction over both message stores,
// so two concurrent read events re-read and union instead of
// read-modify-write racing and dropping each other.
async function applyReadEvent(data: { messageId: string; readerId: string }) {
	const { messageId, readerId } = data;

	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");

	const existing = await tx.objectStore("messages").get(messageId);
	if (existing !== undefined) {
		const currentReadBy = existing.readBy ?? [];
		const newReadBy = currentReadBy.includes(readerId)
			? currentReadBy
			: [...currentReadBy, readerId];
		await tx.objectStore("messages").put({
			...existing,
			deliveryStatus: "read",
			readBy: newReadBy,
			_updatedAt: new Date().toISOString(),
		});
	}

	const existingThread = await tx.objectStore("threadMessages").get(messageId);
	if (existingThread !== undefined) {
		const currentThreadReadBy = existingThread.readBy ?? [];
		const newThreadReadBy = currentThreadReadBy.includes(readerId)
			? currentThreadReadBy
			: [...currentThreadReadBy, readerId];
		await tx.objectStore("threadMessages").put({
			...existingThread,
			deliveryStatus: "read",
			readBy: newThreadReadBy,
			_updatedAt: new Date().toISOString(),
		});
	}

	await tx.done;
	notify();
}

async function applyReactionsEvent(data: {
	messageId: string;
	reactions: ReactionSummary[];
}) {
	const db = await getDB();
	const tx = db.transaction(["messages", "threadMessages"], "readwrite");
	for (const storeName of ["messages", "threadMessages"] as const) {
		const existing = await tx.objectStore(storeName).get(data.messageId);
		if (existing === undefined) continue;
		await tx.objectStore(storeName).put({
			...existing,
			reactions: data.reactions,
			_updatedAt: new Date().toISOString(),
		});
	}
	await tx.done;
	notify();
}

async function applyChatPinEvent(data: {
	chatId: string;
	messageId: string;
	pinned: boolean;
}) {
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

// upsertNotification keeps exactly one live toast per id with the latest
// text. Mantine v9 show() drops a repeated id without refreshing the text,
// and update() refreshes it but creates nothing once the toast auto-closed,
// so both calls are needed on every event.
function upsertNotification(notification: {
	id: string;
	message: string;
	color?: string;
}): void {
	notifications.show(notification);
	notifications.update(notification);
}

// groupCallFromEvent normalizes the two payload shapes: started wraps the
// call, updated/ended send the view directly.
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

// startedByName reads the display name the owner server resolved for the
// starter; federated members may not know it from their local chat copy. A raw
// id is not a display name, so it must not override a local member's nick.
function startedByName(data: unknown, startedBy: string): string | undefined {
	if (data === null || typeof data !== "object") return;

	const value = (data as { startedByName?: unknown }).startedByName;
	return typeof value === "string" && value !== "" && value !== startedBy
		? value
		: undefined;
}

// applyGroupCallEvent patches the chat badge and every card of the call. The
// card message itself arrives through new_message; this only refreshes state.
async function applyGroupCallEvent(
	event: string,
	data: unknown,
	currentUserId: string | undefined,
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

	// In-app notice without a ringtone: group calls are not "incoming", the
	// member decides whether to join. The starter does not notify themself.
	if (
		event === "group_call_started" &&
		call.startedBy !== currentUserId &&
		chat !== undefined
	) {
		const starter =
			startedByName(data, call.startedBy) ??
			chat.members.find((member) => member.id === call.startedBy)?.nick ??
			call.startedBy;
		upsertNotification({
			id: "group-call-started",
			message: i18n.t("call.startedNotification", {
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

	notify();

	return true;
}

// handleGroupCallSse keeps the group-call branches out of the main handler:
// a key event goes straight to the in-memory manager, the rest patches state.
async function handleGroupCallSse(
	event: string,
	data: unknown,
	userId: string | undefined,
	onKey: ((payload: GroupCallKeyEvent) => void) | undefined,
	onUpdated: ((call: GroupCall, event: string) => void) | undefined,
): Promise<boolean> {
	if (event === "group_call_key") {
		onKey?.(data as GroupCallKeyEvent);
		return true;
	}
	if (!(await applyGroupCallEvent(event, data, userId))) return false;

	const call = groupCallFromEvent(data);
	if (call !== null) onUpdated?.(call, event);

	return true;
}

// routeCallEvent hands a call event to the manager, if there is one.
function routeCallEvent(
	callManager: CallManager | undefined,
	event: string,
	data: unknown,
): void {
	if (callManager === undefined) return;

	handleCallEvent(callManager, event, data);
}

// isCallEvent reports whether an event belongs to the call domain.
function isCallEvent(event: string): boolean {
	return (
		event === "call_incoming" ||
		event === "call_accepted" ||
		event === "call_ended" ||
		event === "call_ice"
	);
}

// messageFromEvent normalizes the two shapes of a message event: older local
// servers and rolling upgrades wrap the message ("{ message }"), federation,
// bots and the current local path send it flat. A payload without id/chatId
// must not reach IndexedDB: put() would reject on the missing key and the
// event chain would swallow the error, leaving an open chat silently stale
// until the next sync.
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

// applyMessageEvent stores a new or edited message. Both event names share the
// payload normalization, so the branch lives outside the main SSE handler and
// keeps its complexity in check.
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
	// No explicit "sent": upsert without a status keeps a local queued/failed
	// row (with its pending file references) until the outbox finishes,
	// instead of flipping it to sent early.
	await messagesRepo.upsert(message);

	return true;
}

// chatFromEvent extracts the chat from an SSE payload. The membership events
// carry it wrapped ("{ chatId, userId, chat }"), the other chat events send
// the chat itself.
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

// upsertThreadMessage stores a thread message and keeps the thread's counter
// in step. MessageList renders links from threadsRepo only, so without the
// counter update a reply after the first one still shows 0 (or the stale
// count) until the next full getThreads.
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
	// The local lock hides message content: a notification with the text of
	// an unencrypted bot answer would bypass it.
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
	upsertNotification({
		id: "bot-callback-answer",
		message: text,
		color: answer.showAlert === true ? "red" : "teal",
	});
}

// userEvent applies the profile and presence updates of a member. Both
// events carry the user id under different keys and must reach every chat
// the member belongs to; returning false leaves the event to the rest of
// the handler. A rename of the active account also has to reach the stored
// account (the switcher reads it), otherwise a change made on another
// device stays invisible until a reload.
async function applyUserEvent(
	event: string,
	data: unknown,
	selfId: string | undefined,
	updateAccountUser: (user: {
		id: string;
		nick?: string;
		isAdmin?: boolean;
	}) => void,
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
		if (id === selfId) updateAccountUser({ id, isAdmin: isAdmin === true });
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
		// Only the own account row exists locally: updating it for another
		// member would re-render every account consumer for nothing.
		if (id === selfId) updateAccountUser({ id, nick: name });
		return true;
	}
	return false;
}

export function useSseEvents({
	token,
	userId,
	addTypingUser,
	clearTyping,
	onTokenExpiring,
	onTokenExpired,
	callManager,
	onGroupCallKey,
	onGroupCallUpdated,
}: UseSseEventsParams) {
	const tokenRef = useRef(token);
	const userIdRef = useRef(userId);
	// The own account row lives in the auth context; a rename made on another
	// device updates both the chats and that row.
	const { updateAccountUser } = useAuth();
	// The first "connected" belongs to the connection the login already
	// scheduled a sync for; every later one follows a silent EventSource
	// reconnect that delivered nothing, so the gap has to be caught up.
	const connectedRef = useRef(false);
	useEffect(() => {
		tokenRef.current = token;
		connectedRef.current = false;
	}, [token]);
	useEffect(() => {
		userIdRef.current = userId;
	}, [userId]);

	const handler = useCallback(
		// eslint-disable-next-line max-statements
		async (event: string, data: unknown) => {
			if (event === "connected") {
				if (connectedRef.current) {
					scheduleSync();
				} else {
					connectedRef.current = true;
				}
				return;
			}
			// Events that prove nothing about chat state but mean the client
			// may have a gap: "sse_closed" fires when the stream dies,
			// "resync" arrives when the hub dropped events for this
			// connection (see backend/sse: resync marker with a dropped
			// count). Either way, catch up through a full sync immediately.
			if (SYNC_CATCHUP_EVENTS.has(event)) {
				scheduleSync();
				return;
			}

			// A queued event of the previous account must not be written into
			// the new account's database: the repositories resolve getDB()
			// from the account active at the moment of the write.
			if (
				userIdRef.current !== undefined &&
				getActiveAccountKey() !== userIdRef.current
			) {
				return;
			}

			if (isCallEvent(event)) {
				routeCallEvent(callManager, event, data);
				return;
			}
			if (
				await handleGroupCallSse(
					event,
					data,
					userIdRef.current,
					onGroupCallKey,
					onGroupCallUpdated,
				)
			) {
				return;
			}
			if (event === "bot_callback_answer") {
				void showBotCallbackAnswer(data, userIdRef.current);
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
				await applyReactionsEvent(
					data as { messageId: string; reactions: ReactionSummary[] },
				);
				return;
			}
			if (event === "message_deleted") {
				const { chatId, messageId } = data as {
					chatId: string;
					messageId: string;
				};
				// Route by messageId in both stores like deltaApplier: the
				// chatId of a thread deletion is the real chat, not the
				// thread, so knownThreadIds routing could hit the wrong store.
				// Awaited in order so a preceding new_message lands first.
				await messagesRepo.applyDelete(chatId, messageId);
				const threadMessage = await threadMessagesRepo.getByIdAny(messageId);
				if (threadMessage !== undefined) {
					await threadMessagesRepo.applyDelete(
						threadMessage.threadId,
						messageId,
					);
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
				await applyReadEvent(data as { messageId: string; readerId: string });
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
					// The event is a broadcast: it carries no viewer, so its
					// unreadCount/pinnedAt must not replace the local ones.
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
			if (
				await applyUserEvent(event, data, userIdRef.current, updateAccountUser)
			)
				return;
			if (event === "typing") {
				const payload = data as TypingPayload;
				addTypingUser(payload);
				return;
			}
			if (event === "typing_stop") {
				const { chatId, userId } = data as {
					chatId: string;
					userId: string;
				};
				clearTyping(chatId, userId);
				return;
			}
			if (event === "token_expiring") {
				void onTokenExpiring(tokenRef.current);
				return;
			}
			if (event === "token_expired") {
				onTokenExpired();
				return;
			}
		},
		[
			addTypingUser,
			clearTyping,
			onTokenExpiring,
			onTokenExpired,
			callManager,
			updateAccountUser,
			onGroupCallKey,
			onGroupCallUpdated,
		],
	);

	useSse(token, handler);
}
