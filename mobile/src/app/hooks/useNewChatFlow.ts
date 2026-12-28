import { ApiError, createChat } from "@fastchat/shared/api";
import {
	createGroupOrQueue,
	PENDING_INTENT_TOAST,
} from "@fastchat/shared/chat/groupSettingsActions";
import { rotateChannelKeyForChat } from "@fastchat/shared/e2ee/channelKeys";
import { queueChatIntent } from "@fastchat/shared/sync/outbox/chatIntents";
import { scheduleSync } from "@fastchat/shared/sync/syncEngine";
import type { Chat, User } from "@fastchat/shared/types/api";
import { useState } from "react";
import { translate } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { validateGroupName } from "../formValidation.ts";
import { useUserSearch } from "./useUserSearch.ts";

export type NewChatMode = "private" | "group" | "channel";

export interface ChannelDraft {
	name: string;
	description: string;
	handle: string;
	mode: "server" | "e2ee";
}

function errorMessage(error: unknown): string {
	if (error instanceof ApiError && error.status === 409) {
		return translate("Handle is already taken");
	}
	if (error instanceof Error) return error.message;
	return translate("Could not start chat");
}

export function useNewChatFlow(params: {
	platform: MobilePlatform;
	token: string;
	userId: string;
	onOpenChat: (chat: Chat) => void;
}) {
	const { platform, token, userId, onOpenChat } = params;
	const [mode, setModeState] = useState<NewChatMode>("private");
	const [query, setQuery] = useState("");
	const [groupName, setGroupNameState] = useState("");
	const [picked, setPicked] = useState<User[]>([]);
	const [channel, setChannel] = useState<ChannelDraft>({
		name: "",
		description: "",
		handle: "",
		mode: "server",
	});
	const [busyKey, setBusyKey] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const { users, status } = useUserSearch({
		token,
		query: mode === "channel" ? "" : query,
		excludeUserId: userId,
	});
	const visibleUsers =
		mode === "group"
			? users.filter(
					(user) =>
						user.isBot !== true && !picked.some((item) => item.id === user.id),
				)
			: users;

	function setMode(next: NewChatMode): void {
		setModeState(next);
		setError(null);
		setNotice(null);
	}

	async function startPrivateChat(user: User): Promise<void> {
		if (busyKey !== null) return;
		setBusyKey(user.id);
		setError(null);
		setNotice(null);
		try {
			if (!platform.network.isOnline()) {
				await queueChatIntent({
					kind: "createPrivate",
					withUserId: user.id,
					withUserIsBot: user.isBot === true,
					createdAt: new Date().toISOString(),
				});
				setNotice(translate("Chat will be created when you are back online."));
				scheduleSync();
				return;
			}
			const { chat } = await createChat(token, {
				type: "private",
				withUserId: user.id,
				withUserIsBot: user.isBot === true,
			});
			await platform.storage.chats.upsert(chat);
			onOpenChat(chat);
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setBusyKey(null);
		}
	}

	async function createGroup(): Promise<void> {
		if (busyKey !== null) return;
		const validationError = validateGroupName(groupName);
		if (validationError !== null) {
			setError(validationError);
			return;
		}
		if (picked.length === 0) {
			setError(translate("Pick at least one member"));
			return;
		}
		setBusyKey("create-group");
		setError(null);
		setNotice(null);
		try {
			const result = await createGroupOrQueue(
				token,
				groupName.trim(),
				picked.map((user) => user.id),
			);
			if ("queued" in result) {
				setNotice(translate(PENDING_INTENT_TOAST));
				setPicked([]);
				setGroupNameState("");
				return;
			}
			onOpenChat(result.chat);
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setBusyKey(null);
		}
	}

	async function createChannel(): Promise<void> {
		if (busyKey !== null) return;
		const name = channel.name.trim();
		if (name === "") {
			setError(translate("Channel name is required"));
			return;
		}
		if (!platform.network.isOnline()) {
			setError(translate("Creating a channel requires a connection"));
			return;
		}
		setBusyKey("create-channel");
		setError(null);
		setNotice(null);
		try {
			const { chat } = await createChat(token, {
				type: "channel",
				name,
				description: channel.description.trim(),
				encryptionMode: channel.mode,
				username:
					channel.mode === "server" ? channel.handle.trim().toLowerCase() : "",
			});
			await platform.storage.chats.upsert(chat);
			await rotateChannelKeyForChat(token, chat, chat.ownerId);
			onOpenChat(chat);
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setBusyKey(null);
		}
	}

	function selectUser(user: User): void {
		if (mode === "private") {
			void startPrivateChat(user);
			return;
		}
		setPicked((current) => [...current, user]);
		setQuery("");
	}

	return {
		mode,
		setMode,
		query,
		setQuery,
		groupName,
		setGroupName: setGroupNameState,
		picked,
		setPicked,
		channel,
		setChannel,
		busyKey,
		error,
		notice,
		status,
		visibleUsers,
		createGroup,
		createChannel,
		selectUser,
	};
}
