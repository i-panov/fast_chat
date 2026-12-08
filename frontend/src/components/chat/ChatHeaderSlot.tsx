import { ActionIcon } from "@mantine/core";
import { CheckSquare, Phone } from "lucide-react";
import type * as React from "react";
import { useTranslation } from "react-i18next";
import {
	directCallSession,
	groupCallSession,
	toUiPhase,
} from "../../calls/callUi.ts";
import { groupCallAvailability } from "../../calls/groupCallAvailability.ts";
import type { MemberInfo } from "../../types/api.ts";
import type { ChatPageState } from "../../types/chat.ts";
import { chatTitle } from "../../utils/chat.ts";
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
	if (isBotChat) return null;

	if (!isGroup) {
		return (
			<CallButton
				peer={peer}
				localUserId={userId}
				disabled={directBusy}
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
	const disabled = !supported || !available || s.groupCall === undefined;
	const label = supported
		? available
			? t("call.join")
			: reason === "bot"
				? t("call.error.botMember")
				: t("call.error.livekitDown")
		: t("call.error.e2eeUnsupported");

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

// callAvailability applies the exclusive media rule: one direct call or one
// group call per device. The header disables the button of the other
// transport; the server enforces the same rule on start, join and accept.
export function callAvailability(s: ChatPageState) {
	const direct = directCallSession(s.call);
	const group =
		s.groupCall === undefined ? null : groupCallSession(s.groupCall);
	// A join in progress has no call object yet. During that window the
	// active chat is the one being joined, so it must not look like a call
	// in another chat.
	const groupChatId =
		s.groupCall?.call?.chatId ??
		(s.groupCall !== undefined && toUiPhase(s.groupCall.phase) === "joining"
			? s.activeChatId
			: undefined);
	const groupBusyElsewhere =
		group?.busy === true && groupChatId !== s.activeChatId;
	const otherCall: "none" | "direct" | "group" = direct.busy
		? "direct"
		: groupBusyElsewhere
			? "group"
			: "none";

	return { directBusy: direct.busy, otherCall };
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
}: {
	s: ChatPageState;
	userId: string;
	pinnedButton?: React.ReactNode;
	onBack?: () => void;
	onStartSelection?: () => void;
	groupCallsSupported: boolean;
	onRequestDirectCall: (chatId: string) => void;
	onRequestGroupJoin: () => void;
}): React.ReactElement | null {
	const { t } = useTranslation();

	const typingNicks =
		s.activeChatId !== null ? (s.typingUsers[s.activeChatId] ?? []) : [];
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
	const isSelf = s.activeChat.type === "self";
	const isBotChat = s.activeChat.isBotChat === true;
	// A direct chat already names the peer in the title, so the typing line
	// is just "typing…"; a group needs the author's name.
	const typingLabel =
		typingUser !== undefined
			? isGroup
				? t("chat.typing", { nick: typingUser.nick })
				: t("chat.typingPrivate")
			: undefined;
	const otherMember =
		isGroup || isSelf
			? undefined
			: s.activeChat.members.find((m) => m.id !== userId);
	const title = isGroup
		? s.activeChat.name || t("chat.groupFallback")
		: chatTitle(s.activeChat, userId);
	const subtitle = isGroup
		? t("chat.membersCount", { count: s.activeChat.members.length })
		: undefined;
	// The header renders and ages the human status itself; groups keep the
	// member count. A bot already has the BOT badge and the lock, so it gets
	// no second "bot" line.
	const peer = isGroup || isSelf || isBotChat ? undefined : otherMember;
	// The identity popover carries the handle and the bot warning. It is
	// useless for a group (the members list has the names) and for a peer
	// without either a username or a bot flag.
	const identity = chatHeaderIdentity(
		s,
		isGroup,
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
			onBack={onBack}
			selectionButton={
				onStartSelection !== undefined ? (
					<ActionIcon
						variant="subtle"
						color="gray"
						size="lg"
						onClick={onStartSelection}
						aria-label={t("message.select")}
					>
						<CheckSquare size={18} />
					</ActionIcon>
				) : undefined
			}
			callButton={
				<HeaderCallButton
					s={s}
					userId={userId}
					isGroup={isGroup}
					isBotChat={isBotChat}
					peer={otherMember}
					directBusy={directBusy}
					supported={groupCallsSupported}
					onRequestDirectCall={onRequestDirectCall}
					onRequestGroupJoin={onRequestGroupJoin}
				/>
			}
			onOpenSettings={
				isGroup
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
