import { Paper, Stack } from "@mantine/core";
import type { Chat } from "../../types/api.ts";
import type { ChatPageState } from "../../types/chat.ts";
import { PANEL_BACKGROUND, PANEL_BORDER } from "../call/callPanelStyles.ts";
import { VersionFooter } from "../VersionFooter.tsx";
import { ChatList } from "./ChatList.tsx";
import { SearchBox } from "./SearchBox.tsx";

export function ChatSidebar({
	s,
	userId,
	fullWidth = false,
	onDeleteChat,
	onSelectChat,
}: {
	s: ChatPageState;
	userId: string;
	fullWidth?: boolean;
	onDeleteChat?: (chat: Chat) => void;
	onSelectChat: (chatId: string) => void;
}) {
	return (
		<Paper
			component="aside"
			style={{
				width: fullWidth ? "100%" : "300px",
				minWidth: fullWidth ? 0 : "300px",
				flex: fullWidth ? 1 : undefined,
				minHeight: 0,
				overflow: "hidden",
				borderRadius: 0,
				borderRight: PANEL_BORDER,
				background: PANEL_BACKGROUND,
			}}
		>
			<Stack h="100%" gap={0} style={{ minHeight: 0 }}>
				<SearchBox
					query={s.searchQuery}
					results={s.searchResults}
					showResults={s.showSearchResults}
					onQueryChange={s.handleSearchChange}
					onSelectUser={s.selectPendingChat}
					onCreateGroup={() => s.setCreateGroupOpen(true)}
					onCreateChannel={() => s.setCreateChannelOpen(true)}
				/>
				<ChatList
					chats={s.chats}
					activeChatId={s.activeChatId}
					userId={userId}
					onSelectChat={onSelectChat}
					onDeleteChat={onDeleteChat}
				/>
				<VersionFooter />
			</Stack>
		</Paper>
	);
}
