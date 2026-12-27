import type { Chat } from "../types/api.ts";
import { compareChats } from "../utils/chatCompare.ts";
import { getDB } from "./init.ts";
import { releaseLocalFileUrls } from "./localFileUrls.ts";
import { dropDecryptedFiles } from "./messagesRepo.ts";
import { notify } from "./notify.ts";
import type { OutboxOp, StoredChat, StoredMessage } from "./schema.ts";

function stamp(chat: Chat): StoredChat {
	return { ...chat, _updatedAt: new Date().toISOString() };
}

function pendingFileIds(op: OutboxOp): string[] {
	return "pendingFileClientIds" in op ? op.pendingFileClientIds : [];
}

// mergeServerFields keeps the per-user fields when a broadcast chat view
// arrives. The SSE events are built without a viewer, so their unreadCount is
// always 0 and pinnedAt is absent: writing them verbatim would clear every
// recipient's badge and pin on any rename or membership change. The per-user
// fields are written only by the sync delta and by local actions.
function mergeServerFields(chat: Chat, existing: StoredChat | undefined): Chat {
	if (existing === undefined) return chat;

	return {
		...chat,
		unreadCount:
			chat.unreadCount === undefined || chat.unreadCount === 0
				? existing.unreadCount
				: chat.unreadCount,
		pinnedAt: chat.pinnedAt === undefined ? existing.pinnedAt : chat.pinnedAt,
	};
}

export const chatsRepo = {
	async getAll(): Promise<StoredChat[]> {
		const db = await getDB();
		const all = await db.getAll("chats");

		return all.sort(compareChats);
	},

	async getById(id: string): Promise<StoredChat | undefined> {
		const db = await getDB();
		return db.get("chats", id);
	},

	async upsert(chat: Chat): Promise<void> {
		const db = await getDB();
		await db.put("chats", stamp(chat));
		notify();
	},

	async upsertMany(chats: Chat[]): Promise<void> {
		if (chats.length === 0) return;
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const stamped = chats.map(stamp);
		await Promise.all(stamped.map((c) => tx.store.put(c)));
		await tx.done;
		notify();
	},

	// mergeServerChat applies the chat of an SSE event without losing the
	// per-user fields (see mergeServerFields). The read and the write share one
	// transaction so a sync landing in between cannot be clobbered.
	async mergeServerChat(chat: Chat): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const existing = await tx.store.get(chat.id);
		await tx.store.put(stamp(mergeServerFields(chat, existing)));
		await tx.done;
		notify();
	},

	// setPinnedAt touches only the pin so a concurrent sync that refreshed
	// the preview and the unread badge is not reverted by an optimistic pin.
	// The read and the write share one transaction: otherwise a sync landing
	// between them would be overwritten with the stale row.
	async setPinnedAt(id: string, pinnedAt: string | null): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const existing = await tx.store.get(id);
		if (existing === undefined) {
			await tx.done;
			return;
		}
		await tx.store.put({
			...existing,
			pinnedAt,
			_updatedAt: new Date().toISOString(),
		});
		await tx.done;
		notify();
	},

	// setPinnedMessageIds touches only the pinned list in one transaction so a
	// concurrent sync that refreshed the preview, unread badge or members is
	// not reverted by a stale chat snapshot from a render closure.
	async setPinnedMessageIds(
		id: string,
		pinnedMessageIds: string[],
	): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const existing = await tx.store.get(id);
		if (existing === undefined) {
			await tx.done;
			return;
		}
		await tx.store.put({
			...existing,
			pinnedMessageIds,
			_updatedAt: new Date().toISOString(),
		});
		await tx.done;
		notify();
	},

	// setUnread clears (or refreshes) the badge of one chat without touching
	// the preview or the pin. The mark-read receipt updates it locally, and a
	// concurrent sync writing the same fields stays consistent because the
	// read and the write are one transaction.
	async setUnread(id: string, unreadCount: number): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const existing = await tx.store.get(id);
		if (existing === undefined || existing.unreadCount === unreadCount) {
			await tx.done;
			return;
		}
		await tx.store.put({
			...existing,
			unreadCount,
			_updatedAt: new Date().toISOString(),
		});
		await tx.done;
		notify();
	},

	// setName/setMembers/setAvatarUrl are the rename/member/avatar twins of
	// setPinnedAt: one transaction touches a single field so a concurrent
	// sync refreshing the preview cannot be reverted by an optimistic edit.
	// The runner uses them both for the optimistic write and for the revert
	// when the server terminally rejects the queued op.
	async setName(id: string, name: string): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const existing = await tx.store.get(id);
		if (existing === undefined) {
			await tx.done;
			return;
		}
		await tx.store.put({
			...existing,
			name,
			_updatedAt: new Date().toISOString(),
		});
		await tx.done;
		notify();
	},

	async setMembers(id: string, members: StoredChat["members"]): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const existing = await tx.store.get(id);
		if (existing === undefined) {
			await tx.done;
			return;
		}
		await tx.store.put({
			...existing,
			members,
			_updatedAt: new Date().toISOString(),
		});
		await tx.done;
		notify();
	},

	async setAvatarUrl(id: string, avatarUrl: string | undefined): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		const existing = await tx.store.get(id);
		if (existing === undefined) {
			await tx.done;
			return;
		}
		await tx.store.put({
			...existing,
			avatarUrl,
			_updatedAt: new Date().toISOString(),
		});
		await tx.done;
		notify();
	},

	async remove(id: string): Promise<void> {
		await this.removeMany([id]);
	},

	async removeMany(ids: string[]): Promise<void> {
		if (ids.length === 0) return;
		const db = await getDB();
		// One transaction keeps the invariant "no chat row means no rows of
		// that chat": a crash between five separate transactions could leave
		// messages, threads and queued sends behind a deleted chat.
		const tx = db.transaction(
			[
				"chats",
				"messages",
				"threads",
				"threadMessages",
				"outbox",
				"pendingBlobs",
			],
			"readwrite",
		);
		const chatIDs = new Set(ids);
		const filesToDrop: Array<StoredMessage["files"]> = [];

		for (const id of ids) {
			await tx.objectStore("chats").delete(id);

			// Messages and thread messages of a removed chat are unreachable
			// from the UI; keeping them would leak local preview URLs and
			// stale history when a private chat is reopened later.
			const msgCursor = await tx
				.objectStore("messages")
				.index("chatId")
				.openCursor(id);
			for (
				let cursor = msgCursor;
				cursor !== null;
				cursor = await cursor.continue()
			) {
				filesToDrop.push(cursor.value.files);
				releaseLocalFileUrls(cursor.value.files);
				await cursor.delete();
			}

			const threadMsgCursor = await tx
				.objectStore("threadMessages")
				.index("chatId")
				.openCursor(id);
			for (
				let cursor = threadMsgCursor;
				cursor !== null;
				cursor = await cursor.continue()
			) {
				filesToDrop.push(cursor.value.files);
				releaseLocalFileUrls(cursor.value.files);
				await cursor.delete();
			}

			const threadCursor = await tx
				.objectStore("threads")
				.index("chatId")
				.openCursor(id);
			for (
				let cursor = threadCursor;
				cursor !== null;
				cursor = await cursor.continue()
			) {
				await cursor.delete();
			}
		}

		const outbox = await tx.objectStore("outbox").getAll();
		for (const op of outbox) {
			if (!chatIDs.has(op.chatId)) continue;
			await tx.objectStore("outbox").delete(op.opId);
			const pending = pendingFileIds(op);
			for (const id of pending) {
				await tx.objectStore("pendingBlobs").delete(id);
			}
		}

		await tx.done;
		for (const files of filesToDrop) {
			await dropDecryptedFiles(files);
		}
		notify();
	},

	async updateMemberStatus(
		userId: string,
		online: boolean,
		lastSeenAt?: string,
	): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		let changed = false;
		// Read and write happen inside the same readwrite transaction so a
		// concurrent sync/SSE chat update between a pre-read and put cannot be
		// reverted with a stale row.
		for (
			let cursor = await tx.store.openCursor();
			cursor !== null;
			cursor = await cursor.continue()
		) {
			const chat = cursor.value;
			const memberIndex = chat.members.findIndex((m) => m.id === userId);
			if (memberIndex === -1) continue;
			const member = chat.members[memberIndex];
			// Only a direct chat carries the trail. Going online clears
			// it; going offline keeps the fresh instant from the event or
			// the one already stored. A group row is left without the
			// field even if an older build had written one.
			let seen: string | undefined;
			if (chat.type === "private") {
				seen = online ? undefined : (lastSeenAt ?? member.lastSeenAt);
			}
			if (member.online === online && member.lastSeenAt === seen) {
				continue;
			}
			chat.members[memberIndex] = {
				...member,
				online,
				lastSeenAt: seen,
			};
			chat._updatedAt = new Date().toISOString();
			await cursor.update(chat);
			changed = true;
		}
		await tx.done;
		if (changed) notify();
	},

	async updateMemberProfile(
		userId: string,
		displayName: string,
	): Promise<void> {
		const db = await getDB();
		const tx = db.transaction("chats", "readwrite");
		// Only chats carrying the member are rewritten, and a rename that
		// repeats the stored name (a retried event, several devices, a no-op
		// PATCH) writes nothing: the fan-out is what makes a rename touch
		// every device of a large group.
		let changed = false;
		for (
			let cursor = await tx.store.openCursor();
			cursor !== null;
			cursor = await cursor.continue()
		) {
			const chat = cursor.value;
			const memberIndex = chat.members.findIndex((m) => m.id === userId);
			if (memberIndex === -1) continue;
			const member = chat.members[memberIndex];
			if (member.nick === displayName && member.displayName === displayName) {
				continue;
			}
			const members = [...chat.members];
			members[memberIndex] = { ...member, nick: displayName, displayName };
			await cursor.update({
				...chat,
				members,
				_updatedAt: new Date().toISOString(),
			});
			changed = true;
		}
		await tx.done;
		if (changed) notify();
	},
};
