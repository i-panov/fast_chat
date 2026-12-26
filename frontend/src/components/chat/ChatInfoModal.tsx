import { collectChatInfo } from "@fastchat/shared/utils/chatInfo";
import {
	Anchor,
	Badge,
	Button,
	Group,
	Modal,
	ScrollArea,
	Stack,
	Tabs,
	Text,
	TextInput,
} from "@mantine/core";
import { FileText, Link as LinkIcon, MapPin, Music, Video } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useContactAliases } from "../../hooks/useContactAliases.ts";
import type { Chat, FileInfo, Message } from "../../types/api.ts";

interface Props {
	open: boolean;
	onClose: () => void;
	chat: Chat;
	messages: Message[];
	userId: string;
	token?: string;
}

function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatWhen(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function FileList({
	items,
	empty,
	icon,
}: {
	items: Array<{
		messageId: string;
		createdAt: string;
		fromNick: string;
		file: FileInfo;
	}>;
	empty: string;
	icon: React.ReactNode;
}) {
	if (items.length === 0) {
		return (
			<Text size="sm" c="dimmed">
				{empty}
			</Text>
		);
	}
	return (
		<Stack gap="xs">
			{items.map((item) => (
				<Group
					key={`${item.messageId}:${item.file.id}`}
					gap="sm"
					wrap="nowrap"
					align="flex-start"
				>
					<span style={{ flexShrink: 0, marginTop: 2 }}>{icon}</span>
					<div style={{ minWidth: 0, flex: 1 }}>
						<Text size="sm" fw={500} style={{ overflowWrap: "anywhere" }}>
							{item.file.originalName}
						</Text>
						<Text size="xs" c="dimmed">
							{item.fromNick} · {formatWhen(item.createdAt)} ·{" "}
							{formatSize(item.file.size)}
						</Text>
					</div>
				</Group>
			))}
		</Stack>
	);
}

const EMPTY_KEY = "chatInfo.empty";

// eslint-disable-next-line max-lines-per-function -- one modal owns six tabs and the alias editor; splitting each panel would duplicate tab state props.
export function ChatInfoModal({
	open,
	onClose,
	chat,
	messages,
	userId,
	token,
}: Props) {
	const { t } = useTranslation();
	const info = useMemo(() => collectChatInfo(messages), [messages]);
	const [tab, setTab] = useState<string | null>("files");
	const { aliases, setAlias, removeAlias } = useContactAliases(token);
	const [aliasDraft, setAliasDraft] = useState<string | null>(null);
	const [aliasSaved, setAliasSaved] = useState(false);
	const isGroupLike = chat.type === "group" || chat.type === "channel";
	const peer = isGroupLike
		? undefined
		: chat.members.find((member) => member.id !== userId);
	const currentAlias = peer === undefined ? "" : (aliases[peer.id] ?? "");
	const draft = aliasDraft ?? currentAlias;

	return (
		<Modal
			opened={open}
			onClose={onClose}
			title={t("chat.info")}
			size="lg"
			centered
		>
			<Tabs value={tab} onChange={setTab} keepMounted={false}>
				<Tabs.List>
					<Tabs.Tab value="files">{t("chatInfo.files")}</Tabs.Tab>
					<Tabs.Tab value="videos">{t("chatInfo.videos")}</Tabs.Tab>
					<Tabs.Tab value="audios">{t("chatInfo.audios")}</Tabs.Tab>
					<Tabs.Tab value="locations">{t("chatInfo.locations")}</Tabs.Tab>
					<Tabs.Tab value="links">{t("chatInfo.links")}</Tabs.Tab>
					<Tabs.Tab value="people">
						{isGroupLike ? t("chatInfo.members") : t("chatInfo.profile")}
					</Tabs.Tab>
				</Tabs.List>

				<Tabs.Panel value="files" pt="md">
					<ScrollArea.Autosize mah={420}>
						<FileList
							items={info.files}
							empty={t(EMPTY_KEY)}
							icon={<FileText size={18} />}
						/>
					</ScrollArea.Autosize>
				</Tabs.Panel>
				<Tabs.Panel value="videos" pt="md">
					<ScrollArea.Autosize mah={420}>
						<FileList
							items={info.videos}
							empty={t(EMPTY_KEY)}
							icon={<Video size={18} />}
						/>
					</ScrollArea.Autosize>
				</Tabs.Panel>
				<Tabs.Panel value="audios" pt="md">
					<ScrollArea.Autosize mah={420}>
						<FileList
							items={info.audios}
							empty={t(EMPTY_KEY)}
							icon={<Music size={18} />}
						/>
					</ScrollArea.Autosize>
				</Tabs.Panel>
				<Tabs.Panel value="locations" pt="md">
					{info.locations.length === 0 ? (
						<Text size="sm" c="dimmed">
							{t(EMPTY_KEY)}
						</Text>
					) : (
						<Stack gap="xs">
							{info.locations.map((item) => (
								<Group
									key={item.messageId}
									gap="sm"
									wrap="nowrap"
									align="flex-start"
								>
									<MapPin size={18} style={{ flexShrink: 0, marginTop: 2 }} />
									<div style={{ minWidth: 0, flex: 1 }}>
										<Text size="sm">
											{item.location.lat.toFixed(5)},{" "}
											{item.location.lng.toFixed(5)}
										</Text>
										<Text size="xs" c="dimmed">
											{item.fromNick} · {formatWhen(item.createdAt)}
										</Text>
										<Anchor
											size="xs"
											href={`https://www.openstreetmap.org/?mlat=${item.location.lat}&mlon=${item.location.lng}#map=14/${item.location.lat}/${item.location.lng}`}
											target="_blank"
											rel="noopener noreferrer"
										>
											{t("chatInfo.openLocation")}
										</Anchor>
									</div>
								</Group>
							))}
						</Stack>
					)}
				</Tabs.Panel>
				<Tabs.Panel value="links" pt="md">
					{info.links.length === 0 ? (
						<Text size="sm" c="dimmed">
							{t(EMPTY_KEY)}
						</Text>
					) : (
						<Stack gap="xs">
							{info.links.map((item) => (
								<Group
									key={`${item.messageId}:${item.url}`}
									gap="sm"
									wrap="nowrap"
									align="flex-start"
								>
									<LinkIcon size={18} style={{ flexShrink: 0, marginTop: 2 }} />
									<div style={{ minWidth: 0, flex: 1 }}>
										<Anchor
											size="sm"
											href={item.url}
											target="_blank"
											rel="noopener noreferrer"
											style={{ overflowWrap: "anywhere" }}
										>
											{item.url}
										</Anchor>
										<Text size="xs" c="dimmed">
											{item.fromNick} · {formatWhen(item.createdAt)}
										</Text>
									</div>
								</Group>
							))}
						</Stack>
					)}
				</Tabs.Panel>
				<Tabs.Panel value="people" pt="md">
					{isGroupLike ? (
						<ScrollArea.Autosize mah={420}>
							<Stack gap="xs">
								{chat.members.map((member) => (
									<Group
										key={member.id}
										justify="space-between"
										wrap="nowrap"
										gap="sm"
									>
										<div style={{ minWidth: 0 }}>
											<Text size="sm" fw={500} truncate>
												{aliases[member.id] ??
													member.displayName ??
													member.nick}
												{member.id === userId ? ` (${t("chatInfo.you")})` : ""}
											</Text>
											{member.username !== undefined && (
												<Text size="xs" c="dimmed">
													@{member.username}
												</Text>
											)}
										</div>
										{member.isBot === true && (
											<Badge size="xs" variant="light" color="grape">
												{t("chatInfo.bot")}
											</Badge>
										)}
									</Group>
								))}
							</Stack>
						</ScrollArea.Autosize>
					) : (
						<Stack gap="sm">
							{chat.isBotChat === true && (
								<Text
									size="xs"
									c={chat.botEncryptionMode === "e2ee" ? "teal" : "yellow"}
								>
									{t(
										chat.botEncryptionMode === "e2ee"
											? "chat.botE2EE"
											: "chat.botPlaintext",
									)}
								</Text>
							)}
							{peer !== undefined && token !== undefined && (
								<div>
									<Text size="xs" c="dimmed" mb={4}>
										{t("chatInfo.alias")}
									</Text>
									<Group gap="xs" wrap="nowrap">
										<TextInput
											style={{ flex: 1 }}
											size="xs"
											placeholder={t("chatInfo.aliasPlaceholder")}
											value={draft}
											onChange={(event) => {
												setAliasDraft(event.currentTarget.value);
												setAliasSaved(false);
											}}
										/>
										<Button
											size="xs"
											onClick={() => {
												void setAlias(peer.id, draft).then(() => {
													setAliasDraft(null);
													setAliasSaved(true);
												});
											}}
										>
											{t("chatInfo.aliasSave")}
										</Button>
									</Group>
									<Group gap="xs" mt={4}>
										{aliases[peer.id] !== undefined && (
											<Button
												size="compact-xs"
												variant="subtle"
												color="gray"
												onClick={() => {
													void removeAlias(peer.id).then(() => {
														setAliasDraft(null);
														setAliasSaved(false);
													});
												}}
											>
												{t("chatInfo.aliasRemove")}
											</Button>
										)}
										{aliasSaved && (
											<Text size="xs" c="green">
												{t("chatInfo.aliasSaved")}
											</Text>
										)}
									</Group>
								</div>
							)}
							{chat.members.map((member) => (
								<div key={member.id}>
									<Text size="sm" fw={600}>
										{aliases[member.id] ?? member.displayName ?? member.nick}
									</Text>
									{member.username !== undefined && (
										<Text size="xs" c="dimmed">
											@{member.username}
										</Text>
									)}
									<Text size="xs" c="dimmed">
										{t("chatInfo.memberId")}: {member.id}
									</Text>
								</div>
							))}
						</Stack>
					)}
				</Tabs.Panel>
			</Tabs>
		</Modal>
	);
}
