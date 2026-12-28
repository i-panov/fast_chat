import type { Chat } from "@fastchat/shared/types/api";
import { useState } from "react";
import type { GroupCallBus } from "../../../../app/hooks/call/groupCallBus.ts";
import { useMobileGroupCall } from "../../../../app/hooks/call/useMobileGroupCall.ts";
import { useChatComposerState } from "../../../../app/hooks/useChatComposerState.ts";
import { useChatMessages } from "../../../../app/hooks/useLiveData.ts";
import { useMobileMessageActions } from "../../../../app/hooks/useMobileMessageActions.ts";
import {
	useMarkLoadedAsRead,
	useMobileReadStatuses,
} from "../../../../app/hooks/useMobileReadStatuses.ts";
import { useMobileThreadOpener } from "../../../../app/hooks/useMobileThreadOpener.ts";
import type { MobilePlatform } from "../../../../platform/runtime.ts";
import { useMessageSelection } from "./useMessageSelection.ts";

export function useChatScreenState(params: {
	platform: MobilePlatform;
	chat: Chat;
	token: string;
	userId: string;
	userNick: string;
	onTyping?: (chatId: string, active: boolean) => void;
	groupCallBus: GroupCallBus;
}) {
	const { platform, chat, token, userId, userNick, onTyping, groupCallBus } =
		params;
	const { messages, loading, hasMore, loadingOlder, loadOlder } =
		useChatMessages({ platform, token, chatId: chat.id, userId });
	const actions = useMobileMessageActions({
		platform,
		token,
		userId,
		userNick,
		chatId: chat.id,
	});
	const { markVisibleAsRead } = useMobileReadStatuses({
		token,
		chatId: chat.id,
		userId,
	});
	useMarkLoadedAsRead(messages, userId, markVisibleAsRead);
	const composer = useChatComposerState({
		platform,
		actions,
		chatId: chat.id,
		onTyping,
	});
	const selection = useMessageSelection({
		chatId: chat.id,
		userId,
		onDelete: actions.remove,
		onError: composer.setError,
	});
	const { activeThread, threadsByParent, openThread, clearThread } =
		useMobileThreadOpener({
			platform,
			chatId: chat.id,
			token,
			onError: composer.setError,
		});
	const groupCall = useMobileGroupCall({
		token,
		chatId: chat.id,
		userId,
		memberIds: chat.members.map((member) => member.id),
		bus: groupCallBus,
	});
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const [groupCallMinimized, setGroupCallMinimized] = useState(false);
	const [pinsOpen, setPinsOpen] = useState(false);
	const [infoOpen, setInfoOpen] = useState(false);
	return {
		messages,
		loading,
		hasMore,
		loadingOlder,
		loadOlder,
		actions,
		composer,
		selection,
		activeThread,
		threadsByParent,
		openThread,
		clearThread,
		groupCall,
		selectedId,
		setSelectedId,
		settingsOpen,
		setSettingsOpen,
		groupCallMinimized,
		setGroupCallMinimized,
		pinsOpen,
		setPinsOpen,
		infoOpen,
		setInfoOpen,
	};
}
