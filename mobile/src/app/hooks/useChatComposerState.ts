import type { Location as ApiLocation } from "@fastchat/shared/types/api";
import { useCallback, useState } from "react";
import { translate } from "../../i18n/store.ts";
import type { MobilePlatform } from "../../platform/runtime.ts";
import { useMobilePendingFiles } from "./media/useMobilePendingFiles.ts";
import type { ChatMessage } from "./useLiveData.ts";
import type { useMobileMessageActions } from "./useMobileMessageActions.ts";

interface ReplyTo {
	messageId: string;
	fromNick: string;
	text: string;
}

interface Editing {
	messageId: string;
	previousText: string;
}

export function useChatComposerState(params: {
	platform: MobilePlatform;
	actions: ReturnType<typeof useMobileMessageActions>;
	chatId: string;
	onTyping?: (chatId: string, active: boolean) => void;
}) {
	const { platform, actions, chatId, onTyping } = params;
	const [error, setError] = useState<string | null>(null);
	const pendingFiles = useMobilePendingFiles(platform, setError);
	const [text, setText] = useState("");
	const [sending, setSending] = useState(false);
	const [replyTo, setReplyTo] = useState<ReplyTo | null>(null);
	const [editing, setEditing] = useState<Editing | null>(null);
	const [forwarding, setForwarding] = useState<ChatMessage | null>(null);
	const [pendingLocation, setPendingLocation] = useState<ApiLocation | null>(
		null,
	);

	const send = useCallback(async () => {
		const trimmed = text.trim();
		const hasContent =
			pendingLocation !== null || pendingFiles.pendingFiles.length > 0;
		if ((trimmed === "" && !hasContent) || sending) return;
		setSending(true);
		setError(null);
		try {
			if (editing !== null) {
				const ok = await actions.edit(
					editing.messageId,
					trimmed,
					pendingFiles.pendingFiles,
				);
				if (ok) {
					setEditing(null);
					setText("");
					pendingFiles.clearPendingFiles();
				} else {
					setError(translate("Message was not saved"));
				}
			} else {
				const ok = await actions.send(
					trimmed,
					replyTo?.messageId,
					pendingLocation ?? undefined,
					pendingFiles.pendingFiles,
				);
				if (ok) {
					setText("");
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
			if (editing === null) onTyping?.(chatId, next.trim().length > 0);
		},
		[chatId, editing, onTyping],
	);

	const startReply = useCallback((message: ChatMessage) => {
		setReplyTo({
			messageId: message.id,
			fromNick: message.fromNick,
			text: message.text,
		});
		setEditing(null);
	}, []);

	const startEdit = useCallback(
		(message: ChatMessage) => {
			setEditing({ messageId: message.id, previousText: text });
			setReplyTo(null);
			setText(message.text);
		},
		[text],
	);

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
			pendingFiles.pendingFiles.length > 0,
		handleTextChange,
		send,
		startReply,
		startEdit,
		cancelEdit,
		cancelReply,
	};
}

export type ChatComposerState = ReturnType<typeof useChatComposerState>;
