import { blockUser } from "@fastchat/shared/api";
import { fetchServerConfig } from "@fastchat/shared/config/serverConfig";
import type { Chat, FileInfo } from "@fastchat/shared/types/api";
import * as Clipboard from "expo-clipboard";
import { File as ExpoFile } from "expo-file-system";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { materializeAttachment } from "../../app/hooks/media/useMobileAttachment.ts";
import type { ChatComposerState } from "../../app/hooks/useChatComposerState.ts";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import type { useMobileMessageActions } from "../../app/hooks/useMobileMessageActions.ts";
import { useI18n } from "../../i18n/store.ts";
import { MessageActionSheet } from "./MessageActionSheet.tsx";
import { useMessageFileActions } from "./parts/hooks/useMessageFileActions.ts";

interface SelectedMessageActionsProps {
	message: ChatMessage | null;
	chat?: Chat;
	userId: string;
	composer: ChatComposerState;
	token: string;
	actions: ReturnType<typeof useMobileMessageActions>;
	canCreateThread?: boolean;
	canPin?: boolean;
	onCreateThread?: () => void;
	onStartSelection?: (messageId: string) => void;
	onClose: () => void;
	onChatUpdated?: (chat: Chat) => void;
}

function isWithinTTL(
	createdAt: string,
	ttlSeconds: number,
	nowMs: number,
): boolean {
	if (ttlSeconds === 0) return true;
	if (ttlSeconds < 0) return false;
	const created = Date.parse(createdAt);
	if (Number.isNaN(created)) return true;
	return nowMs - created <= ttlSeconds * 1000;
}

function imageFileOf(message: ChatMessage | null): FileInfo | undefined {
	return message?.files?.find(
		(file) => file.fileType === "photo" || file.mimeType.startsWith("image/"),
	);
}

async function copyImageToClipboard(params: {
	token: string;
	userId: string;
	message: ChatMessage;
	file: FileInfo;
}): Promise<void> {
	const uri = await materializeAttachment(params);
	const base64 = await new ExpoFile(uri).base64();
	await Clipboard.setImageAsync(base64);
}

export function SelectedMessageActions({
	message,
	chat,
	userId,
	token,
	composer,
	actions,
	canCreateThread = false,
	canPin = false,
	onCreateThread,
	onStartSelection,
	onClose,
	onChatUpdated,
}: SelectedMessageActionsProps) {
	const { t } = useI18n();
	const [editTTL, setEditTTL] = useState(0);
	const [deleteTTL, setDeleteTTL] = useState(0);
	useEffect(() => {
		let alive = true;
		void fetchServerConfig().then((config) => {
			if (!alive || config === null) return;
			setEditTTL(config.messageEditTTL ?? 0);
			setDeleteTTL(config.messageDeleteTTL ?? 0);
		});
		return () => {
			alive = false;
		};
	}, []);
	const nowMs = Date.now();
	const own = message?.fromId === userId;
	const settled = message !== null && message.status === "sent";
	const canEdit =
		message !== null &&
		own &&
		settled &&
		isWithinTTL(message.createdAt, editTTL, nowMs);
	const canDelete =
		message !== null &&
		own &&
		(message.status === "queued" ||
			message.status === "failed" ||
			isWithinTTL(message.createdAt, deleteTTL, nowMs));
	const canBlock =
		message !== null &&
		!own &&
		message.fromId !== "" &&
		message.status === "sent";
	const imageFile = imageFileOf(message);
	const pinned =
		message !== null && chat?.pinnedMessageIds?.includes(message.id) === true;
	const setError = composer.setError;

	const fileActions = useMessageFileActions({
		message,
		token,
		userId,
		onClose,
	});

	function confirmDelete(target: ChatMessage): void {
		Alert.alert(
			t("Delete message?"),
			t("This removes the message for everyone."),
			[
				{ text: t("Cancel"), style: "cancel" },
				{
					text: t("Delete"),
					style: "destructive",
					onPress: () => {
						void actions
							.remove(target.id)
							.then(onClose)
							.catch((err: unknown) =>
								setError(
									err instanceof Error ? err.message : t("Delete failed"),
								),
							);
					},
				},
			],
		);
	}

	return (
		<MessageActionSheet
			message={message}
			own={own === true}
			canEdit={canEdit}
			canDelete={canDelete}
			pinned={pinned}
			canPin={canPin && chat !== undefined}
			canCreateThread={canCreateThread}
			onCreateThread={onCreateThread}
			canCopy={
				message !== null && (message.text !== "" || imageFile !== undefined)
			}
			canBlock={canBlock}
			canSelect={
				message !== null && own === true && onStartSelection !== undefined
			}
			{...fileActions}
			onCopy={() => {
				if (message === null) return;
				if (imageFile !== undefined) {
					void copyImageToClipboard({
						token,
						userId,
						message,
						file: imageFile,
					})
						.catch(() => setError(t("message.copyImageFailed")))
						.finally(onClose);
					return;
				}
				void Clipboard.setStringAsync(message.text)
					.catch(() => setError(t("message.copyTextFailed")))
					.finally(onClose);
			}}
			onBlock={() => {
				if (message === null || !canBlock) return;
				const target = message;
				Alert.alert(
					t("Block this user?"),
					t("They will no longer be able to message or call you."),
					[
						{ text: t("Cancel"), style: "cancel" },
						{
							text: t("Block user"),
							style: "destructive",
							onPress: () => {
								void blockUser(token, target.fromId)
									.then(() => {
										Alert.alert(t("User blocked"));
									})
									.catch((err: unknown) => {
										Alert.alert(
											t("Request failed"),
											err instanceof Error ? err.message : undefined,
										);
									})
									.finally(onClose);
							},
						},
					],
				);
			}}
			onSelect={() => {
				if (message !== null) onStartSelection?.(message.id);
				onClose();
			}}
			onReply={() => {
				if (message === null) return;
				composer.startReply(message);
				onClose();
			}}
			onEdit={() => {
				if (message === null || !canEdit) return;
				composer.startEdit(message);
				onClose();
			}}
			onDelete={() => {
				if (message !== null && canDelete) confirmDelete(message);
			}}
			onPin={() => {
				if (message === null || chat === undefined) return;
				void actions
					.togglePin(chat, message.id)
					.then((next) => {
						if (next !== null) onChatUpdated?.(next);
						onClose();
					})
					.catch((err: unknown) =>
						setError(err instanceof Error ? err.message : t("Pin failed")),
					);
			}}
			onForward={() => {
				if (message !== null) composer.setForwarding(message);
				onClose();
			}}
			onRetry={() => {
				if (message === null) return;
				void actions
					.retry(message.id)
					.catch((err: unknown) =>
						setError(err instanceof Error ? err.message : t("Retry failed")),
					);
			}}
			onCancel={() => {
				if (message === null) return;
				void actions
					.cancel(message.id)
					.then(onClose)
					.catch((err: unknown) =>
						setError(err instanceof Error ? err.message : t("Cancel failed")),
					);
			}}
			onReact={(emoji) => {
				if (message !== null) void actions.toggleReaction(message, emoji);
			}}
			onClose={onClose}
		/>
	);
}
