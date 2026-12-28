import { deleteSelectedMessages } from "@fastchat/shared/chat/chatPageActions";
import { useCallback, useState } from "react";
import { Alert } from "react-native";
import type { ChatMessage } from "../../../../app/hooks/useLiveData.ts";
import { translate } from "../../../../i18n/store.ts";

export function useMessageSelection(params: {
	chatId: string;
	userId: string;
	onDelete: (messageId: string) => Promise<void>;
	onError: (message: string) => void;
}) {
	const { chatId, userId, onDelete, onError } = params;
	const [selectionMode, setSelectionMode] = useState(false);
	const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

	const clearSelection = useCallback(() => {
		setSelectionMode(false);
		setSelectedIds(new Set());
	}, []);

	const startSelection = useCallback((messageId?: string) => {
		setSelectionMode(true);
		setSelectedIds(messageId === undefined ? new Set() : new Set([messageId]));
	}, []);

	const toggle = useCallback(
		(message: ChatMessage) => {
			if (message.fromId !== userId) return;
			setSelectedIds((current) => {
				const next = new Set(current);
				if (next.has(message.id)) next.delete(message.id);
				else next.add(message.id);
				return next;
			});
		},
		[userId],
	);

	const confirmDelete = useCallback(() => {
		if (selectedIds.size === 0) return;
		Alert.alert(
			translate("message.deleteSelectedTitle"),
			translate("message.deleteSelectedConfirm", { count: selectedIds.size }),
			[
				{ text: translate("input.cancel"), style: "cancel" },
				{
					text: translate("message.deleteSelected"),
					style: "destructive",
					onPress: () => {
						void deleteSelectedMessages(
							chatId,
							selectedIds,
							async (_chatId, messageId) => {
								await onDelete(messageId);
							},
						)
							.then(clearSelection)
							.catch((err: unknown) =>
								onError(
									err instanceof Error
										? err.message
										: translate("Delete failed"),
								),
							);
					},
				},
			],
		);
	}, [chatId, clearSelection, onDelete, onError, selectedIds]);

	return {
		selectionMode,
		selectedIds,
		startSelection,
		toggle,
		clearSelection,
		confirmDelete,
	};
}
