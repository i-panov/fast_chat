/* eslint-disable max-lines -- profile, members, invites, bots and danger actions share one settings dialog. */
import {
	Alert,
	Badge,
	Button,
	CopyButton,
	Group,
	Modal,
	ScrollArea,
	Stack,
	Text,
	TextInput,
	Title,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { Check, Copy, Crown, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	ApiError,
	createInvite,
	listInvites,
	revokeInvite,
	setMemberRole,
	updateChat,
} from "../../api.ts";
import { rotateChannelKeyForChat } from "../../e2ee/channelKeys.ts";
import { useAuth } from "../../hooks/useAuth.tsx";
import type { Chat, ChatInvite } from "../../types/api.ts";
import { OnlineDot } from "../shared/OnlineDot.tsx";
import { ChannelBotAdminsSection } from "./ChannelBotAdminsSection.tsx";
import { ChannelIdSection } from "./ChannelIdSection.tsx";
import { GroupAvatarSection } from "./GroupAvatarSection.tsx";

const MAX_NAME_RUNES = 60;
const MAX_DESCRIPTION_RUNES = 255;
const HANDLE_RE = /^[a-z][a-z0-9_]{2,31}$/;

function runeLength(value: string): number {
	return Array.from(value).length;
}

function actionErrorKey(error: unknown): string {
	if (error instanceof ApiError && error.status === 409)
		return "channel.handleTaken";
	if (error instanceof ApiError && error.status === 403)
		return "error.forbidden";

	return "error.requestFailed";
}

interface Props {
	open: boolean;
	chat: Chat | null;
	onClose: () => void;
	onRefresh: () => void;
	onAddMember: (userId: string) => void | Promise<void>;
	onUploadAvatar: (file: File) => void | Promise<void>;
	onRemoveMember: (userId: string) => void | Promise<void>;
	onDelete: () => void | Promise<void>;
}

interface ProfileSectionProps {
	chat: Chat;
	canManage: boolean;
	busy: boolean;
	nameDraft: string;
	descriptionDraft: string;
	handleDraft: string;
	onNameChange: (v: string) => void;
	onDescriptionChange: (v: string) => void;
	onHandleChange: (v: string) => void;
	onSave: () => void;
}

function ChannelProfileSection({
	chat,
	canManage,
	busy,
	nameDraft,
	descriptionDraft,
	handleDraft,
	onNameChange,
	onDescriptionChange,
	onHandleChange,
	onSave,
}: ProfileSectionProps) {
	const { t } = useTranslation();

	if (!canManage) {
		return (
			<>
				<Text fw={600}>{chat.name}</Text>
				{chat.description !== undefined && (
					<Text size="sm" c="dimmed">
						{chat.description}
					</Text>
				)}
			</>
		);
	}

	return (
		<>
			<TextInput
				label={t("channel.name")}
				value={nameDraft}
				onChange={(e) => onNameChange(e.currentTarget.value)}
				error={
					runeLength(nameDraft.trim()) > MAX_NAME_RUNES
						? t("channel.nameTooLong", { max: MAX_NAME_RUNES })
						: undefined
				}
			/>
			<TextInput
				label={t("channel.description")}
				value={descriptionDraft}
				onChange={(e) => onDescriptionChange(e.currentTarget.value)}
				error={
					runeLength(descriptionDraft.trim()) > MAX_DESCRIPTION_RUNES
						? t("channel.descriptionTooLong", { max: MAX_DESCRIPTION_RUNES })
						: undefined
				}
			/>
			{chat.encryptionMode === "server" && (
				<TextInput
					label={t("channel.handle")}
					description={t("channel.handleHint")}
					value={handleDraft}
					onChange={(e) => onHandleChange(e.currentTarget.value)}
					error={
						handleDraft.trim() !== "" &&
						!HANDLE_RE.test(handleDraft.trim().toLowerCase())
							? t("channel.handleInvalid")
							: undefined
					}
					placeholder="news"
				/>
			)}
			<Group justify="flex-end">
				<Button loading={busy} onClick={onSave}>
					{t("chat.save")}
				</Button>
			</Group>
		</>
	);
}

interface MembersSectionProps {
	chat: Chat;
	myId: string;
	canManage: boolean;
	isOwner: boolean;
	busy: boolean;
	onToggleRole: (userId: string, promote: boolean) => void;
	onRemove: (userId: string) => void;
}

function ChannelMembersSection({
	chat,
	myId,
	canManage,
	isOwner,
	busy,
	onToggleRole,
	onRemove,
}: MembersSectionProps) {
	const { t } = useTranslation();

	return (
		<div>
			<Text size="sm" fw={500} mb={4}>
				{t("channel.admins")}
			</Text>
			<ScrollArea
				style={{
					maxHeight: 200,
					border: "1px solid var(--mantine-color-dark-4)",
					borderRadius: 4,
				}}
			>
				<Stack gap={0}>
					{chat.members.map((member) => {
						const memberIsOwner = member.id === chat.ownerId;
						const isAdmin =
							memberIsOwner ||
							member.role === "admin" ||
							member.role === "owner";
						return (
							<Group
								key={member.id}
								justify="space-between"
								style={{
									padding: "6px 8px",
									borderBottom: "1px solid var(--mantine-color-dark-4)",
								}}
							>
								<Group gap={6}>
									{memberIsOwner && (
										<Crown size={14} color="var(--mantine-color-yellow-5)" />
									)}
									<Text size="sm">@{member.nick}</Text>
									<OnlineDot online={member.online ?? false} />
									{!memberIsOwner && isAdmin && (
										<Badge size="xs" variant="light">
											{t("channel.admin")}
										</Badge>
									)}
								</Group>
								<Group gap={4}>
									{isOwner && !memberIsOwner && (
										<Button
											size="xs"
											variant="subtle"
											loading={busy}
											onClick={() => onToggleRole(member.id, !isAdmin)}
										>
											{isAdmin ? t("channel.demote") : t("channel.promote")}
										</Button>
									)}
									{canManage && !memberIsOwner && member.id !== myId && (
										<Button
											size="xs"
											variant="subtle"
											color="red"
											loading={busy}
											onClick={() => onRemove(member.id)}
										>
											<X size={14} />
										</Button>
									)}
								</Group>
							</Group>
						);
					})}
				</Stack>
			</ScrollArea>
		</div>
	);
}

interface InvitesSectionProps {
	invites: ChatInvite[];
	busy: boolean;
	onCreate: () => void;
	onRevoke: (token: string) => void;
}

function inviteUrl(token: string): string {
	return `${window.location.origin}/join/${token}`;
}

function ChannelInvitesSection({
	invites,
	busy,
	onCreate,
	onRevoke,
}: InvitesSectionProps) {
	const { t } = useTranslation();

	return (
		<div>
			<Group justify="space-between" mb={4}>
				<Title order={6}>{t("channel.invites")}</Title>
				<Button size="xs" loading={busy} onClick={onCreate}>
					{t("channel.createInvite")}
				</Button>
			</Group>
			{invites.length === 0 ? (
				<Text size="sm" c="dimmed">
					{t("channel.noInvites")}
				</Text>
			) : (
				<Stack gap={4}>
					{invites.map((invite) => (
						<Group key={invite.token} justify="space-between" wrap="nowrap">
							<Text size="xs" ff="monospace" truncate>
								{inviteUrl(invite.token)}
							</Text>
							<Group gap={4} wrap="nowrap">
								<CopyButton value={inviteUrl(invite.token)}>
									{({ copied, copy }) => (
										<Button
											size="xs"
											variant="default"
											onClick={copy}
											aria-label={t("channel.copyInvite")}
										>
											{copied ? <Check size={14} /> : <Copy size={14} />}
										</Button>
									)}
								</CopyButton>
								<Button
									size="xs"
									color="red"
									variant="subtle"
									loading={busy}
									onClick={() => onRevoke(invite.token)}
								>
									{t("channel.revokeInvite")}
								</Button>
							</Group>
						</Group>
					))}
				</Stack>
			)}
		</div>
	);
}

// eslint-disable-next-line max-lines-per-function -- the dialog owns all channel settings sections.
export function ChannelSettingsModal({
	open,
	chat,
	onClose,
	onRefresh,
	onAddMember,
	onUploadAvatar,
	onRemoveMember,
	onDelete,
}: Props) {
	const { t } = useTranslation();
	const { activeAccount } = useAuth();
	const fullScreen = useMediaQuery("(max-width: 48em)") === true;
	const token = activeAccount?.token;
	const myId = activeAccount?.user.id ?? "";

	const [nameDraft, setNameDraft] = useState("");
	const [descriptionDraft, setDescriptionDraft] = useState("");
	const [handleDraft, setHandleDraft] = useState("");
	const [invites, setInvites] = useState<ChatInvite[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [confirming, setConfirming] = useState<"leave" | "delete" | null>(null);

	const chatId = chat?.id;
	const isOwner = chat !== null && chat.ownerId === myId;
	const canManage =
		chat !== null &&
		(isOwner || chat.myRole === "admin" || chat.myRole === "owner");

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset effect intentionally keyed by chat/open switch.
	useEffect(() => {
		if (!open || chat === null) return;
		setNameDraft(chat.name);
		setDescriptionDraft(chat.description ?? "");
		setHandleDraft(chat.username ?? "");
		setError(null);
		setConfirming(null);
	}, [chatId, open]);

	// Invites are an admin fact; loading them for a subscriber would just
	// produce a 403.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reload keyed by chat and role.
	useEffect(() => {
		if (!open || chat === null || !canManage || token === undefined) {
			setInvites([]);
			return;
		}
		let cancelled = false;
		listInvites(token, chat.id)
			.then((result) => {
				if (!cancelled) {
					// The server keeps revoked invites for old-link diagnostics,
					// but the settings list only shows usable links.
					setInvites(
						result.invites.filter((invite) => invite.revokedAt == null),
					);
				}
			})
			.catch(() => {
				if (!cancelled) setInvites([]);
			});

		return () => {
			cancelled = true;
		};
	}, [chatId, open, canManage, token]);

	if (chat === null) return null;

	async function run(action: () => void | Promise<void>): Promise<boolean> {
		setBusy(true);
		setError(null);
		try {
			await action();
			onRefresh();
			return true;
		} catch (err) {
			setError(t(actionErrorKey(err)));
			return false;
		} finally {
			setBusy(false);
		}
	}

	async function confirmDangerAction() {
		const action = confirming;
		if (action === null) return;
		if (action === "delete") {
			const ok = await run(() => onDelete());
			if (ok) setConfirming(null);
			return;
		}
		// Leaving must wait for the server answer before closing: otherwise
		// a refusal is invisible and the dialog disappears with the error.
		const ok = await run(() => onRemoveMember(myId));
		if (ok) {
			setConfirming(null);
			onClose();
		}
	}

	const saveProfile = () =>
		run(async () => {
			if (token === undefined || chat === null) return;
			const name = nameDraft.trim();
			await updateChat(token, chat.id, {
				...(name !== chat.name && name !== "" ? { name } : {}),
				description: descriptionDraft.trim(),
				...(chat.encryptionMode === "server"
					? { username: handleDraft.trim().toLowerCase() }
					: {}),
			});
		});

	return (
		<Modal
			opened={open}
			onClose={onClose}
			title={t("channel.settings")}
			size="md"
			fullScreen={fullScreen}
			centered
		>
			<Stack gap="md">
				{error !== null && <Alert color="red">{error}</Alert>}
				{canManage && (
					<GroupAvatarSection
						chat={chat}
						token={token}
						isOwner={canManage}
						onUploadAvatar={onUploadAvatar}
					/>
				)}
				<ChannelProfileSection
					chat={chat}
					canManage={canManage}
					busy={busy}
					nameDraft={nameDraft}
					descriptionDraft={descriptionDraft}
					handleDraft={handleDraft}
					onNameChange={setNameDraft}
					onDescriptionChange={setDescriptionDraft}
					onHandleChange={setHandleDraft}
					onSave={() => {
						void saveProfile();
					}}
				/>
				{canManage && <ChannelIdSection chat={chat} />}
				<ChannelMembersSection
					chat={chat}
					myId={myId}
					canManage={canManage}
					isOwner={isOwner}
					busy={busy}
					onToggleRole={(userId, promote) => {
						void run(async () => {
							if (token === undefined) return;
							const { chat: updated } = await setMemberRole(
								token,
								chat.id,
								userId,
								promote ? "admin" : "subscriber",
							);
							await rotateChannelKeyForChat(token, updated, myId);
						});
					}}
					onRemove={(userId) => {
						const member = chat.members.find((m) => m.id === userId);
						if (
							!window.confirm(
								t("channel.removeMemberConfirm", {
									nick: member?.nick ?? userId,
								}),
							)
						) {
							return;
						}
						void run(() => onRemoveMember(userId));
					}}
				/>
				{canManage && (
					<ChannelBotAdminsSection
						chat={chat}
						token={token}
						busy={busy}
						onAddBot={(botId) => {
							void run(() => onAddMember(botId));
						}}
					/>
				)}
				{canManage && (
					<ChannelInvitesSection
						invites={invites}
						busy={busy}
						onCreate={() => {
							void run(async () => {
								if (token === undefined) return;
								const result = await createInvite(token, chat.id, {});
								setInvites((prev) => [result.invite, ...prev]);
							});
						}}
						onRevoke={(inviteToken) => {
							void run(async () => {
								if (token === undefined) return;
								await revokeInvite(token, chat.id, inviteToken);
								setInvites((prev) =>
									prev.filter((i) => i.token !== inviteToken),
								);
							});
						}}
					/>
				)}
				{confirming === null ? (
					<Group justify="flex-end">
						{!isOwner && (
							<Button
								color="orange"
								variant="default"
								loading={busy}
								onClick={() => setConfirming("leave")}
							>
								{t("channel.leave")}
							</Button>
						)}
						{isOwner && (
							<Button
								color="red"
								variant="default"
								loading={busy}
								onClick={() => setConfirming("delete")}
							>
								{t("channel.deleteChannel")}
							</Button>
						)}
					</Group>
				) : (
					<Group justify="flex-end">
						<Text size="sm" c={confirming === "delete" ? "red" : "orange"}>
							{confirming === "delete"
								? t("channel.deleteConfirm", { name: chat.name })
								: t("channel.leaveConfirm", { name: chat.name })}
						</Text>
						<Button
							color={confirming === "delete" ? "red" : "orange"}
							size="xs"
							loading={busy}
							onClick={() => {
								void confirmDangerAction();
							}}
						>
							{confirming === "delete"
								? t("channel.deleteChannel")
								: t("channel.leave")}
						</Button>
						<Button
							variant="default"
							size="xs"
							disabled={busy}
							onClick={() => setConfirming(null)}
						>
							{t("accounts.cancel")}
						</Button>
					</Group>
				)}
			</Stack>
		</Modal>
	);
}
