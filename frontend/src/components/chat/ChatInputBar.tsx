import type { ChatPageState } from "../../types/chat.ts";
import { resolveAuthorName } from "./bubble/MessageReplyPreview.tsx";
import { InputBar } from "./InputBar.tsx";

export function ChatInputBar({
	s,
	withTyping,
	authorNames,
}: {
	s: ChatPageState;
	withTyping?: boolean;
	authorNames?: Record<string, string>;
}) {
	return (
		<InputBar
			text={s.inputText}
			onTextChange={s.setInputText}
			onSubmit={(e) => {
				void s.handleSend(e);
			}}
			editing={s.editingMessage !== null}
			onCancelEdit={s.handleCancelEdit}
			replyToNick={resolveAuthorName(s.replyToMessage?.fromNick, authorNames)}
			replyToText={s.replyToMessage?.text}
			replyToFiles={s.replyToMessage?.files}
			onCancelReply={s.cancelReply}
			onTypingStart={
				withTyping
					? () => {
							if (s.activeChatId !== null) s.handleTyping(s.activeChatId, true);
						}
					: undefined
			}
			onTypingStop={
				withTyping
					? () => {
							if (s.activeChatId !== null)
								s.handleTyping(s.activeChatId, false);
						}
					: undefined
			}
			pendingFiles={s.pendingFiles}
			onAttachFiles={s.handleAttachFiles}
			onRemoveFile={s.handleRemoveFile}
			existingFiles={s.editingMessage?.files}
			onRemoveExistingFile={s.handleRemoveExistingFile}
			pendingLocation={s.pendingLocation}
			onOpenLocationPicker={s.openLocationPicker}
			onRemovePendingLocation={s.clearPendingLocation}
			existingLocation={s.editingMessage?.location ?? null}
			onRemoveExistingLocation={s.handleRemoveExistingLocation}
		/>
	);
}
