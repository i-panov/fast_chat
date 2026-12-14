import { useCallback, useState } from "react";
import { createChat } from "../api.ts";
import { chatsRepo } from "../db/chatsRepo.ts";
import { rotateChannelKeyForChat } from "../e2ee/channelKeys.ts";

export interface ChannelCreateInput {
	name: string;
	description: string;
	encryptionMode: "server" | "e2ee";
	username: string;
}

export interface UseChannelCreateReturn {
	createChannelOpen: boolean;
	setCreateChannelOpen: (v: boolean) => void;
	handleCreateChannel: (input: ChannelCreateInput) => Promise<void>;
}

// useChannelCreate owns the "new channel" dialog. Creation is online-only:
// the server mints the id and validates the handle, so there is nothing to
// queue for the next online tick (unlike a group, whose local member list
// could be assembled offline).
export function useChannelCreate({
	token,
	selectChat,
}: {
	token: string | undefined;
	selectChat: (chatId: string | null) => void;
}): UseChannelCreateReturn {
	const [createChannelOpen, setCreateChannelOpen] = useState(false);

	const handleCreateChannel = useCallback(
		async (input: ChannelCreateInput) => {
			if (!token) return;
			const { chat } = await createChat(token, {
				type: "channel",
				name: input.name,
				description: input.description,
				encryptionMode: input.encryptionMode,
				username: input.username,
			});
			await chatsRepo.upsert(chat);
			await rotateChannelKeyForChat(token, chat, chat.ownerId);
			setCreateChannelOpen(false);
			selectChat(chat.id);
		},
		[token, selectChat],
	);

	return { createChannelOpen, setCreateChannelOpen, handleCreateChannel };
}
