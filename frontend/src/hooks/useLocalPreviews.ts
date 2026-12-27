// Resolves the decrypted preview of every visible E2EE last message for the
// chat list: one batched read and one key lookup serve the whole list.
import { useEffect, useMemo, useState } from "react";
import { getDB } from "../db/init.ts";
import { subscribeToChanges } from "../db/notify.ts";
import type { StoredMessage } from "../db/schema.ts";
import {
	getMyKeyPair,
	hasLocalLock,
	isLocalLockUnlocked,
} from "../e2ee/keys.ts";
import { decryptMessage } from "../e2ee/message.ts";
import type { Chat, ChatLastMessageKind } from "../types/api.ts";
import { useIdentityTrustRevision } from "./useIdentityTrustRevision.ts";

interface LocalPreview {
	id: string;
	text?: string;
	kind?: ChatLastMessageKind;
}

// readLastMessages loads every visible E2EE last message in one transaction.
// A per-row lookup would open one IndexedDB transaction per encrypted chat on
// every list render.
async function readLastMessages(
	refs: Array<{ chatId: string; id: string }>,
): Promise<Map<string, StoredMessage>> {
	const result = new Map<string, StoredMessage>();
	if (refs.length === 0) return result;

	const db = await getDB();
	const tx = db.transaction("messages");
	for (const ref of refs) {
		const stored = await tx.store.get([ref.chatId, ref.id]);
		if (stored !== undefined) result.set(ref.id, stored);
	}
	await tx.done;
	return result;
}

function samePreview(a: LocalPreview, b: LocalPreview): boolean {
	return a.id === b.id && a.text === b.text && a.kind === b.kind;
}

// useLocalPreviews resolves the decrypted preview of every visible E2EE last
// message. One batched read and one key lookup serve the whole list, and a
// repository change re-runs the pass so a row that arrives after the render
// (fresh history, a just-synced message) replaces the placeholder.
function useLocalPreviews(
	chats: Chat[],
	userId: string,
): Map<string, LocalPreview> {
	const idsKey = useMemo(() => {
		const seen = new Set<string>();
		for (const chat of chats) {
			const last = chat.lastMessage;
			if (last?.encrypted === true) {
				seen.add(`${chat.id}\u0000${last.id}`);
			}
		}
		return [...seen].join("\n");
	}, [chats]);
	const messageRefs = useMemo(
		() =>
			idsKey === ""
				? []
				: idsKey.split("\n").map((entry) => {
						const [chatId = "", id = ""] = entry.split("\u0000");
						return { chatId, id };
					}),
		[idsKey],
	);
	const messageIds = useMemo(
		() => messageRefs.map((ref) => ref.id),
		[messageRefs],
	);
	const [previews, setPreviews] = useState<Map<string, LocalPreview>>(
		() => new Map(),
	);
	const identityTrustRevision = useIdentityTrustRevision();

	useEffect(() => {
		// Re-decrypt previews after a peer identity confirmation.
		void identityTrustRevision;
		let alive = true;

		const resolve = async () => {
			if (!alive || messageIds.length === 0) return;
			try {
				if ((await hasLocalLock()) && !isLocalLockUnlocked()) {
					if (alive) setPreviews(new Map());
					return;
				}

				const stored = await readLastMessages(messageRefs);
				if (!alive || stored.size === 0) return;

				const key = await getMyKeyPair();
				if (!alive) return;

				const next = new Map<string, LocalPreview>();
				for (const [id, message] of stored) {
					const decrypted = await decryptMessage(message, userId, key);
					if (!alive) return;
					if (decrypted.undecryptable) continue;

					const text = decrypted.text.trim();
					if (text !== "") {
						next.set(id, { id, text });
						continue;
					}
					const file = decrypted.files?.[0];
					if (file !== undefined) {
						next.set(id, { id, kind: file.fileType });
						continue;
					}
					if (decrypted.location !== undefined) {
						next.set(id, { id, kind: "location" });
					}
				}

				setPreviews((previous) => {
					const merged = new Map<string, LocalPreview>();
					for (const id of messageIds) {
						const preview = next.get(id);
						if (preview === undefined) continue;
						// Reuse the previous object when nothing changed so a
						// memoized row does not re-render for another chat.
						const prior = previous.get(id);
						merged.set(
							id,
							prior !== undefined && samePreview(prior, preview)
								? prior
								: preview,
						);
					}
					return merged;
				});
			} catch {
				// Keep the placeholder: a key or a row may be missing.
			}
		};

		void resolve();
		const unsubscribe = subscribeToChanges(() => {
			void resolve();
		});

		return () => {
			alive = false;
			unsubscribe();
		};
	}, [messageIds, messageRefs, userId, identityTrustRevision]);

	return previews;
}

export { type LocalPreview, useLocalPreviews };
