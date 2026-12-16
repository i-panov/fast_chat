import {
	closeAndDeselect,
	createGroupOrQueue,
	isOffline,
	PENDING_INTENT_TOAST,
	queueDeleteOffline,
	queueMemberChangeOffline,
	queueRenameOffline,
	uploadAvatarOrStage,
} from "@fastchat/shared/chat/groupSettingsActions";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	addChatMember,
	deleteChat,
	getChatInfo,
	removeChatMember,
	updateChat,
} from "../api.ts";
import { chatsRepo } from "../db/chatsRepo.ts";
import { rotateChannelKeyForChat } from "../e2ee/channelKeys.ts";
import type { Chat } from "../types/api.ts";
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
