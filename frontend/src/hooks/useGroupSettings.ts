import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	addChatMember,
	createChat,
	deleteChat,
	getChatInfo,
	removeChatMember,
	updateChat,
	uploadChatAvatar,
	uploadFile,
} from "../api.ts";
import { chatsRepo } from "../db/chatsRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { pendingBlobsRepo } from "../db/pendingBlobsRepo.ts";
import { rotateChannelKeyForChat } from "../e2ee/channelKeys.ts";
import { webCrypto } from "../platform/crypto.ts";
import {
	dropIntentsForChat,
	queueChatIntent,
} from "../sync/outbox/chatIntents.ts";
import { purgeSupersededChatOps } from "../sync/outbox/outboxChatOps.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { Chat, MemberInfo } from "../types/api.ts";
import { emitNotification } from "../utils/notify.ts";
import { useChannelCreate } from "./useChannelCreate.ts";

export interface UseGroupSettingsParams {
	token: string | undefined;
	userId: string | undefined;
	activeChatId: string | null;
	selectChat: (chatId: string | null) => void;
}

export interface UseGroupSettingsReturn {
	createGroupOpen: boolean;
	setCreateGroupOpen: (v: boolean) => void;
	handleCreateGroup: (name: string, memberIds: string[]) => Promise<void>;

	createChannelOpen: boolean;
	setCreateChannelOpen: (v: boolean) => void;
	handleCreateChannel: (input: {
		name: string;
		description: string;
		encryptionMode: "server" | "e2ee";
		username: string;
	}) => Promise<void>;

	groupSettingsChatId: string | null;
	groupSettings: Chat | null;
	openGroupSettings: (chatId: string) => Promise<void>;
	closeGroupSettings: () => void;

	handleRenameGroup: (name: string) => Promise<void>;
	handleAddGroupMember: (userId: string) => Promise<void>;
	handleRemoveGroupMember: (userId: string) => Promise<void>;
	handleDeleteGroup: () => Promise<void>;
	handleUploadGroupAvatar: (file: File) => Promise<void>;
}

const PENDING_INTENT_TOAST = "chat.pendingIntentQueued";

function isOffline(): boolean {
	return typeof navigator !== "undefined" && !navigator.onLine;
}

function nowIso(): string {
	return new Date().toISOString();
}

// resolveMemberInfo fills an optimistic roster entry from any chat that
// already knows the user. Offline the picker only yields an id; showing the
// raw id until the delta corrects it would be worse than reusing a known
// nick, and a match is near-certain (the member was picked from search).
async function resolveMemberInfo(userId: string): Promise<MemberInfo> {
	const chats = await chatsRepo.getAll();
	for (const chat of chats) {
		const known = chat.members.find((m) => m.id === userId);
		if (known !== undefined) return { ...known };
	}
	return { id: userId, nick: userId };
}

// queueRenameOffline applies the optimistic name and queues the op. The
// previous name lets the drain revert the row on a terminal refusal.
async function queueRenameOffline(chatId: string, name: string): Promise<void> {
	const local = await chatsRepo.getById(chatId);
	await chatsRepo.setName(chatId, name);
	await outboxRepo.enqueue({
		kind: "chatRename",
		opId: webCrypto.randomUUID(),
		chatId,
		name,
		previousName: local?.name,
		createdAt: nowIso(),
		attempts: 0,
	});
	scheduleSync();
}

// queueMemberChangeOffline applies the optimistic roster and queues the op.
// A redundant add (or a remove of an absent member) is kept: the server
// treats both as a success, so replay converges without a pre-check.
async function queueMemberChangeOffline(
	chatId: string,
	userId: string,
	add: boolean,
): Promise<void> {
	const local = await chatsRepo.getById(chatId);
	if (local !== undefined) {
		const next = add
			? local.members.some((m) => m.id === userId)
				? local.members
				: [...local.members, await resolveMemberInfo(userId)]
			: local.members.filter((m) => m.id !== userId);
		await chatsRepo.setMembers(chatId, next);
	}
	await outboxRepo.enqueue({
		kind: add ? "chatMemberAdd" : "chatMemberRemove",
		opId: webCrypto.randomUUID(),
		chatId,
		userId,
		createdAt: nowIso(),
		attempts: 0,
	});
	scheduleSync();
}

// queueDeleteOffline records the delete behind delete-wins coalescing: any
// queued rename/member/pin of the chat (or a staged avatar) must not replay
// onto a chat about to disappear.
async function queueDeleteOffline(chatId: string): Promise<void> {
	await purgeSupersededChatOps(chatId);
	await dropIntentsForChat(chatId);
	await outboxRepo.enqueue({
		kind: "chatDelete",
		opId: webCrypto.randomUUID(),
		chatId,
		createdAt: nowIso(),
		attempts: 0,
	});
	scheduleSync();
}

// createGroupOrQueue runs the online create or stores the honest-UX intent.
// createChat is honest-UX: the server mints the id, so there is no local
// key to reconcile an outbox op against. Offline the intent waits in
// metaRepo and replays on the next online tick.
async function createGroupOrQueue(
	token: string,
	name: string,
	memberIds: string[],
): Promise<{ chat: Chat } | { queued: true }> {
	if (isOffline()) {
		await queueChatIntent({
			kind: "createGroup",
			name,
			memberIds,
			createdAt: nowIso(),
		});
		return { queued: true };
	}
	const { chat } = await createChat(token, {
		type: "group",
		name,
		memberIds,
	});
	await chatsRepo.upsert(chat);
	return { chat };
}

// uploadAvatarOrStage attaches the avatar online or stages the blob behind
// an intent offline. The file must reach the server before it can be
// attached, so offline the blob waits and replays on the next online tick.
async function uploadAvatarOrStage(
	token: string,
	chatId: string,
	file: File,
): Promise<{ chat: Chat } | { queued: true }> {
	if (isOffline()) {
		await stageAvatarOffline(chatId, file);
		return { queued: true };
	}
	const { file: uploaded } = await uploadFile(token, file);
	const { chat } = await uploadChatAvatar(token, chatId, uploaded.id);
	return { chat };
}
async function stageAvatarOffline(chatId: string, file: File): Promise<void> {
	const blobId = webCrypto.randomUUID();
	// Intent first: the orphan sweep snapshots pending blob keys before it
	// reads pendingChatIntents, so an intent written before its blob is always
	// visible when the blob key appears in that snapshot.
	await queueChatIntent({
		kind: "avatar",
		chatId,
		blobId,
		fileName: file.name,
		mimeType: file.type,
		createdAt: nowIso(),
	});
	await pendingBlobsRepo.put({
		id: blobId,
		blob: file,
		name: file.name,
		mimeType: file.type,
		size: file.size,
	});
	scheduleSync();
}

// closeAndDeselect closes the settings panel and clears the selection when
// it pointed at the left/deleted chat. Shared by the offline and online
// leave/delete paths.
function closeAndDeselect(
	chatId: string,
	activeChatId: string | null,
	selectChat: (chatId: string | null) => void,
	closeGroupSettings: () => void,
): void {
	closeGroupSettings();
	if (activeChatId === chatId) {
		selectChat(null);
	}
}

// eslint-disable-next-line max-lines-per-function -- the hook composes group settings and channel key rotation; splitting it would scatter the settings state.
export function useGroupSettings({
	token,
	userId,
	activeChatId,
	selectChat,
}: UseGroupSettingsParams): UseGroupSettingsReturn {
	const { t } = useTranslation();
	const [createGroupOpen, setCreateGroupOpen] = useState(false);
	const { createChannelOpen, setCreateChannelOpen, handleCreateChannel } =
		useChannelCreate({ token, selectChat });

	const [groupSettingsChatId, setGroupSettingsChatId] = useState<string | null>(
		null,
	);
	const [groupSettings, setGroupSettings] = useState<Chat | null>(null);
	// Every open bumps the sequence: a slow getChatInfo for group A must not
	// overwrite group B, otherwise the mutations (which target the displayed
	// chat id) could rename or delete the wrong group.
	const openSeqRef = useRef(0);

	const handleCreateGroup = useCallback(
		async (name: string, memberIds: string[]) => {
			if (!token) return;
			const result = await createGroupOrQueue(token, name, memberIds);
			if ("queued" in result) {
				emitNotification(t(PENDING_INTENT_TOAST));
				setCreateGroupOpen(false);
				return;
			}
			setCreateGroupOpen(false);
			selectChat(result.chat.id);
		},
		[token, selectChat, t],
	);

	const openGroupSettings = useCallback(
		async (chatId: string) => {
			if (!token) return;
			const seq = ++openSeqRef.current;
			setGroupSettingsChatId(chatId);
			// Show the new group's skeleton, not the previous group's data.
			setGroupSettings(null);
			try {
				const { chat } = await getChatInfo(token, chatId);
				if (openSeqRef.current !== seq) return;
				setGroupSettings(chat);
				await chatsRepo.upsert(chat);
			} catch {
				if (openSeqRef.current !== seq) return;
				setGroupSettingsChatId(null);
				// Drop the previous chat's settings so a failed open never
				// shows stale data for another group.
				setGroupSettings(null);
			}
		},
		[token],
	);

	const closeGroupSettings = useCallback(() => {
		// Invalidate in-flight open/mutation responses.
		openSeqRef.current++;
		setGroupSettingsChatId(null);
		setGroupSettings(null);
	}, []);

	const handleRenameGroup = useCallback(
		async (name: string) => {
			if (!token || !groupSettingsChatId) return;
			const seq = openSeqRef.current;
			const chatId = groupSettingsChatId;
			if (isOffline()) {
				await queueRenameOffline(chatId, name);
				if (openSeqRef.current !== seq) return;
				setGroupSettings((prev) => (prev === null ? prev : { ...prev, name }));
				return;
			}
			const { chat } = await updateChat(token, chatId, { name });
			if (openSeqRef.current !== seq) return;
			setGroupSettings(chat);
			await chatsRepo.upsert(chat);
		},
		[token, groupSettingsChatId],
	);

	const handleAddGroupMember = useCallback(
		async (userIdToAdd: string) => {
			if (!token || !groupSettingsChatId) return;
			const seq = openSeqRef.current;
			const chatId = groupSettingsChatId;
			if (isOffline()) {
				await queueMemberChangeOffline(chatId, userIdToAdd, true);
				if (openSeqRef.current !== seq) return;
				const local = await chatsRepo.getById(chatId);
				if (local !== undefined) {
					setGroupSettings((prev) =>
						prev === null ? prev : { ...prev, members: local.members },
					);
				}
				return;
			}
			const { chat } = await addChatMember(token, chatId, userIdToAdd);
			if (openSeqRef.current !== seq) return;
			setGroupSettings(chat);
			await chatsRepo.upsert(chat);
			if (userId !== undefined) {
				await rotateChannelKeyForChat(token, chat, userId);
			}
		},
		[token, groupSettingsChatId, userId],
	);

	const handleRemoveGroupMember = useCallback(
		async (userIdToRemove: string) => {
			if (!token || !groupSettingsChatId) return;
			const seq = openSeqRef.current;
			const chatId = groupSettingsChatId;
			if (isOffline()) {
				await queueMemberChangeOffline(chatId, userIdToRemove, false);
				if (openSeqRef.current !== seq) return;
				const local = await chatsRepo.getById(chatId);
				if (local !== undefined) {
					setGroupSettings((prev) =>
						prev === null ? prev : { ...prev, members: local.members },
					);
				}
				if (userIdToRemove === userId) {
					closeAndDeselect(
						chatId,
						activeChatId,
						selectChat,
						closeGroupSettings,
					);
				}
				return;
			}
			const { chat } = await removeChatMember(token, chatId, userIdToRemove);
			if (openSeqRef.current !== seq) return;
			if (userIdToRemove === userId) {
				// The server view no longer contains the current user. Writing
				// it back would resurrect a group the user just left (for
				// example after an SSE chat_deleted), so drop it locally and
				// let sync clean the rest.
				await chatsRepo.remove(chatId);
				scheduleSync();
				if (openSeqRef.current !== seq) return;
				closeAndDeselect(chatId, activeChatId, selectChat, closeGroupSettings);
				return;
			}
			setGroupSettings(chat);
			await chatsRepo.upsert(chat);
			if (userId !== undefined) {
				await rotateChannelKeyForChat(token, chat, userId);
			}
		},
		[
			token,
			groupSettingsChatId,
			userId,
			closeGroupSettings,
			activeChatId,
			selectChat,
		],
	);

	const handleDeleteGroup = useCallback(async () => {
		if (!token || !groupSettingsChatId) return;
		const seq = openSeqRef.current;
		const chatId = groupSettingsChatId;
		if (isOffline()) {
			await queueDeleteOffline(chatId);
			emitNotification(t(PENDING_INTENT_TOAST));
			if (openSeqRef.current !== seq) return;
			closeAndDeselect(chatId, activeChatId, selectChat, closeGroupSettings);
			return;
		}
		await deleteChat(token, chatId);
		scheduleSync();
		if (openSeqRef.current !== seq) return;
		closeAndDeselect(chatId, activeChatId, selectChat, closeGroupSettings);
	}, [
		token,
		groupSettingsChatId,
		activeChatId,
		selectChat,
		closeGroupSettings,
		t,
	]);

	const handleUploadGroupAvatar = useCallback(
		async (file: File) => {
			if (!token || !groupSettingsChatId) return;
			const seq = openSeqRef.current;
			const result = await uploadAvatarOrStage(
				token,
				groupSettingsChatId,
				file,
			);
			if ("queued" in result) {
				emitNotification(t(PENDING_INTENT_TOAST));
				return;
			}
			if (openSeqRef.current !== seq) return;
			setGroupSettings(result.chat);
			await chatsRepo.upsert(result.chat);
		},
		[token, groupSettingsChatId, t],
	);

	return {
		createGroupOpen,
		setCreateGroupOpen,
		handleCreateGroup,
		createChannelOpen,
		setCreateChannelOpen,
		handleCreateChannel,
		groupSettingsChatId,
		groupSettings,
		openGroupSettings,
		closeGroupSettings,
		handleRenameGroup,
		handleAddGroupMember,
		handleRemoveGroupMember,
		handleDeleteGroup,
		handleUploadGroupAvatar,
	};
}
