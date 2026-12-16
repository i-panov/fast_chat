import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, pinChat, unpinChat } from "../api.ts";
import { chatsRepo } from "../db/chatsRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { webCrypto } from "../platform/crypto.ts";
import { scheduleSync } from "../sync/syncEngine.ts";
import type { Chat } from "../types/api.ts";
import { emitNotification } from "../utils/notify.ts";

const PIN_LIMIT_RE = /limit|too many/i;

function isPinLimitError(error: unknown): boolean {
	if (!(error instanceof ApiError)) return false;
	if (error.status === 409) return true;
	return PIN_LIMIT_RE.test(`${error.code ?? ""} ${error.message}`);
}

// useChatPin toggles the per-user pin of a chat row. Offline the toggle is
// optimistic plus a queued chatPin op (the drain replays it and reverts on a
// terminal refusal); online it calls the API directly with the same revert.
export function useChatPin(token: string | undefined) {
	const { t } = useTranslation();
	const pinningRef = useRef<string | null>(null);

	const togglePin = useCallback(
		async (chat: Chat): Promise<void> => {
			if (token === undefined || pinningRef.current !== null) return;
			const wasPinned = chat.pinnedAt != null;
			const previous = chat.pinnedAt ?? null;
			pinningRef.current = chat.id;
			// Optimistic: the row jumps at once, and a refusal puts it back.
			await chatsRepo.setPinnedAt(
				chat.id,
				wasPinned ? null : new Date().toISOString(),
			);
			try {
				if (typeof navigator !== "undefined" && !navigator.onLine) {
					await outboxRepo.enqueue({
						kind: "chatPin",
						opId: webCrypto.randomUUID(),
						chatId: chat.id,
						pinned: !wasPinned,
						previousPinnedAt: previous,
						createdAt: new Date().toISOString(),
						attempts: 0,
					});
					scheduleSync();
				} else {
					await (wasPinned
						? unpinChat(token, chat.id)
						: pinChat(token, chat.id));
				}
			} catch (error) {
				await chatsRepo.setPinnedAt(chat.id, previous);
				emitNotification(
					isPinLimitError(error)
						? t("chat.pinLimitReached")
						: t("chat.pinFailed"),
				);
			} finally {
				pinningRef.current = null;
			}
		},
		[token, t],
	);

	return togglePin;
}
