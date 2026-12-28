import type { Chat } from "@fastchat/shared/types/api";
import { chatTitleWithAliases } from "@fastchat/shared/utils/aliases";
import { useContactAliases } from "../../../app/settings/useContactAliases.ts";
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
	groupCall: ReturnType<typeof useMobileClient>["groupCall"];
	online: boolean;
	typingUsers: ReturnType<typeof useMobileClient>["typingUsers"];
	handleTyping: ReturnType<typeof useMobileClient>["handleTyping"];
	onBack: () => void;
	onChatUpdated: (chat: Chat) => void;
	onRestoreGroupCall?: () => void;
	incomingSnoozed: boolean;
	onRestoreIncoming: () => void;
	groupJoinChatId: string | null;
	onGroupJoinDone: () => void;
	focusMessage: { chatId: string; messageId: string } | null;
	onFocusConsumed: () => void;
}) {
	const { account, chat } = props;
	const { aliases } = useContactAliases(account.token);
	return (
		<ChatScreen
			platform={props.platform}
			chat={chat}
			title={chatTitleWithAliases(chat, account.user.id, aliases)}
			token={account.token}
			userId={account.user.id}
			userNick={account.user.nick}
			onBack={props.onBack}
			onChatUpdated={props.onChatUpdated}
			typingUsers={props.typingUsers}
			onTyping={props.handleTyping}
			online={props.online}
			call={props.call}
			groupCall={props.groupCall}
			groupJoinRequest={props.groupJoinChatId}
			onGroupJoinRequestDone={props.onGroupJoinDone}
			focusMessageId={
				props.focusMessage?.chatId === chat.id
					? props.focusMessage.messageId
					: null
			}
			onFocusConsumed={props.onFocusConsumed}
			onRestoreGroupCall={props.onRestoreGroupCall}
			incomingSnoozed={props.incomingSnoozed}
			onRestoreIncoming={props.onRestoreIncoming}
		/>
	);
}
