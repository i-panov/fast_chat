import {
	addChatMember,
	createInvite,
	deleteChat,
	getChatInfo,
	listInvites,
	removeChatMember,
	revokeInvite,
	setMemberRole,
	updateChat,
	uploadChatAvatar,
	uploadFile,
} from "@fastchat/shared/api";
import { rotateChannelKeyForChat } from "@fastchat/shared/e2ee/channelKeys";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import type { Chat, ChatInvite } from "@fastchat/shared/types/api";
import { useCallback, useEffect, useState } from "react";
import { translate } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { pickImageFile } from "../pickImage.ts";

function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	return translate("Request failed");
}

function useChannelInvites(
	token: string,
	chatId: string,
	canManage: boolean,
): [ChatInvite[], (updater: (current: ChatInvite[]) => ChatInvite[]) => void] {
	const [invites, setInvites] = useState<ChatInvite[]>([]);
	useEffect(() => {
		if (!canManage) {
			setInvites([]);
			return;
		}
		let cancelled = false;
		void listInvites(token, chatId)
			.then((result) => {
				if (!cancelled) {
					setInvites(
						result.invites.filter((invite) => invite.revokedAt == null),
					);
				}
			})
			.catch(() => {
				if (!cancelled) setInvites([]);
			});
		return () => {
			cancelled = true;
		};
	}, [canManage, chatId, token]);
	return [invites, setInvites];
}

export function useMobileChannelSettings(params: {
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
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const canManage =
		chatData.ownerId === userId ||
		chatData.myRole === "owner" ||
		chatData.myRole === "admin";
	const [invites, setInvites] = useChannelInvites(token, chatId, canManage);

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

	const applyChat = useCallback(
		async (fresh: Chat): Promise<void> => {
			setChatData(fresh);
			onChatUpdated?.(fresh);
			await platform.storage.chats.upsert(fresh);
		},
		[onChatUpdated, platform.storage.chats],
	);

	const saveProfile = useCallback(
		async (input: {
			name: string;
			description: string;
			handle: string;
		}): Promise<void> => {
			await run("profile", async () => {
				if (!platform.network.isOnline()) {
					throw new Error(
						translate("Saving channel settings requires a connection"),
					);
				}
				const { chat: fresh } = await updateChat(token, chatId, {
					...(input.name.trim() !== "" ? { name: input.name.trim() } : {}),
					description: input.description.trim(),
					...(chatData.encryptionMode === "server"
						? { username: input.handle.trim().toLowerCase() }
						: {}),
				});
				await applyChat(fresh);
				setNotice(translate("Channel saved"));
			});
		},
		[applyChat, chatData.encryptionMode, chatId, platform.network, run, token],
	);

	const addMember = useCallback(
		async (memberId: string): Promise<void> => {
			await run(`add:${memberId}`, async () => {
				const { chat: fresh } = await addChatMember(token, chatId, memberId);
				await applyChat(fresh);
				await rotateChannelKeyForChat(token, fresh, userId);
			});
		},
		[applyChat, chatId, run, token, userId],
	);

	const toggleRole = useCallback(
		async (memberId: string, promote: boolean): Promise<void> => {
			await run(`role:${memberId}`, async () => {
				const { chat: fresh } = await setMemberRole(
					token,
					chatId,
					memberId,
					promote ? "admin" : "subscriber",
				);
				await applyChat(fresh);
				await rotateChannelKeyForChat(token, fresh, userId);
			});
		},
		[applyChat, chatId, run, token, userId],
	);

	const removeMember = useCallback(
		async (memberId: string): Promise<void> => {
			const leavingSelf = memberId === userId;
			await run(`remove:${memberId}`, async () => {
				const { chat: fresh } = await removeChatMember(token, chatId, memberId);
				if (leavingSelf) {
					await platform.storage.chats.remove(chatId);
					scheduleSync();
					onRemoved();
					return;
				}
				await applyChat(fresh);
				await rotateChannelKeyForChat(token, fresh, userId);
			});
		},
		[applyChat, chatId, onRemoved, platform.storage.chats, run, token, userId],
	);

	const deleteChannel = useCallback(async (): Promise<void> => {
		await run("delete", async () => {
			await deleteChat(token, chatId);
			await platform.storage.chats.remove(chatId);
			scheduleSync();
			onRemoved();
		});
	}, [chatId, onRemoved, platform.storage.chats, run, token]);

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

	const createInviteLink = useCallback(async (): Promise<void> => {
		await run("invite:create", async () => {
			const result = await createInvite(token, chatId, {});
			setInvites((current) => [result.invite, ...current]);
		});
	}, [chatId, run, setInvites, token]);

	const revokeInviteLink = useCallback(
		async (inviteToken: string): Promise<void> => {
			await run(`invite:revoke:${inviteToken}`, async () => {
				await revokeInvite(token, chatId, inviteToken);
				setInvites((current) =>
					current.filter((invite) => invite.token !== inviteToken),
				);
			});
		},
		[chatId, run, setInvites, token],
	);

	return {
		chatData,
		invites,
		busy,
		error,
		notice,
		canManage,
		saveProfile,
		addMember,
		toggleRole,
		removeMember,
		uploadAvatar,
		deleteChannel,
		createInviteLink,
		revokeInviteLink,
	};
}
