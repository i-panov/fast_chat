/* eslint-disable max-lines -- the row, avatar, preview and pin action share the ChatList module boundary. */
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
	Mic,
	Pin,
	Star,
	Trash2,
	Video,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, pinChat, unpinChat } from "../../api.ts";
import { chatsRepo } from "../../db/chatsRepo.ts";
import { messagesRepo } from "../../db/messagesRepo.ts";
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "../../e2ee/keys.ts";
import { decryptMessage } from "../../e2ee/message.ts";
import { useFileUrl } from "../../hooks/useFileUrl.ts";
import { useSyncStatus } from "../../hooks/useSyncStatus.ts";
import { getCurrentLocale } from "../../i18n.ts";
import type { Chat, ChatLastMessageKind } from "../../types/api.ts";
import { useAuth } from "../../useAuth.tsx";
import { chatTitle, compareChats, formatChatTime } from "../../utils/chat.ts";
import { emitNotification } from "../../utils/notify.ts";

interface LocalPreview {
	id: string;
	text?: string;
	kind?: ChatLastMessageKind;
}

// useLocalPreview resolves the decrypted text of an E2EE last message from the local history.
function useLocalPreview(
	messageId: string | undefined,
	enabled: boolean,
	userId: string,
): LocalPreview | null {
	const [preview, setPreview] = useState<LocalPreview | null>(null);

	useEffect(() => {
		if (!enabled || messageId === undefined) return;
		let alive = true;

		void (async () => {
			try {
				const locked = (await hasLocalLock()) && !isLocalLockUnlocked();
				if (locked) return;

				const stored = await messagesRepo.getByIdAny(messageId);
				if (!alive || stored === undefined) return;

				const key = await getMyKeyPair();
				const decrypted = await decryptMessage(stored, userId, key);
				if (!alive || decrypted.undecryptable) return;

				const text = decrypted.text.trim();
				if (text !== "") {
					setPreview({ id: messageId, text });
					return;
				}

				const file = decrypted.files?.[0];
				if (file !== undefined) {
					setPreview({ id: messageId, kind: file.fileType });
					return;
				}
				if (decrypted.location !== undefined) {
					setPreview({ id: messageId, kind: "location" });
				}
			} catch {
				// Keep the placeholder: a key or a row may be missing.
			}
		})();

		return () => {
			alive = false;
		};
	}, [messageId, enabled, userId]);

	return preview !== null && preview.id === messageId ? preview : null;
}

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
	if (chat.type !== "group") return "";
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
			return { text: withAuthor(prefix, local.text) };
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
		const text = last.text?.trim() ?? "";
		return {
			text: withAuthor(prefix, text === "" ? t(UNKNOWN_MESSAGE_KEY) : text),
		};
	}

	return {
		icon: MEDIA_ICONS[last.kind],
		text: withAuthor(prefix, t(MEDIA_KEYS[last.kind] ?? UNKNOWN_MESSAGE_KEY)),
	};
}

function ChatRowPreview({ chat, userId }: { chat: Chat; userId: string }) {
	const { t } = useTranslation();
	const local = useLocalPreview(
		chat.lastMessage?.id,
		chat.lastMessage?.encrypted === true,
		userId,
	);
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

const PIN_LIMIT_RE = /limit|too many/i;

function isPinLimitError(error: unknown): boolean {
	if (!(error instanceof ApiError)) return false;
	if (error.status === 409) return true;
	return PIN_LIMIT_RE.test(`${error.code ?? ""} ${error.message}`);
}

interface ChatRowProps {
	chat: Chat;
	activeChatId: string | null;
	userId: string;
	titleCounts: Map<string, number>;
	avatarSize: number;
	rowMinHeight: number;
	rowPadding: number;
	locale: string;
	onSelectChat: (chatId: string) => void;
	onDeleteChat?: (chat: Chat) => void;
	onTogglePin: (chat: Chat) => void;
}

function ChatRow({
	chat,
	activeChatId,
	userId,
	titleCounts,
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
	const isSelf = chat.type === "self";
	const title = chatTitle(chat, userId);
	const otherMember =
		isGroup || isSelf ? undefined : chat.members.find((m) => m.id !== userId);
	const isOnline = otherMember?.online ?? false;
	const pinned = chat.pinnedAt != null;
	const unread = chat.unreadCount ?? 0;
	const active = chat.id === activeChatId;
	const domain =
		!isGroup && !isSelf && (titleCounts.get(title) ?? 0) > 1
			? otherMember?.id.split(":").slice(1).join(":")
			: undefined;
	const displayTitle =
		domain !== undefined && domain !== "" ? `${title} · ${domain}` : title;
	const canDelete =
		onDeleteChat !== undefined &&
		!isSelf &&
		(!isGroup || chat.ownerId === userId);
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
							avatarUrl={isGroup ? chat.avatarUrl : otherMember?.avatarUrl}
							title={title}
							isGroup={isGroup}
							isSelf={isSelf}
							size={avatarSize}
							online={!isGroup && !isSelf && isOnline}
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
									{pinned && (
										<Pin
											size={12}
											aria-label={t("chat.pinned")}
											data-testid="chat-pin-icon"
											style={{ flexShrink: 0 }}
										/>
									)}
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
								<ChatRowPreview chat={chat} userId={userId} />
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
				{canDelete && (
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
}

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
	const syncState = useSyncStatus();
	const locale = getCurrentLocale();
	// Phones get taller rows: the list is the main navigation surface there.
	const isMobile = useMediaQuery("(max-width: 48em)") === true;
	const avatarSize = isMobile ? 44 : 40;
	const rowMinHeight = isMobile ? 80 : 64;
	const rowPadding = isMobile ? 12 : 8;
	const [pinningId, setPinningId] = useState<string | null>(null);
	// An empty list during the first sync is not "no chats yet".
	const showLoading =
		chats.length === 0 && (loading === true || syncState === "syncing");
	const titleCounts = new Map<string, number>();
	for (const chat of chats) {
		const title = chatTitle(chat, userId);
		titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
	}
	const orderedChats = [...chats].sort(compareChats);

	async function togglePin(chat: Chat): Promise<void> {
		if (token === undefined || pinningId !== null) return;
		const wasPinned = chat.pinnedAt != null;
		const previous = chat.pinnedAt ?? null;
		setPinningId(chat.id);
		// Optimistic: the row jumps at once, and a refusal puts it back.
		await chatsRepo.setPinnedAt(
			chat.id,
			wasPinned ? null : new Date().toISOString(),
		);
		try {
			await (wasPinned ? unpinChat(token, chat.id) : pinChat(token, chat.id));
		} catch (error) {
			await chatsRepo.setPinnedAt(chat.id, previous);
			emitNotification(
				isPinLimitError(error)
					? t("chat.pinLimitReached")
					: t("chat.pinFailed"),
			);
		} finally {
			setPinningId(null);
		}
	}

	return (
		<ScrollArea style={{ flex: 1 }}>
			{showLoading && (
				<Group justify="center" py={32}>
					<Loader size="sm" aria-label={t("chat.loading")} />
				</Group>
			)}
			{!showLoading && chats.length === 0 && (
				<Text ta="center" c="dimmed" size="sm" py={32}>
					{t("chat.noChats")}
				</Text>
			)}
			{orderedChats.map((chat) => (
				<ChatRow
					key={chat.id}
					chat={chat}
					activeChatId={activeChatId}
					userId={userId}
					titleCounts={titleCounts}
					avatarSize={avatarSize}
					rowMinHeight={rowMinHeight}
					rowPadding={rowPadding}
					locale={locale}
					onSelectChat={onSelectChat}
					onDeleteChat={onDeleteChat}
					onTogglePin={(target) => {
						void togglePin(target);
					}}
				/>
			))}
		</ScrollArea>
	);
}
