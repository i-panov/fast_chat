import {
	buildEditingMessage,
	removeExistingFile,
	removeExistingLocation,
} from "@fastchat/shared/chat/editor";
import type {
	Location as ApiLocation,
	FileInfo,
} from "@fastchat/shared/types/api";
import type { EditingMessage } from "@fastchat/shared/types/chat";
import { useCallback, useState } from "react";
import { translate } from "../../i18n/store.ts";
import { readChatDraft, writeChatDraft } from "../../platform/chatDrafts.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { useMobilePendingFiles } from "./media/useMobilePendingFiles.ts";
import type { ChatMessage } from "./useLiveData.ts";
import type { useMobileMessageActions } from "./useMobileMessageActions.ts";

interface ReplyTo {
	messageId: string;
	fromNick: string;
	text: string;
	files?: FileInfo[];
	location?: ApiLocation;
}

type Editing = EditingMessage & { previousText: string };

function normalizeOutgoingText(value: string): string {
	return value.replace(/\r\n?/g, "\n").trim();
}

export function useChatComposerState(params: {
	platform: MobilePlatform;
	actions: ReturnType<typeof useMobileMessageActions>;
	chatId: string;
	draftKey?: string;
	onTyping?: (chatId: string, active: boolean) => void;
}) {
	const { platform, actions, chatId, draftKey, onTyping } = params;
	const [error, setError] = useState<string | null>(null);
	const pendingFiles = useMobilePendingFiles(platform, setError);
	const [text, setText] = useState(() => readChatDraft(draftKey));
	const [sending, setSending] = useState(false);
	const [replyTo, setReplyTo] = useState<ReplyTo | null>(null);
	const [editing, setEditing] = useState<Editing | null>(null);
	const [forwarding, setForwarding] = useState<ChatMessage | null>(null);
	const [pendingLocation, setPendingLocation] = useState<ApiLocation | null>(
		null,
	);

	const send = useCallback(async () => {
		const normalized = normalizeOutgoingText(text);
		const hasContent =
			pendingLocation !== null || pendingFiles.pendingFiles.length > 0;
		if ((normalized === "" && !hasContent) || sending) return;
		setSending(true);
		setError(null);
		try {
			if (editing !== null) {
				const ok = await actions.edit({
					messageId: editing.messageId,
					text: normalized,
					pendingFiles: pendingFiles.pendingFiles,
					filesToRemove: editing.filesToRemove,
					clearLocation: editing.location === null,
				});
				if (ok) {
					setEditing(null);
					setText("");
					writeChatDraft(draftKey, "");
					pendingFiles.clearPendingFiles();
				} else {
					setError(translate("Message was not saved"));
				}
			} else {
				const ok = await actions.send(
					normalized,
					replyTo?.messageId,
					pendingLocation ?? undefined,
					pendingFiles.pendingFiles,
				);
				if (ok) {
					setText("");
					writeChatDraft(draftKey, "");
					setReplyTo(null);
					setPendingLocation(null);
					pendingFiles.clearPendingFiles();
				} else {
					setError(translate("Message was not queued"));
				}
			}
			onTyping?.(chatId, false);
		} catch (err) {
			setError(err instanceof Error ? err.message : translate("Send failed"));
		} finally {
			setSending(false);
		}
	}, [
		actions,
		chatId,
		draftKey,
		editing,
		onTyping,
		pendingFiles,
		pendingLocation,
		replyTo?.messageId,
		sending,
		text,
	]);

	const handleTextChange = useCallback(
		(next: string) => {
			setText(next);
			if (editing === null) {
				writeChatDraft(draftKey, next);
				onTyping?.(chatId, next.trim().length > 0);
			}
		},
		[chatId, draftKey, editing, onTyping],
	);

	const startReply = useCallback((message: ChatMessage) => {
		setReplyTo({
			messageId: message.id,
			fromNick: message.fromNick,
			text: message.text,
			files: message.files,
			location: message.location,
		});
		setEditing(null);
	}, []);

	const startEdit = useCallback(
		(message: ChatMessage) => {
			setEditing({
				...buildEditingMessage({
					chatId,
					messageId: message.id,
					text: message.text,
					files: message.files,
					message,
				}),
				previousText: text,
			});
			setReplyTo(null);
			setText(message.text);
		},
		[chatId, text],
	);

	const removeEditingFile = useCallback((fileId: string) => {
		setEditing((prev) => {
			if (prev === null) return null;
			const next = removeExistingFile(prev, fileId);
			return next === null
				? null
				: { ...next, previousText: prev.previousText };
		});
	}, []);

	const removeEditingLocation = useCallback(() => {
		setEditing((prev) => {
			if (prev === null) return null;
			const next = removeExistingLocation(prev);
			return next === null
				? null
				: { ...next, previousText: prev.previousText };
		});
	}, []);

	const cancelEdit = useCallback(() => {
		if (editing === null) return;
		setText(editing.previousText);
		setEditing(null);
	}, [editing]);

	const cancelReply = useCallback(() => setReplyTo(null), []);

	return {
		text,
		sending,
		error,
		setError,
		replyTo,
		editing,
		editingFiles: editing?.files ?? [],
		editingLocation: editing?.location ?? null,
		removeEditingFile,
		removeEditingLocation,
		forwarding,
		setForwarding,
		pendingLocation,
		setPendingLocation,
		pendingFiles: pendingFiles.pendingFiles,
		pickFiles: pendingFiles.pickFiles,
		addLocalFiles: pendingFiles.addLocalFiles,
		removePendingFile: pendingFiles.removeFile,
		canSend:
			text.trim() !== "" ||
			pendingLocation !== null ||
			pendingFiles.pendingFiles.length > 0 ||
			(editing !== null &&
				((editing.files?.length ?? 0) > 0 || editing.location !== null)),
		handleTextChange,
		send,
		startReply,
		startEdit,
		cancelEdit,
		cancelReply,
	};
}

export type ChatComposerState = ReturnType<typeof useChatComposerState>;
