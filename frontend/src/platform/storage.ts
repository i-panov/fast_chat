import type { OptimisticTxPort } from "@fastchat/shared/ports/repositories";
import type { StoragePort } from "@fastchat/shared/ports/storage";
import { appendReader } from "@fastchat/shared/sync/messageStateMerges";
import type { OptimisticStoreName } from "@fastchat/shared/types/storage";
import {
	clearBackgroundSession,
	readBackgroundSession,
} from "../db/backgroundSession.ts";
import { chatsRepo } from "../db/chatsRepo.ts";
import { getActiveAccountKey, getDB, setActiveAccountKey } from "../db/init.ts";
import { messagesRepo } from "../db/messagesRepo.ts";
import { metaRepo } from "../db/metaRepo.ts";
import { outboxRepo } from "../db/outboxRepo.ts";
import { pendingBlobsRepo } from "../db/pendingBlobsRepo.ts";
import type { OptimisticTx } from "../db/schema.ts";
import { threadMessagesRepo } from "../db/threadMessagesRepo.ts";
import { threadsRepo } from "../db/threadsRepo.ts";
import {
	appendReaderToStoredMessage,
	applyReactionsStateWeb,
	applyViewCountWeb,
} from "./storageMerges.ts";

function optimisticTxPort(tx: OptimisticTx): OptimisticTxPort {
	return {
		upsertMessage: (message, status) =>
			messagesRepo.upsertInTx(tx, message, status),
		upsertThreadMessage: (message, threadId, status) =>
			threadMessagesRepo.upsertInTx(tx, message, threadId, status),
		bumpThreadCount: (threadId, delta) =>
			threadsRepo.bumpMessageCountInTx(tx, threadId, delta),
		putPendingBlobs: (blobs) => pendingBlobsRepo.putManyInTx(tx, blobs),
		enqueueOutbox: (op) => outboxRepo.enqueueInTx(tx, op),
		applyDeleteMessage: async (chatId, messageId) =>
			(await messagesRepo.applyDeleteInTx(tx, chatId, messageId)).files,
		applyDeleteThreadMessage: async (threadId, messageId) =>
			(await threadMessagesRepo.applyDeleteInTx(tx, threadId, messageId)).files,
		removeMessage: async (chatId, messageId) =>
			(await messagesRepo.removeInTx(tx, chatId, messageId)).files,
		removeThreadMessage: async (threadId, messageId) =>
			(await threadMessagesRepo.removeInTx(tx, threadId, messageId)).files,
		removeOutbox: (opId) => outboxRepo.removeInTx(tx, opId),
		deletePendingBlobs: (ids) => pendingBlobsRepo.deleteManyInTx(tx, ids),
	};
}

export const webStorage: StoragePort = {
	meta: metaRepo,
	chats: chatsRepo,
	messages: messagesRepo,
	threadMessages: threadMessagesRepo,
	threads: threadsRepo,
	outbox: outboxRepo,
	pendingBlobs: pendingBlobsRepo,
	getActiveAccountKey,
	setActiveAccountKey,
	readBackgroundSession,
	clearBackgroundSession,
	async runReadWriteTx(stores: OptimisticStoreName[], fn) {
		const db = await getDB();
		const tx = db.transaction(stores, "readwrite");
		try {
			const result = await fn(optimisticTxPort(tx));
			await tx.done;
			return result;
		} catch (err) {
			try {
				tx.abort();
			} catch {
				// The transaction already finished: nothing to roll back.
			}
			await tx.done.catch(() => undefined);
			throw err;
		}
	},
	async applyReadState(messageId, readerId, chatId) {
		await appendReaderToStoredMessage(
			messageId,
			readerId,
			appendReader,
			chatId,
		);
	},
	applyViewCount: applyViewCountWeb,
	applyReactionsState: applyReactionsStateWeb,
};
