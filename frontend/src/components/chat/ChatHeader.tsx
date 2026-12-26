import {
	ActionIcon,
	Badge,
	Group,
	Paper,
	Popover,
	Stack,
	Text,
	UnstyledButton,
} from "@mantine/core";
import { ArrowLeft, Lock, LockOpen, Settings } from "lucide-react";
import type * as React from "react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { memberStatus } from "../../utils/chat.ts";

export interface ChatIdentity {
	username?: string;
	isBot: boolean;
	encryptionMode?: "server" | "e2ee";
}

interface PeerPresence {
	online?: boolean;
	lastSeenAt?: string;
}

interface Props {
	title: string;
	subtitle?: string;
	identity?: ChatIdentity;
	peer?: PeerPresence;
	badge?: string;
	typingLabel?: string;
	pinnedButton?: React.ReactNode;
	callButton?: React.ReactNode;
	onOpenSettings?: () => void;
	onOpenInfo?: () => void;
	onBack?: () => void;
	selectionButton?: React.ReactNode;
}

const STATUS_TICK_MS = 60_000;

// useStatusNow re-renders the header once a minute while a last-seen label
// is on screen: without it an idle tab would keep saying "recently" hours
// later. Online and unknown states do not age, so the timer is off for them.
function useStatusNow(active: boolean): Date {
	const [now, setNow] = useState(() => new Date());

	useEffect(() => {
		if (!active) return;
		const timer = setInterval(() => setNow(new Date()), STATUS_TICK_MS);

		return () => clearInterval(timer);
	}, [active]);

	return now;
}

// EncryptionMark is the compact warning of a bot chat. The full sentence
// lives in the popover: a permanent line of text crowded out the name.
function EncryptionMark({ mode }: { mode: "server" | "e2ee" }) {
	if (mode === "e2ee") {
		return (
			<Lock
				size={14}
				color="var(--mantine-color-teal-4)"
				aria-hidden
				data-testid="chat-lock-e2ee"
			/>
		);
	}

	return (
		<LockOpen
			size={14}
			color="var(--mantine-color-yellow-5)"
			aria-hidden
			data-testid="chat-lock-open"
		/>
	);
}

// identityWarning is the sentence the icon stands for. An unknown mode is
// treated as plaintext, exactly like the previous header did.
function identityWarning(
	mode: "server" | "e2ee" | undefined,
	t: (key: string) => string,
): string {
	return mode === "e2ee" ? t("chat.botE2EE") : t("chat.botPlaintext");
}

export function ChatHeader({
	title,
	subtitle,
	identity,
	peer,
	badge,
	typingLabel,
	pinnedButton,
	callButton,
	onOpenSettings,
	onOpenInfo,
	onBack,
	selectionButton,
}: Props) {
	const { t } = useTranslation();
	const isBot = identity?.isBot === true;
	const username =
		identity?.username !== undefined && identity.username !== ""
			? identity.username
			: undefined;
	const hasIdentity = isBot || username !== undefined;
	const warning = isBot ? identityWarning(identity?.encryptionMode, t) : "";
	const now = useStatusNow(
		peer !== undefined && peer.online !== true && peer.lastSeenAt !== undefined,
	);

	// The visible header keeps the handle and the warning in the popover.
	// The accessible name still carries the warning: it is safety-critical
	// and must not depend on opening the popover with a mouse.
	const describedAs = [title, warning].filter((part) => part !== "").join(", ");

	const titleNode = (
		<Group component="span" gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
			<Text
				component="span"
				fw={600}
				truncate
				style={{ display: "block", minWidth: 0 }}
			>
				{title}
			</Text>
			{badge !== undefined && (
				<Text component="span" size="xs" c="dimmed" style={{ flexShrink: 0 }}>
					{t("chat.newChat")}
				</Text>
			)}
		</Group>
	);

	const statusLine =
		typingLabel === undefined
			? peer === undefined
				? subtitle
				: memberStatus(peer, now)
			: typingLabel;

	// The bot markers live on the second line: the first one stays a plain
	// name, and the BOT badge no longer competes with it for width.
	const metaLine =
		isBot || statusLine !== undefined ? (
			<Group
				component="span"
				gap={6}
				wrap="nowrap"
				style={{ marginTop: 2, minWidth: 0 }}
			>
				{isBot && (
					<Badge
						component="span"
						size="xs"
						variant="light"
						color="grape"
						style={{ flexShrink: 0 }}
					>
						{t("chat.botBadge")}
					</Badge>
				)}
				{isBot && (
					<span style={{ display: "inline-flex", flexShrink: 0 }}>
						<EncryptionMark mode={identity?.encryptionMode ?? "server"} />
					</span>
				)}
				{statusLine !== undefined && (
					<Text
						component="span"
						size="xs"
						c="dimmed"
						truncate
						style={{ display: "block", minWidth: 0 }}
					>
						{statusLine}
					</Text>
				)}
			</Group>
		) : null;

	const identityBlock = (
		<span style={{ display: "block", minWidth: 0 }}>
			{titleNode}
			{metaLine}
		</span>
	);

	return (
		<Paper
			component="header"
			style={{
				padding: "12px 16px",
				borderRadius: 0,
				background: "var(--mantine-color-dark-8)",
				borderBottom: "1px solid var(--mantine-color-dark-4)",
			}}
		>
			<Group justify="space-between" wrap="nowrap" gap="xs">
				{onBack !== undefined && (
					<ActionIcon
						variant="subtle"
						color="gray"
						size="lg"
						onClick={onBack}
						aria-label={t("chat.back")}
					>
						<ArrowLeft size={20} />
					</ActionIcon>
				)}
				<div style={{ minWidth: 0, flex: 1 }}>
					{onOpenInfo === undefined ? (
						hasIdentity ? (
							<Popover
								position="bottom-start"
								withArrow
								shadow="md"
								width={280}
							>
								<Popover.Target>
									<UnstyledButton
										aria-label={describedAs}
										style={{
											display: "block",
											maxWidth: "100%",
											minWidth: 0,
											textAlign: "left",
										}}
									>
										{identityBlock}
									</UnstyledButton>
								</Popover.Target>
								<Popover.Dropdown p="sm">
									<Stack gap={4}>
										<Text fw={600} size="sm">
											{title}
										</Text>
										{username !== undefined && (
											<Text size="xs" c="dimmed">
												@{username}
											</Text>
										)}
										{isBot && (
											<Text
												size="xs"
												c={
													identity?.encryptionMode === "e2ee"
														? "teal"
														: "yellow"
												}
											>
												{warning}
											</Text>
										)}
									</Stack>
								</Popover.Dropdown>
							</Popover>
						) : (
							identityBlock
						)
					) : (
						<UnstyledButton
							aria-label={describedAs}
							onClick={onOpenInfo}
							style={{
								display: "block",
								maxWidth: "100%",
								minWidth: 0,
								textAlign: "left",
							}}
						>
							{identityBlock}
						</UnstyledButton>
					)}
				</div>
				<Group gap={4} wrap="nowrap">
					{selectionButton}
					{pinnedButton}
					{callButton}
					{onOpenSettings !== undefined && (
						<ActionIcon
							variant="subtle"
							color="gray"
							size="lg"
							onClick={onOpenSettings}
							aria-label={t("chat.settings")}
						>
							<Settings size={18} />
						</ActionIcon>
					)}
				</Group>
			</Group>
		</Paper>
	);
}
