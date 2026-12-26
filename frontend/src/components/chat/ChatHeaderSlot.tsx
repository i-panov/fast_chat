import { chatTitleWithAliases } from "@fastchat/shared/utils/aliases";
import { ActionIcon } from "@mantine/core";
import { CheckSquare, Phone } from "lucide-react";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import { callAvailability } from "../../calls/callAvailability.ts";
import { groupCallAvailability } from "../../calls/groupCallAvailability.ts";
import { useContactAliases } from "../../hooks/useContactAliases.ts";
import { useNetworkStatus } from "../../hooks/useNetworkStatus.ts";
import type { MemberInfo } from "../../types/api.ts";
import type { ChatPageState } from "../../types/chat.ts";
import { CallButton } from "./CallButton.tsx";
import { ChatHeader, type ChatIdentity } from "./ChatHeader.tsx";

function HeaderCallButton({
	s,
	userId,
	isGroup,
	isBotChat,
	peer,
	directBusy,
	supported,
	onRequestDirectCall,
	onRequestGroupJoin,
}: {
	s: ChatPageState;
	userId: string;
	isGroup: boolean;
	isBotChat: boolean;
	peer: MemberInfo | undefined;
	directBusy: boolean;
	supported: boolean;
	onRequestDirectCall: (chatId: string) => void;
	onRequestGroupJoin: () => void;
}) {
	const { t } = useTranslation();
	const isOnline = useNetworkStatus();
	if (isBotChat) return null;

	if (!isGroup) {
		return (
			<CallButton
				peer={peer}
				localUserId={userId}
				disabled={directBusy || !isOnline}
				label={isOnline ? undefined : t("call.offlineUnavailable")}
				onCall={() => {
					if (s.activeChatId !== null) {
						onRequestDirectCall(s.activeChatId);
					}
				}}
			/>
		);
	}

	const { available, active, reason } = groupCallAvailability(
		s.activeChat,
		s.config?.livekitEnabled === true,
	);
	const disabled =
		!supported || !available || s.groupCall === undefined || !isOnline;
	// A nested ternary hides which of the four states wins; the order is
	// deliberate — offline beats everything, then support, then availability.
	let label: string;
	if (!isOnline) {
		label = t("call.offlineUnavailable");
	} else if (!supported) {
		label = t("call.error.e2eeUnsupported");
	} else if (available) {
		label = t("call.join");
	} else {
		label =
			reason === "bot"
				? t("call.error.botMember")
				: t("call.error.livekitDown");
	}

	return (
		<ActionIcon
			variant="subtle"
			color={active ? "green" : "gray"}
			size="lg"
			disabled={disabled}
			aria-label={label}
			title={label}
			onClick={onRequestGroupJoin}
		>
			<Phone size={18} />
		</ActionIcon>
	);
}

// chatHeaderIdentity builds the identity popover of a direct chat. A group
// has the member list instead, and a peer without a handle or a bot flag has
// nothing to show.
function chatHeaderIdentity(
	s: ChatPageState,
	isGroup: boolean,
	isSelf: boolean,
	isBotChat: boolean,
	otherMember: MemberInfo | undefined,
): ChatIdentity | undefined {
	if (
		isGroup ||
		isSelf ||
		otherMember === undefined ||
		(!isBotChat && otherMember.username === undefined)
	) {
		return;
	}

	return {
		username: otherMember.username,
		isBot: isBotChat,
		encryptionMode: s.activeChat?.botEncryptionMode,
	};
}

export function ChatHeaderSlot({
	s,
	userId,
	pinnedButton,
	onBack,
	onStartSelection,
	groupCallsSupported,
	onRequestDirectCall,
	onRequestGroupJoin,
	onOpenInfo,
}: {
	s: ChatPageState;
	userId: string;
	pinnedButton?: React.ReactNode;
	onBack?: () => void;
	onStartSelection?: () => void;
	groupCallsSupported: boolean;
	onRequestDirectCall: (chatId: string) => void;
	onRequestGroupJoin: () => void;
	onOpenInfo?: () => void;
}): React.ReactElement | null {
	const { t } = useTranslation();
	const { aliases } = useContactAliases(s.activeAccount?.token);

	const typingNicks =
		s.activeChatId === null ? [] : (s.typingUsers[s.activeChatId] ?? []);
	const typingUser = typingNicks[0];

	if (s.pendingChatWith !== null) {
		return (
			<ChatHeader
				title={s.pendingChatNick ?? ""}
				badge="newChat"
				onBack={onBack}
			/>
		);
	}

	if (s.activeChat === undefined) {
		return null;
	}

	const isGroup = s.activeChat.type === "group";
	const isChannel = s.activeChat.type === "channel";
	const isBroadcast = isGroup || isChannel;
	const isSelf = s.activeChat.type === "self";
	const isBotChat = s.activeChat.isBotChat === true;
	// A direct chat already names the peer in the title, so the typing line
	// is just "typing…"; a group or channel needs the author's name.
	const typingLabel =
		typingUser === undefined
			? undefined
			: isBroadcast
				? t("chat.typing", { nick: typingUser.nick })
				: t("chat.typingPrivate");
	const otherMember =
		isBroadcast || isSelf
			? undefined
			: s.activeChat.members.find((m) => m.id !== userId);
	const title = chatTitleWithAliases(s.activeChat, userId, aliases);
	const subtitle = isBroadcast
		? t("chat.membersCount", { count: s.activeChat.members.length })
		: undefined;
	// The header renders and ages the human status itself; groups and
	// channels keep the member count. A bot already has the BOT badge and the
	// lock, so it gets no second "bot" line.
	const peer = isBroadcast || isSelf || isBotChat ? undefined : otherMember;
	// The identity popover carries the handle and the bot warning. It is
	// useless for a group or channel (the members list has the names) and
	// for a peer without either a username or a bot flag.
	const identity = chatHeaderIdentity(
		s,
		isBroadcast,
		isSelf,
		isBotChat,
		otherMember,
	);
	const { directBusy } = callAvailability(s);

	return (
		<ChatHeader
			title={title}
			subtitle={subtitle}
			identity={identity}
			peer={peer}
			pinnedButton={pinnedButton}
			typingLabel={typingLabel}
			onOpenInfo={onOpenInfo}
			onBack={onBack}
			selectionButton={
				onStartSelection === undefined ? undefined : (
					<ActionIcon
						variant="subtle"
						color="gray"
						size="lg"
						onClick={onStartSelection}
						aria-label={t("message.select")}
					>
						<CheckSquare size={18} />
					</ActionIcon>
				)
			}
			callButton={
				isChannel ? undefined : (
					<HeaderCallButton
						s={s}
						userId={userId}
						isGroup={isBroadcast}
						isBotChat={isBotChat}
						peer={otherMember}
						directBusy={directBusy}
						supported={groupCallsSupported}
						onRequestDirectCall={onRequestDirectCall}
						onRequestGroupJoin={onRequestGroupJoin}
					/>
				)
			}
			onOpenSettings={
				isGroup || isChannel
					? () => {
							if (s.activeChat !== undefined) {
								void s.openGroupSettings(s.activeChat.id);
							}
						}
					: undefined
			}
		/>
	);
}
