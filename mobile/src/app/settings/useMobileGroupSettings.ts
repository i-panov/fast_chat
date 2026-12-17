import {
	addChatMember,
	deleteChat,
	getChatInfo,
	removeChatMember,
	updateChat,
	uploadChatAvatar,
	uploadFile,
} from "@fastchat/shared/api";
import {
	isOffline,
	PENDING_INTENT_TOAST,
	queueDeleteOffline,
	queueMemberChangeOffline,
	queueRenameOffline,
} from "@fastchat/shared/chat/groupSettingsActions";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import type { Chat } from "@fastchat/shared/types/api";
import { stripMeta } from "@fastchat/shared/utils/helpers";
import { useCallback, useEffect, useState } from "react";
import { translate } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { pickImageFile } from "../pickImage.ts";

function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	return translate("Request failed");
}

export function useMobileGroupSettings(params: {
	platform: MobilePlatform;
	chat: Chat;
	token: string;
	userId: string;
	onRemoved: () => void;
	onChatUpdated?: (chat: Chat) => void;
}) {
	const { platform, chat, token, userId, onRemoved, onChatUpdated } = params;
	const chatId = chat.id;
	const [chatData, setChatData] = useState<Chat>(chat);
	const [nameDraft, setNameDraft] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		void getChatInfo(token, chatId)
			.then(async ({ chat: fresh }) => {
				if (!alive) return;
				setChatData(fresh);
				onChatUpdated?.(fresh);
				await platform.storage.chats.upsert(fresh);
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [chatId, onChatUpdated, platform.storage.chats, token]);

	const applyChat = useCallback(
		async (fresh: Chat): Promise<void> => {
			setChatData(fresh);
			onChatUpdated?.(fresh);
			await platform.storage.chats.upsert(fresh);
		},
		[onChatUpdated, platform.storage.chats],
	);

	const reloadLocal = useCallback(async (): Promise<Chat | null> => {
		const stored = await platform.storage.chats.getById(chatId);
		return stored === undefined ? null : stripMeta(stored);
	}, [chatId, platform.storage.chats]);

	const run = useCallback(
		async (key: string, action: () => Promise<void>): Promise<void> => {
			setBusy(key);
			setError(null);
			setNotice(null);
			try {
				await action();
			} catch (err) {
				setError(errorMessage(err));
			} finally {
				setBusy(null);
			}
		},
		[],
	);

	const rename = useCallback(
		async (name: string): Promise<void> => {
			await run("rename", async () => {
				if (isOffline()) {
					await queueRenameOffline(chatId, name);
					const local = await reloadLocal();
					if (local !== null) await applyChat(local);
					else setChatData((prev) => ({ ...prev, name }));
					setNameDraft(null);
					setNotice(translate("Rename queued"));
					return;
				}
				const { chat: updated } = await updateChat(token, chatId, { name });
				await applyChat(updated);
				setNameDraft(null);
				setNotice(translate("Group renamed"));
			});
		},
		[applyChat, chatId, reloadLocal, run, token],
	);

	const addMember = useCallback(
		async (memberId: string): Promise<void> => {
			await run(`add:${memberId}`, async () => {
				if (isOffline()) {
					await queueMemberChangeOffline(chatId, memberId, true);
					const local = await reloadLocal();
					if (local !== null) await applyChat(local);
					setNotice(translate("Member add queued"));
					return;
				}
				const { chat: updated } = await addChatMember(token, chatId, memberId);
				await applyChat(updated);
			});
		},
		[applyChat, chatId, reloadLocal, run, token],
	);

	const removeMember = useCallback(
		async (memberId: string): Promise<void> => {
			const leavingSelf = memberId === userId;
			await run(`remove:${memberId}`, async () => {
				if (isOffline()) {
					await queueMemberChangeOffline(chatId, memberId, false);
					if (leavingSelf) {
						await platform.storage.chats.remove(chatId);
						onRemoved();
						return;
					}
					const local = await reloadLocal();
					if (local !== null) await applyChat(local);
					setNotice(translate("Member removal queued"));
					return;
				}
				if (leavingSelf) {
					await removeChatMember(token, chatId, memberId);
					await platform.storage.chats.remove(chatId);
					scheduleSync();
					onRemoved();
					return;
				}
				const { chat: updated } = await removeChatMember(
					token,
					chatId,
					memberId,
				);
				await applyChat(updated);
			});
		},
		[
			applyChat,
			chatId,
			onRemoved,
			platform.storage.chats,
			reloadLocal,
			run,
			token,
			userId,
		],
	);

	const uploadAvatar = useCallback(async (): Promise<void> => {
		await run("avatar", async () => {
			if (!platform.network.isOnline()) {
				throw new Error(translate("Uploading an avatar requires a connection"));
			}
			const file = await pickImageFile(platform);
			if (file === null) return;
			const uploaded = await uploadFile(token, file);
			const { chat: updated } = await uploadChatAvatar(
				token,
				chatId,
				uploaded.file.id,
			);
			await applyChat(updated);
		});
	}, [applyChat, chatId, platform, run, token]);

	const deleteGroup = useCallback(async (): Promise<void> => {
		await run("delete", async () => {
			if (isOffline()) {
				await queueDeleteOffline(chatId);
				setNotice(translate(PENDING_INTENT_TOAST));
				onRemoved();
				return;
			}
			await deleteChat(token, chatId);
			await platform.storage.chats.remove(chatId);
			scheduleSync();
			onRemoved();
		});
	}, [chatId, onRemoved, platform.storage.chats, run, token]);

	return {
		chatData,
		nameDraft,
		setNameDraft,
		busy,
		error,
		notice,
		rename,
		addMember,
		removeMember,
		uploadAvatar,
		deleteGroup,
	};
}
