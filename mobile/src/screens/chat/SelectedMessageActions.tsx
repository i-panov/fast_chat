import type { Chat } from "@fastchat/shared/types/api";
import { Alert } from "react-native";
import type { ChatComposerState } from "../../app/hooks/useChatComposerState.ts";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import type { useMobileMessageActions } from "../../app/hooks/useMobileMessageActions.ts";
import { useI18n } from "../../i18n/store.ts";
import { MessageActionSheet } from "./MessageActionSheet.tsx";

interface SelectedMessageActionsProps {
	message: ChatMessage | null;
	chat?: Chat;
	userId: string;
	composer: ChatComposerState;
	actions: ReturnType<typeof useMobileMessageActions>;
	canCreateThread?: boolean;
	onCreateThread?: () => void;
	onClose: () => void;
	onChatUpdated?: (chat: Chat) => void;
}

export function SelectedMessageActions({
	message,
	chat,
	userId,
	composer,
	actions,
	canCreateThread = false,
	onCreateThread,
	onClose,
	onChatUpdated,
}: SelectedMessageActionsProps) {
	const { t } = useI18n();
	const pinned =
		message !== null && chat?.pinnedMessageIds?.includes(message.id) === true;
	const setError = composer.setError;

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
			own={message?.fromId === userId}
			pinned={pinned}
			canPin={chat !== undefined}
			canCreateThread={canCreateThread}
			onCreateThread={onCreateThread}
			onReply={() => {
				if (message === null) return;
				composer.startReply(message);
				onClose();
			}}
			onEdit={() => {
				if (message === null) return;
				composer.startEdit(message);
				onClose();
			}}
			onDelete={() => {
				if (message !== null) confirmDelete(message);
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
