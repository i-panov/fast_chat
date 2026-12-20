import type { Chat } from "@fastchat/shared/types/api";
import { chatTitle } from "@fastchat/shared/utils/chat";
import type { useMobileClient } from "../../../app/useMobileClient.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import { ChatScreen } from "../ChatScreen.tsx";

export function MobileChatScreen(props: {
	platform: MobilePlatform;
	chat: Chat;
	account: NonNullable<
		ReturnType<typeof useMobileClient>["snapshot"]["activeAccount"]
	>;
	call: ReturnType<typeof useMobileClient>["call"];
	groupCallBus: ReturnType<typeof useMobileClient>["groupCallBus"];
	typingUsers: ReturnType<typeof useMobileClient>["typingUsers"];
	handleTyping: ReturnType<typeof useMobileClient>["handleTyping"];
	onBack: () => void;
	onChatUpdated: (chat: Chat) => void;
	callMinimized: boolean;
	onRestoreCall: () => void;
	incomingSnoozed: boolean;
	onRestoreIncoming: () => void;
	groupJoinChatId: string | null;
	onGroupJoinDone: () => void;
	focusMessage: { chatId: string; messageId: string } | null;
	onFocusConsumed: () => void;
}) {
	const { account, chat } = props;
	return (
		<ChatScreen
			platform={props.platform}
			chat={chat}
			title={chatTitle(chat, account.user.id)}
			token={account.token}
			userId={account.user.id}
			userNick={account.user.nick}
			onBack={props.onBack}
			onChatUpdated={props.onChatUpdated}
			typingUsers={props.typingUsers}
			onTyping={props.handleTyping}
			call={props.call}
			groupCallBus={props.groupCallBus}
			groupJoinRequest={props.groupJoinChatId}
			onGroupJoinRequestDone={props.onGroupJoinDone}
			focusMessageId={
				props.focusMessage?.chatId === chat.id
					? props.focusMessage.messageId
					: null
			}
			onFocusConsumed={props.onFocusConsumed}
			callMinimized={props.callMinimized}
			onRestoreCall={props.onRestoreCall}
			incomingSnoozed={props.incomingSnoozed}
			onRestoreIncoming={props.onRestoreIncoming}
		/>
	);
}
