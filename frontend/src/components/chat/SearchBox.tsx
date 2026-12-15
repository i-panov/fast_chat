import {
	ActionIcon,
	Badge,
	Button,
	Group,
	Paper,
	Text,
	TextInput,
} from "@mantine/core";
import { Megaphone, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "../../hooks/useAuth.tsx";
import type { ChannelSearchResult, User } from "../../types/api.ts";
import { memberDisplayName } from "../../utils/chat.ts";
import { UserAvatar } from "../shared/UserAvatar.tsx";

// userName is the label of a search result. A real display name wins; a bare
// username is shown with the @ sigil so it reads as a handle; an unresolved
// federated user falls back to the nick the server sent.
function userName(user: User): string {
	const display = user.displayName?.trim();
	if (display !== undefined && display !== "") return display;
	if (user.username !== undefined && user.username !== "") {
		return `@${user.username}`;
	}

	return user.nick;
}

type SearchOption =
	| { kind: "channel"; channel: ChannelSearchResult }
	| { kind: "user"; user: User };

function ChannelOptionButton({
	channel,
	index,
	activeIndex,
	onSelect,
}: {
	channel: ChannelSearchResult;
	index: number;
	activeIndex: number;
	onSelect: (channel: ChannelSearchResult) => void;
}) {
	const { t } = useTranslation();

	return (
		<Button
			id={`user-search-option-${index}`}
			variant="subtle"
			color="gray"
			fullWidth
			justify="flex-start"
			style={{ borderRadius: 0 }}
			onClick={() => onSelect(channel)}
			role="option"
			aria-selected={index === activeIndex}
		>
			<Group gap="xs" wrap="nowrap" style={{ flex: 1 }}>
				<Megaphone size={16} />
				<Text size="sm" truncate>
					{channel.name || channel.username}
				</Text>
				<Text size="xs" c="dimmed" truncate>
					@{channel.username}
				</Text>
				{channel.federated && (
					<Badge size="xs" variant="light" color="blue">
						{t("search.federated")}
					</Badge>
				)}
				{channel.subscribed && (
					<Badge size="xs" variant="light" color="teal">
						{t("search.subscribed")}
					</Badge>
				)}
			</Group>
		</Button>
	);
}

function UserOptionButton({
	user,
	index,
	activeIndex,
	onSelect,
	token,
}: {
	user: User;
	index: number;
	activeIndex: number;
	onSelect: (userId: string, nick: string, isBot?: boolean) => void;
	token: string | undefined;
}) {
	const { t } = useTranslation();

	return (
		<Button
			id={`user-search-option-${index}`}
			variant="subtle"
			color="gray"
			fullWidth
			justify="flex-start"
			style={{ borderRadius: 0 }}
			onClick={() =>
				onSelect(user.id, memberDisplayName(user), user.isBot === true)
			}
			role="option"
			aria-selected={index === activeIndex}
		>
			<Group gap="xs" wrap="nowrap" style={{ flex: 1 }}>
				<UserAvatar
					nick={user.nick}
					avatarUrl={user.avatarUrl}
					token={token}
					size={24}
				/>
				<Text size="sm">{userName(user)}</Text>
				{user.isBot === true && (
					<Badge size="xs" variant="light" color="grape">
						{t("search.bot")}
					</Badge>
				)}
				{user.online && (
					<Text size="xs" c="dimmed" ml={4}>
						{t("search.online")}
					</Text>
				)}
			</Group>
		</Button>
	);
}

interface Props {
	query: string;
	results: User[];
	channels: ChannelSearchResult[];
	showResults: boolean;
	onQueryChange: (value: string) => void;
	onSelectUser: (userId: string, nick: string, isBot?: boolean) => void;
	onSelectChannel: (channel: ChannelSearchResult) => void;
	onCreateGroup: () => void;
	onCreateChannel: () => void;
}

export function SearchBox({
	query,
	results,
	channels,
	showResults,
	onQueryChange,
	onSelectUser,
	onSelectChannel,
	onCreateGroup,
	onCreateChannel,
}: Props) {
	const { t } = useTranslation();
	const { activeAccount } = useAuth();
	const boxRef = useRef<HTMLDivElement>(null);
	const [dismissed, setDismissed] = useState(false);
	const [activeIndex, setActiveIndex] = useState(-1);

	const options = useMemo<SearchOption[]>(
		() => [
			...channels.map(
				(channel): SearchOption => ({ kind: "channel", channel }),
			),
			...results.map((user): SearchOption => ({ kind: "user", user })),
		],
		[channels, results],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset effect intentionally re-runs when the query changes.
	useEffect(() => {
		setDismissed(false);
		setActiveIndex(-1);
	}, [query]);

	useEffect(() => {
		if (!showResults || dismissed) return;
		function onKey(e: KeyboardEvent) {
			if (e.key === "Escape") {
				e.preventDefault();
				setDismissed(true);
			} else if (e.key === "ArrowDown" && options.length > 0) {
				e.preventDefault();
				setActiveIndex((i) => Math.min(i + 1, options.length - 1));
			} else if (e.key === "ArrowUp" && options.length > 0) {
				e.preventDefault();
				setActiveIndex((i) => Math.max(i - 1, 0));
			} else if (e.key === "Enter" && activeIndex >= 0) {
				const option = options[activeIndex];
				if (option !== undefined) {
					e.preventDefault();
					if (option.kind === "channel") {
						onSelectChannel(option.channel);
					} else {
						onSelectUser(
							option.user.id,
							memberDisplayName(option.user),
							option.user.isBot === true,
						);
					}
				}
			}
		}
		function onPointer(e: PointerEvent) {
			if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
				setDismissed(true);
			}
		}
		window.addEventListener("keydown", onKey);
		window.addEventListener("pointerdown", onPointer);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("pointerdown", onPointer);
		};
	}, [
		showResults,
		dismissed,
		options,
		activeIndex,
		onSelectUser,
		onSelectChannel,
	]);

	const open = showResults && !dismissed;
	const hasList = open && options.length > 0;

	return (
		<div
			ref={boxRef}
			style={{
				padding: "12px",
				borderBottom: "1px solid var(--mantine-color-dark-4)",
				position: "relative",
			}}
		>
			<Group gap="xs" wrap="nowrap">
				<div style={{ flex: 1, position: "relative" }}>
					<TextInput
						placeholder={t("search.placeholder")}
						value={query}
						onChange={(e) => onQueryChange(e.currentTarget.value)}
						size="sm"
						role="combobox"
						aria-expanded={open}
						aria-controls={hasList ? "user-search-listbox" : undefined}
						aria-activedescendant={
							activeIndex >= 0 ? `user-search-option-${activeIndex}` : undefined
						}
						aria-label={t("search.placeholder")}
						rightSection={
							query.length > 0 ? (
								<ActionIcon
									variant="transparent"
									color="gray"
									size="sm"
									onClick={() => onQueryChange("")}
									aria-label={t("search.clear")}
								>
									<X size={14} />
								</ActionIcon>
							) : undefined
						}
					/>
				</div>
				<ActionIcon
					variant="default"
					size="lg"
					onClick={onCreateGroup}
					aria-label={t("chat.createGroup")}
					title={t("chat.createGroup")}
				>
					<Plus size={16} />
				</ActionIcon>
				<ActionIcon
					variant="default"
					size="lg"
					onClick={onCreateChannel}
					aria-label={t("channel.create")}
					title={t("channel.create")}
				>
					<Megaphone size={16} />
				</ActionIcon>
			</Group>
			{open && (
				<Paper
					style={{
						position: "absolute",
						top: "100%",
						left: 0,
						right: 0,
						zIndex: 10,
						maxHeight: "200px",
						overflowY: "auto",
						background: "var(--mantine-color-dark-8)",
					}}
					withBorder
				>
					{options.length === 0 ? (
						<Text size="sm" c="dimmed" p="sm" role="status">
							{t("search.noResults")}
						</Text>
					) : (
						<div role="listbox" id="user-search-listbox">
							{channels.length > 0 && (
								<Text size="xs" c="dimmed" px="sm" pt="xs" fw={600}>
									{t("search.channels")}
								</Text>
							)}
							{channels.map((channel, i) => (
								<ChannelOptionButton
									key={`${channel.domain ?? ""}:${channel.chatId}`}
									channel={channel}
									index={i}
									activeIndex={activeIndex}
									onSelect={onSelectChannel}
								/>
							))}
							{results.map((user, index) => (
								<UserOptionButton
									key={user.id}
									user={user}
									index={channels.length + index}
									activeIndex={activeIndex}
									onSelect={onSelectUser}
									token={activeAccount?.token}
								/>
							))}
						</div>
					)}
				</Paper>
			)}
		</div>
	);
}
