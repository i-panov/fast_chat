/* eslint-disable max-lines -- the chat list owns rows, previews, context menus and pin actions. */
import { chatTitleWithAliases } from "@fastchat/shared/utils/aliases";
import { markdownPreview } from "@fastchat/shared/utils/markdownPreview";
import {
	Avatar,
	Badge,
	Button,
	Group,
	Loader,
	Menu,
	ScrollArea,
	Text,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
	FileText,
	Image as ImageIcon,
	type LucideIcon,
	MapPin,
	Megaphone,
	MessageSquare,
	Mic,
	Pin,
	Star,
	Trash2,
	Video,
} from "lucide-react";
import { memo, type ReactNode, useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../../hooks/useAuth.tsx";
import { useChatPin } from "../../hooks/useChatPin.ts";
import { useContactAliases } from "../../hooks/useContactAliases.ts";
import { useFileUrl } from "../../hooks/useFileUrl.ts";
import {
	type LocalPreview,
	useLocalPreviews,
} from "../../hooks/useLocalPreviews.ts";
import { useSyncStatus } from "../../hooks/useSyncStatus.ts";
import { getCurrentLocale } from "../../i18n.ts";
import type { Chat, ChatLastMessageKind } from "../../types/api.ts";
import { compareChats, formatChatTime } from "../../utils/chat.ts";
import { ChatListSkeleton } from "./ChatListSkeleton.tsx";

const MEDIA_ICONS: Partial<Record<ChatLastMessageKind, LucideIcon>> = {
	photo: ImageIcon,
	video: Video,
	audio: Mic,
	file: FileText,
	location: MapPin,
};

const MEDIA_KEYS: Partial<Record<ChatLastMessageKind, string>> = {
	photo: "chat.photo",
	video: "chat.video",
	audio: "chat.audio",
	file: "chat.file",
	location: "chat.location",
};

const UNKNOWN_MESSAGE_KEY = "chat.unknownMessage";

interface ChatPreview {
	icon?: LucideIcon;
	text: string;
}

function authorName(chat: Chat, fromId: string, userId: string): string {
	if (fromId === userId) return "";
	if (chat.type !== "group" && chat.type !== "channel") return "";
	const member = chat.members.find((m) => m.id === fromId);
	return member?.displayName ?? member?.nick ?? "";
}

function withAuthor(prefix: string, text: string): string {
	return prefix === "" ? text : `${prefix}: ${text}`;
}

function chatPreview(
	chat: Chat,
	userId: string,
	local: LocalPreview | null,
	t: (key: string) => string,
): ChatPreview {
	const last = chat.lastMessage;
	if (last === undefined) return { text: "" };

	const prefix =
		last.fromId === userId
			? t("chat.you")
			: authorName(chat, last.fromId, userId);

	if (last.encrypted) {
		if (local?.text !== undefined) {
			return { text: withAuthor(prefix, markdownPreview(local.text)) };
		}
		if (local?.kind !== undefined) {
			return {
				icon: MEDIA_ICONS[local.kind],
				text: withAuthor(
					prefix,
					t(MEDIA_KEYS[local.kind] ?? UNKNOWN_MESSAGE_KEY),
				),
			};
		}
		return { text: withAuthor(prefix, t("chat.encryptedMessage")) };
	}

	if (last.kind === "text") {
		const text = markdownPreview(last.text ?? "");
		return {
			text: withAuthor(prefix, text === "" ? t(UNKNOWN_MESSAGE_KEY) : text),
		};
	}

	return {
		icon: MEDIA_ICONS[last.kind],
		text: withAuthor(prefix, t(MEDIA_KEYS[last.kind] ?? UNKNOWN_MESSAGE_KEY)),
	};
}

function ChatRowPreview({
	chat,
	userId,
	local,
}: {
	chat: Chat;
	userId: string;
	local: LocalPreview | null;
}) {
	const { t } = useTranslation();
	const preview = chatPreview(chat, userId, local, t);
	const PreviewIcon = preview.icon;

	return (
		<Group gap={4} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
			{PreviewIcon !== undefined && (
				<PreviewIcon size={13} style={{ flexShrink: 0, opacity: 0.8 }} />
			)}
			<Text size="sm" c="dimmed" truncate style={{ minWidth: 0 }}>
				{preview.text}
			</Text>
		</Group>
	);
}

function ChatAvatar({
	avatarUrl,
	title,
	isGroup,
	isSelf,
	size,
	online,
}: {
	avatarUrl: string | undefined;
	title: string;
	isGroup: boolean;
	isSelf: boolean;
	size: number;
	online: boolean;
}) {
	const { activeAccount } = useAuth();
	const { blobUrl, loading } = useFileUrl(
		!isSelf && avatarUrl ? avatarUrl : undefined,
		activeAccount?.token,
	);

	let content: ReactNode;
	if (isSelf) {
		content = (
			<Avatar size={size} radius="xl" color="yellow">
				<Star size={Math.round(size / 2.75)} />
			</Avatar>
		);
	} else if (avatarUrl && blobUrl) {
		content = (
			<img
				src={blobUrl}
				alt=""
				style={{
					width: size,
					height: size,
					borderRadius: "50%",
					objectFit: "cover",
					flexShrink: 0,
				}}
			/>
		);
	} else if (avatarUrl && loading) {
		content = <Loader size="sm" />;
	} else {
		content = (
			<Avatar size={size} radius="xl" color="blue">
				{title.charAt(0).toUpperCase() || (isGroup ? "#" : "?")}
			</Avatar>
		);
	}

	return (
		<div
			style={{ position: "relative", width: size, height: size, flexShrink: 0 }}
		>
			{content}
			{online && (
				<output
					aria-label="online"
					style={{
						position: "absolute",
						right: 0,
						bottom: 0,
						width: 10,
						height: 10,
						borderRadius: "50%",
						background: "var(--mantine-color-green-6)",
						border: "2px solid var(--mantine-color-dark-8)",
					}}
				/>
			)}
		</div>
	);
}

interface ChatRowProps {
	chat: Chat;
	activeChatId: string | null;
	userId: string;
	aliases: Record<string, string>;
	titleCounts: Map<string, number>;
	localPreview: LocalPreview | null;
	avatarSize: number;
	rowMinHeight: number;
	rowPadding: number;
	locale: string;
	onSelectChat: (chatId: string) => void;
	onDeleteChat?: (chat: Chat) => void;
	onTogglePin: (chat: Chat) => void;
}

// ChatRow is memoized: the list re-sorts and re-renders on every sync, but a
// row only changes when its own chat, the active chat or the pin state does.
function ChatCallBadge({ call }: { call: Chat["activeGroupCall"] }) {
	const { t } = useTranslation();
	if (call === undefined) return null;

	return (
		<Badge
			size="xs"
			variant="light"
			color="green"
			data-testid="chat-call-badge"
			style={{ flexShrink: 0 }}
		>
			{t("call.inProgress")}
		</Badge>
	);
}

function canDeleteChat(
	chat: Chat,
	userId: string,
	onDeleteChat: ((chat: Chat) => void) | undefined,
): boolean {
	if (onDeleteChat === undefined || chat.type === "self") return false;
	if (chat.type === "group" || chat.type === "channel") {
		return chat.ownerId === userId;
	}

	return true;
}

// eslint-disable-next-line complexity -- preview, badges, pins and author labels share one memoized row.
const ChatRow = memo(function ChatRow({
	chat,
	activeChatId,
	userId,
	aliases,
	titleCounts,
	localPreview,
	avatarSize,
	rowMinHeight,
	rowPadding,
	locale,
	onSelectChat,
	onDeleteChat,
	onTogglePin,
}: ChatRowProps) {
	const { t } = useTranslation();
	const isGroup = chat.type === "group";
	const isChannel = chat.type === "channel";
	const isBroadcast = isGroup || isChannel;
	const isSelf = chat.type === "self";
	const title = chatTitleWithAliases(chat, userId, aliases);
	const otherMember =
		isBroadcast || isSelf
			? undefined
			: chat.members.find((m) => m.id !== userId);
	const isOnline = otherMember?.online ?? false;
	const pinned = chat.pinnedAt != null;
	const unread = chat.unreadCount ?? 0;
	const active = chat.id === activeChatId;
	const domain =
		!isBroadcast && !isSelf && (titleCounts.get(title) ?? 0) > 1
			? otherMember?.id.split(":").slice(1).join(":")
			: undefined;
	const displayTitle =
		domain !== undefined && domain !== "" ? `${title} · ${domain}` : title;
	const canDelete = canDeleteChat(chat, userId, onDeleteChat);
	const time = formatChatTime(
		chat.lastMessage?.createdAt ?? chat.createdAt,
		locale,
	);

	return (
		<Menu shadow="md" withinPortal>
			<Menu.ContextMenu>
				<Button
					variant="subtle"
					color="gray"
					fullWidth
					justify="flex-start"
					data-chat-id={chat.id}
					style={{
						...(active
							? {
									background: "var(--mantine-color-dark-5)",
									borderLeft: "3px solid var(--mantine-color-blue-7)",
								}
							: {}),
						borderRadius: 0,
						borderBottom: "1px solid var(--mantine-color-dark-4)",
						height: "auto",
						minHeight: rowMinHeight,
						paddingTop: rowPadding,
						paddingBottom: rowPadding,
					}}
					styles={{
						inner: { width: "100%" },
						label: { width: "100%", display: "flex" },
					}}
					onClick={() => onSelectChat(chat.id)}
					aria-current={active ? "true" : undefined}
				>
					<Group gap={10} wrap="nowrap" style={{ width: "100%", minWidth: 0 }}>
						<ChatAvatar
							avatarUrl={isBroadcast ? chat.avatarUrl : otherMember?.avatarUrl}
							title={title}
							isGroup={isBroadcast}
							isSelf={isSelf}
							size={avatarSize}
							online={!isBroadcast && !isSelf && isOnline}
						/>
						<div
							style={{
								minWidth: 0,
								flex: 1,
								display: "flex",
								flexDirection: "column",
								gap: 2,
							}}
						>
							<Group
								gap={4}
								wrap="nowrap"
								justify="space-between"
								style={{ width: "100%", minWidth: 0 }}
							>
								<Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
									<Text
										size="md"
										fw={active ? 600 : undefined}
										truncate
										style={{ minWidth: 0 }}
									>
										{displayTitle}
									</Text>
									{isChannel && (
										<Megaphone
											size={12}
											aria-label={t("chat.channelFallback")}
											data-testid="chat-channel-icon"
											style={{ flexShrink: 0, opacity: 0.75 }}
										/>
									)}
									{pinned && (
										<Pin
											size={12}
											aria-label={t("chat.pinned")}
											data-testid="chat-pin-icon"
											style={{ flexShrink: 0 }}
										/>
									)}
									<ChatCallBadge call={chat.activeGroupCall} />
								</Group>
								<Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
									{time}
								</Text>
							</Group>
							<Group
								gap={6}
								wrap="nowrap"
								justify="space-between"
								style={{ width: "100%", minWidth: 0 }}
							>
								<ChatRowPreview
									chat={chat}
									userId={userId}
									local={localPreview}
								/>
								{(chat.mentionCount ?? 0) > 0 && (
									<Badge
										size="sm"
										radius="xl"
										variant="filled"
										color="grape"
										aria-label={t("chat.mentioned")}
										style={{ flexShrink: 0 }}
									>
										@
									</Badge>
								)}
								{unread > 0 && (
									<Badge
										size="sm"
										radius="xl"
										variant="filled"
										color="blue"
										aria-label={t("chat.unread")}
										style={{ flexShrink: 0 }}
									>
										{unread > 99 ? "99+" : unread}
									</Badge>
								)}
							</Group>
						</div>
					</Group>
				</Button>
			</Menu.ContextMenu>
			<Menu.Dropdown>
				<Menu.Item
					leftSection={<Pin size={14} />}
					onClick={() => onTogglePin(chat)}
				>
					{pinned ? t("chat.unpin") : t("chat.pin")}
				</Menu.Item>
				{canDelete && onDeleteChat !== undefined && (
					<Menu.Item
						color="red"
						leftSection={<Trash2 size={14} />}
						onClick={() => onDeleteChat(chat)}
					>
						{t("chat.deleteChat")}
					</Menu.Item>
				)}
			</Menu.Dropdown>
		</Menu>
	);
});

interface Props {
	chats: Chat[];
	activeChatId: string | null;
	userId: string;
	loading?: boolean;
	onSelectChat: (chatId: string) => void;
	onDeleteChat?: (chat: Chat) => void;
}

export function ChatList({
	chats,
	activeChatId,
	userId,
	loading,
	onSelectChat,
	onDeleteChat,
}: Props) {
	const { t } = useTranslation();
	const { activeAccount } = useAuth();
	const token = activeAccount?.token;
	const { aliases } = useContactAliases(token);
	const syncState = useSyncStatus();
	const locale = getCurrentLocale();
	// Phones get taller rows: the list is the main navigation surface there.
	const isMobile = useMediaQuery("(max-width: 48em)") === true;
	const avatarSize = isMobile ? 44 : 40;
	const rowMinHeight = isMobile ? 80 : 64;
	const rowPadding = isMobile ? 12 : 8;
	// The in-flight pin lives in the hook's ref (not rendered state):
	// keeping it out of the component avoids re-rendering (and re-sorting)
	// the whole list on every pin.
	const togglePin = useChatPin(token);
	// An empty list during the first sync is not "no chats yet".
	const showLoading =
		chats.length === 0 && (loading === true || syncState === "syncing");
	const titleCounts = useMemo(() => {
		const counts = new Map<string, number>();
		for (const chat of chats) {
			const title = chatTitleWithAliases(chat, userId, aliases);
			counts.set(title, (counts.get(title) ?? 0) + 1);
		}
		return counts;
	}, [chats, userId, aliases]);
	const orderedChats = useMemo(() => [...chats].sort(compareChats), [chats]);
	const localPreviews = useLocalPreviews(chats, userId);

	const handleTogglePin = useCallback(
		(chat: Chat) => {
			void togglePin(chat);
		},
		[togglePin],
	);

	return (
		<ScrollArea style={{ flex: 1 }}>
			{showLoading && <ChatListSkeleton />}
			{!showLoading && chats.length === 0 && (
				<div className="fc-empty">
					<span className="fc-empty-icon" aria-hidden>
						<MessageSquare size={20} />
					</span>
					<Text ta="center" c="dimmed" size="sm">
						{t("chat.noChats")}
					</Text>
				</div>
			)}
			{orderedChats.map((chat) => (
				<ChatRow
					key={chat.id}
					chat={chat}
					activeChatId={activeChatId}
					userId={userId}
					aliases={aliases}
					titleCounts={titleCounts}
					localPreview={localPreviews.get(chat.lastMessage?.id ?? "") ?? null}
					avatarSize={avatarSize}
					rowMinHeight={rowMinHeight}
					rowPadding={rowPadding}
					locale={locale}
					onSelectChat={onSelectChat}
					onDeleteChat={onDeleteChat}
					onTogglePin={handleTogglePin}
				/>
			))}
		</ScrollArea>
	);
}
