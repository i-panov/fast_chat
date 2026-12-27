/* eslint-disable max-lines, max-lines-per-function, sonarjs/no-duplicate-string -- SQLite adapter implements the complete StoragePort contract. */
import type { OptimisticTxPort } from "@fastchat/shared/ports/repositories";
import type {
	BackgroundSession,
	StoragePort,
} from "@fastchat/shared/ports/storage";
import { appendReader } from "@fastchat/shared/sync/messageStateMerges";
import type {
	Chat,
	FileInfo,
	Message,
	ReactionSummary,
	Thread,
} from "@fastchat/shared/types/api";
import type {
	OptimisticStoreName,
	OutboxOp,
	PendingBlob,
	StoredChat,
	StoredMessage,
	StoredStatus,
	StoredThread,
	StoredThreadMessage,
	StoredThreadStatus,
} from "@fastchat/shared/types/storage";
import { compareChats } from "@fastchat/shared/utils/chatOrder";
import { compareByCreatedAt } from "@fastchat/shared/utils/ordering";
import type { SecureValueStore } from "./authStorage.ts";
import type { MetaCipher } from "./metaCipher.ts";
import { writeBytesToCacheFile } from "./mobileFile.ts";

export type SqliteValue = string | number | null | Uint8Array;
export interface SqliteRunResult {
	changes: number;
}

// Minimal SQLite surface shared by expo-sqlite and the node:sqlite test
// backend. Transactions must route every statement through the transaction
// executor they hand to the callback.
export interface SqliteExecutor {
	execAsync(sql: string): Promise<void>;
	runAsync(sql: string, params?: SqliteValue[]): Promise<SqliteRunResult>;
	getAllAsync<T>(sql: string, params?: SqliteValue[]): Promise<T[]>;
	getFirstAsync<T>(sql: string, params?: SqliteValue[]): Promise<T | null>;
	withTransaction<T>(task: (tx: SqliteExecutor) => Promise<T>): Promise<T>;
}

export interface SqliteDatabaseProvider {
	open(name: string): Promise<SqliteExecutor>;
	deleteDatabase?(name: string): Promise<void>;
}

export interface SqliteStorageOptions {
	onChange?: () => void;
	releaseFiles?: (files: FileInfo[] | undefined) => void;
	dropReplacedFiles?: (
		previous: FileInfo[] | undefined,
		next: FileInfo[] | undefined,
	) => void;
	dropDecryptedFiles?: (files: FileInfo[] | undefined) => Promise<void>;
	// Background outbox needs the session token while the UI process is dead.
	// Production passes SecureStore so the token never lands in plaintext SQLite.
	backgroundTokenStore?: SecureValueStore;
	// metaCipher encrypts meta values (E2EE private keys, histories, aliases)
	// at rest with a key kept in SecureStore.
	metaCipher?: MetaCipher;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (id TEXT NOT NULL, chat_id TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (chat_id, id));
CREATE INDEX IF NOT EXISTS messages_chat_id ON messages (chat_id);
CREATE TABLE IF NOT EXISTS thread_messages (id TEXT NOT NULL, thread_id TEXT NOT NULL, chat_id TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (chat_id, id));
CREATE INDEX IF NOT EXISTS thread_messages_thread_id ON thread_messages (thread_id);
CREATE INDEX IF NOT EXISTS thread_messages_chat_id ON thread_messages (chat_id);
CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY NOT NULL, chat_id TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS threads_chat_id ON threads (chat_id);
CREATE TABLE IF NOT EXISTS outbox (op_id TEXT PRIMARY KEY NOT NULL, chat_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS outbox_chat_id ON outbox (chat_id);
CREATE TABLE IF NOT EXISTS pending_blobs (id TEXT PRIMARY KEY NOT NULL, meta TEXT NOT NULL, bytes BLOB NOT NULL);
`;

const BACKGROUND_SCHEMA_SQL =
	"CREATE TABLE IF NOT EXISTS background_session (slot TEXT PRIMARY KEY NOT NULL, account_key TEXT NOT NULL);";

const BACKGROUND_NAME = "fastchat_background";
const BACKGROUND_TOKEN_KEY = "fastchat.backgroundSessionToken";

async function tablePrimaryKey(
	db: SqliteExecutor,
	table: string,
): Promise<string[]> {
	const rows = await db.getAllAsync<{ name: string; pk: number }>(
		`PRAGMA table_info(${table})`,
	);
	return rows
		.filter((row) => Number(row.pk) > 0)
		.sort((a, b) => Number(a.pk) - Number(b.pk))
		.map((row) => row.name);
}

async function tableColumns(
	db: SqliteExecutor,
	table: string,
): Promise<string[]> {
	const rows = await db.getAllAsync<{ name: string }>(
		`PRAGMA table_info(${table})`,
	);
	return rows.map((row) => row.name);
}

async function migrateCompositePrimaryKey(
	db: SqliteExecutor,
	table: "messages" | "thread_messages",
): Promise<void> {
	const primaryKey = await tablePrimaryKey(db, table);
	if (primaryKey.length === 0) return;
	if (primaryKey.includes("chat_id") && primaryKey.includes("id")) return;
	await db.withTransaction(async (tx) => {
		if (table === "messages") {
			await tx.execAsync(
				"CREATE TABLE messages_pk (id TEXT NOT NULL, chat_id TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (chat_id, id));",
			);
			await tx.execAsync(
				"INSERT OR REPLACE INTO messages_pk (id, chat_id, updated_at, data) SELECT id, chat_id, updated_at, data FROM messages;",
			);
		} else {
			await tx.execAsync(
				"CREATE TABLE thread_messages_pk (id TEXT NOT NULL, thread_id TEXT NOT NULL, chat_id TEXT NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (chat_id, id));",
			);
			await tx.execAsync(
				"INSERT OR REPLACE INTO thread_messages_pk (id, thread_id, chat_id, updated_at, data) SELECT id, thread_id, chat_id, updated_at, data FROM thread_messages;",
			);
		}
		await tx.execAsync(`DROP TABLE ${table};`);
		await tx.execAsync(`ALTER TABLE ${table}_pk RENAME TO ${table};`);
		if (table === "messages") {
			await tx.execAsync(
				"CREATE INDEX IF NOT EXISTS messages_chat_id ON messages (chat_id);",
			);
		} else {
			await tx.execAsync(
				"CREATE INDEX IF NOT EXISTS thread_messages_thread_id ON thread_messages (thread_id);",
			);
			await tx.execAsync(
				"CREATE INDEX IF NOT EXISTS thread_messages_chat_id ON thread_messages (chat_id);",
			);
		}
	});
}

async function migrateOutboxChatId(db: SqliteExecutor): Promise<void> {
	const columns = await tableColumns(db, "outbox");
	if (columns.length === 0 || columns.includes("chat_id")) return;
	await db.withTransaction(async (tx) => {
		await tx.execAsync(
			"ALTER TABLE outbox ADD COLUMN chat_id TEXT NOT NULL DEFAULT '';",
		);
		await tx.execAsync(
			"UPDATE outbox SET chat_id = COALESCE(json_extract(data, '$.chatId'), '');",
		);
		await tx.execAsync(
			"CREATE INDEX IF NOT EXISTS outbox_chat_id ON outbox (chat_id);",
		);
	});
}

async function migrateAccountSchema(db: SqliteExecutor): Promise<void> {
	await migrateCompositePrimaryKey(db, "messages");
	await migrateCompositePrimaryKey(db, "thread_messages");
	await migrateOutboxChatId(db);
}

async function migrateBackgroundSchema(db: SqliteExecutor): Promise<void> {
	const columns = await tableColumns(db, "background_session");
	if (columns.length === 0 || !columns.includes("token")) return;
	// Legacy plaintext token column: migrate only the account key. The token
	// is rewritten to SecureStore on the next foreground session sync.
	let accountKey = "";
	try {
		const row = await db.getFirstAsync<{ account_key: string }>(
			"SELECT account_key FROM background_session WHERE slot = 'active'",
		);
		accountKey = row?.account_key ?? "";
	} catch {
		accountKey = "";
	}
	await db.withTransaction(async (tx) => {
		await tx.execAsync("DROP TABLE background_session;");
		await tx.execAsync(BACKGROUND_SCHEMA_SQL);
		if (accountKey !== "") {
			await tx.runAsync(
				"INSERT OR REPLACE INTO background_session (slot, account_key) VALUES ('active', ?)",
				[accountKey],
			);
		}
	});
	try {
		// Scrub the dropped plaintext token from free pages/WAL as well.
		await db.execAsync("VACUUM;");
		await db.execAsync("PRAGMA wal_checkpoint(TRUNCATE);");
	} catch {
		// Best-effort on older SQLite builds.
	}
}

function accountDatabaseName(key: string | null): string {
	return `fastchat_${encodeURIComponent(key ?? "anon")}`;
}

function memorySecureStore(): SecureValueStore {
	const values = new Map<string, string>();
	return {
		async getItem(key) {
			return values.get(key) ?? null;
		},
		async setItem(key, value) {
			values.set(key, value);
		},
		async deleteItem(key) {
			values.delete(key);
		},
	};
}

function json(value: unknown): string {
	const encoded = JSON.stringify(value);
	return encoded === undefined ? "null" : encoded;
}

function parseJson<T>(raw: string): T {
	return JSON.parse(raw) as T;
}

function stampChat(chat: Chat): StoredChat {
	return { ...chat, _updatedAt: new Date().toISOString() };
}

function stampThread(thread: Thread): StoredThread {
	return { ...thread, _updatedAt: new Date().toISOString() };
}

function stampMessage(message: Message, status: StoredStatus): StoredMessage {
	return { ...message, status, _updatedAt: new Date().toISOString() };
}

function stampThreadMessage(
	message: Message,
	threadId: string,
	status: StoredThreadStatus,
): StoredThreadMessage {
	return {
		...message,
		threadId,
		status,
		_updatedAt: new Date().toISOString(),
	};
}

function buildStoredMessage(
	existing: StoredMessage | undefined,
	message: Message,
	status?: StoredStatus,
): StoredMessage {
	const createdAt = existing?.createdAt ?? message.createdAt;
	const resolvedStatus =
		status ??
		(existing !== undefined &&
		(existing.status === "queued" || existing.status === "failed")
			? existing.status
			: "sent");
	const deliveryStatus =
		existing?.deliveryStatus === "read"
			? "read"
			: (message.deliveryStatus ?? existing?.deliveryStatus);
	const readBy =
		existing?.readBy && existing.readBy.length > 0
			? existing.readBy
			: message.readBy;
	const viewCount = Math.max(existing?.viewCount ?? 0, message.viewCount ?? 0);
	return {
		...stampMessage(message, resolvedStatus),
		createdAt,
		deliveryStatus,
		readBy,
		viewCount: viewCount > 0 ? viewCount : undefined,
	};
}

function unionReadBy(
	existing: string[] | undefined,
	incoming: string[] | undefined,
): string[] | undefined {
	if (
		(existing === undefined || existing.length === 0) &&
		(incoming === undefined || incoming.length === 0)
	) {
		return incoming;
	}
	return [...new Set([...(existing ?? []), ...(incoming ?? [])])];
}

function buildStoredThreadMessage(
	existing: StoredThreadMessage | undefined,
	message: Message,
	threadId: string,
	status?: StoredThreadStatus,
): StoredThreadMessage {
	const createdAt = existing?.createdAt ?? message.createdAt;
	const resolvedStatus =
		status ??
		(existing !== undefined &&
		(existing.status === "queued" || existing.status === "failed")
			? existing.status
			: "sent");
	const deliveryStatus =
		existing?.deliveryStatus === "read"
			? "read"
			: (message.deliveryStatus ?? existing?.deliveryStatus);
	const readBy = unionReadBy(existing?.readBy, message.readBy);
	const viewCount = Math.max(existing?.viewCount ?? 0, message.viewCount ?? 0);
	return {
		...stampThreadMessage(message, threadId, resolvedStatus),
		createdAt,
		deliveryStatus,
		readBy,
		viewCount: viewCount > 0 ? viewCount : undefined,
	};
}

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

function sameReactions(
	left: ReactionSummary[] | undefined,
	right: ReactionSummary[] | undefined,
): boolean {
	const a = new Map((left ?? []).map((item) => [item.emoji, item]));
	const b = new Map((right ?? []).map((item) => [item.emoji, item]));
	if (a.size !== b.size) return false;
	for (const [emoji, item] of b) {
		const other = a.get(emoji);
		if (
			other === undefined ||
			other.count !== item.count ||
			other.me !== item.me
		) {
			return false;
		}
	}
	return true;
}

function pendingFileIds(op: OutboxOp): string[] {
	return "pendingFileClientIds" in op ? op.pendingFileClientIds : [];
}

function toBytes(value: unknown): Uint8Array {
	if (value instanceof Uint8Array) return value;
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	if (ArrayBuffer.isView(value)) {
		return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
	}
	return new Uint8Array(0);
}

async function blobBytes(blob: Blob): Promise<Uint8Array> {
	return new Uint8Array(await blob.arrayBuffer());
}

export interface MobileStorage extends StoragePort {
	setBackgroundSession(session: BackgroundSession | null): void;
	deleteAccountDatabase(accountKey: string): Promise<void>;
}

export function createSqliteStorage(
	provider: SqliteDatabaseProvider,
	options: SqliteStorageOptions = {},
): MobileStorage {
	const notify = options.onChange ?? (() => {});
	const releaseFiles = options.releaseFiles ?? (() => {});
	const dropReplaced = options.dropReplacedFiles ?? (() => {});
	const dropDecrypted = options.dropDecryptedFiles ?? (async () => {});
	const backgroundTokens: SecureValueStore =
		options.backgroundTokenStore ?? memorySecureStore();
	const metaCipher = options.metaCipher;

	let activeKey: string | null = null;
	const databases = new Map<string, Promise<SqliteExecutor>>();
	let backgroundDb: Promise<SqliteExecutor> | null = null;

	// expo-sqlite in delete-journal mode fails concurrent writers with
	// SQLITE_BUSY ("database is locked"): sync writes chat history while
	// recovery writes key meta in the same account DB.
	//
	// Write-only serialization: only mutating statements (runAsync /
	// execAsync with DML/DDL and whole transactions) go through the
	// per-DB queue; reads go direct so a long sync write can never block
	// the chat list read (which previously deadlocked cold starts into
	// an eternal "syncing" + empty list). Busy errors retry with backoff.
	const dbQueues = new Map<string, Promise<void>>();

	function isWriteSql(sql: string): boolean {
		const trimmed = sql.trim().toUpperCase();
		return (
			trimmed.startsWith("INSERT") ||
			trimmed.startsWith("UPDATE") ||
			trimmed.startsWith("DELETE") ||
			trimmed.startsWith("REPLACE") ||
			trimmed.startsWith("CREATE") ||
			trimmed.startsWith("DROP") ||
			trimmed.startsWith("ALTER") ||
			trimmed.startsWith("VACUUM")
		);
	}

	function isLockedError(error: unknown): boolean {
		if (!(error instanceof Error)) return false;
		const message = error.message.toLowerCase();
		return (
			message.includes("database is locked") ||
			message.includes("database table is locked") ||
			message.includes("sqlite_busy") ||
			message.includes("error code 5")
		);
	}

	async function withBusyRetry<T>(task: () => Promise<T>): Promise<T> {
		let lastError: unknown = null;
		for (let attempt = 0; attempt < 6; attempt += 1) {
			try {
				return await task();
			} catch (error) {
				if (!isLockedError(error)) throw error;
				lastError = error;
				await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
			}
		}
		throw lastError instanceof Error
			? lastError
			: new Error("database is locked");
	}

	function enqueueDb<T>(name: string, task: () => Promise<T>): Promise<T> {
		const previous = dbQueues.get(name) ?? Promise.resolve();
		const run = previous.then(
			() => withBusyRetry(task),
			() => withBusyRetry(task),
		);
		dbQueues.set(
			name,
			run.then(
				() => undefined,
				() => undefined,
			),
		);
		return run;
	}

	// Transaction executors bypass the queue (already exclusive) but keep
	// the busy-retry on statements.
	function serializeTx(tx: SqliteExecutor): SqliteExecutor {
		return {
			execAsync: (sql) => withBusyRetry(() => tx.execAsync(sql)),
			runAsync: (sql, params) => withBusyRetry(() => tx.runAsync(sql, params)),
			getAllAsync: <T>(sql: string, params?: SqliteValue[]) =>
				withBusyRetry(() => tx.getAllAsync<T>(sql, params)),
			getFirstAsync: <T>(sql: string, params?: SqliteValue[]) =>
				withBusyRetry(() => tx.getFirstAsync<T>(sql, params)),
			withTransaction: () => {
				throw new Error("nested sqlite transaction is not supported");
			},
		};
	}

	// Wrap every executor: writes are queued, reads go direct. Whole
	// transactions are queued as one unit (their tx handle bypasses the
	// queue, already exclusive) so multi-statement writes stay atomic
	// without blocking reads.
	function serializeExecutor(db: SqliteExecutor, name: string): SqliteExecutor {
		const wrapped: SqliteExecutor = {
			// Schema init etc. are writes; PRAGMA reads stay direct.
			execAsync: (sql) =>
				isWriteSql(sql)
					? enqueueDb(name, () => db.execAsync(sql))
					: db.execAsync(sql),
			runAsync: (sql, params) =>
				enqueueDb(name, () => db.runAsync(sql, params)),
			getAllAsync: <T>(sql: string, params?: SqliteValue[]) =>
				withBusyRetry(() => db.getAllAsync<T>(sql, params)),
			getFirstAsync: <T>(sql: string, params?: SqliteValue[]) =>
				withBusyRetry(() => db.getFirstAsync<T>(sql, params)),
			withTransaction: <T>(task: (tx: SqliteExecutor) => Promise<T>) =>
				enqueueDb(name, () =>
					db.withTransaction((tx) => task(serializeTx(tx))),
				),
		};
		return wrapped;
	}

	async function openNamed(
		name: string,
		schema: string,
		migrate?: (raw: SqliteExecutor) => Promise<void>,
	): Promise<SqliteExecutor> {
		const raw = await provider.open(name);
		try {
			await raw.execAsync("PRAGMA journal_mode=WAL;");
		} catch {
			// WAL is best-effort; busy_timeout + serialization are the
			// actual lock guarantee.
		}
		try {
			await raw.execAsync("PRAGMA busy_timeout=5000;");
		} catch {
			// Older backends may not support it; retry loop still applies.
		}
		if (migrate !== undefined) await migrate(raw);
		await raw.execAsync(schema);
		return serializeExecutor(raw, name);
	}

	function databaseFor(key: string | null): Promise<SqliteExecutor> {
		const name = accountDatabaseName(key);
		let pending = databases.get(name);
		if (pending === undefined) {
			pending = openNamed(name, SCHEMA_SQL, migrateAccountSchema).catch(
				(error: unknown) => {
					databases.delete(name);
					throw error;
				},
			);
			databases.set(name, pending);
		}
		return pending;
	}

	function activeDatabase(): Promise<SqliteExecutor> {
		return databaseFor(activeKey);
	}

	function backgroundDatabase(): Promise<SqliteExecutor> {
		if (backgroundDb === null) {
			backgroundDb = openNamed(
				BACKGROUND_NAME,
				BACKGROUND_SCHEMA_SQL,
				migrateBackgroundSchema,
			).catch((error: unknown) => {
				backgroundDb = null;
				throw error;
			});
		}
		return backgroundDb;
	}

	async function readRow<T>(
		db: SqliteExecutor,
		table: "chats" | "messages" | "thread_messages" | "threads" | "outbox",
		idColumn: string,
		id: string,
	): Promise<T | undefined> {
		const row = await db.getFirstAsync<{ data: string }>(
			`SELECT data FROM ${table} WHERE ${idColumn} = ?`,
			[id],
		);
		return row === null ? undefined : decodeData<T>(row.data);
	}

	async function readMessageRow<T extends { chatId: string; id: string }>(
		db: SqliteExecutor,
		table: "messages" | "thread_messages",
		chatId: string,
		id: string,
	): Promise<T | undefined> {
		const row = await db.getFirstAsync<{ data: string }>(
			`SELECT data FROM ${table} WHERE chat_id = ? AND id = ?`,
			[chatId, id],
		);
		return row === null ? undefined : decodeData<T>(row.data);
	}

	async function readMessagesById<T>(
		db: SqliteExecutor,
		table: "messages" | "thread_messages",
		id: string,
	): Promise<T[]> {
		const rows = await db.getAllAsync<{ data: string }>(
			`SELECT data FROM ${table} WHERE id = ?`,
			[id],
		);
		return Promise.all(rows.map((row) => decodeData<T>(row.data)));
	}

	async function readThreadMessageRow<
		T extends { threadId: string; chatId: string; id: string },
	>(db: SqliteExecutor, threadId: string, id: string): Promise<T | undefined> {
		const row = await db.getFirstAsync<{ data: string }>(
			"SELECT data FROM thread_messages WHERE thread_id = ? AND id = ?",
			[threadId, id],
		);
		return row === null ? undefined : decodeData<T>(row.data);
	}

	async function writeChat(
		db: SqliteExecutor,
		chat: StoredChat,
	): Promise<void> {
		await db.runAsync(
			"INSERT OR REPLACE INTO chats (id, updated_at, data) VALUES (?, ?, ?)",
			[chat.id, chat._updatedAt, await encodeData(chat)],
		);
	}

	async function writeMessage(
		db: SqliteExecutor,
		message: StoredMessage,
	): Promise<void> {
		await db.runAsync(
			"INSERT OR REPLACE INTO messages (id, chat_id, updated_at, data) VALUES (?, ?, ?, ?)",
			[
				message.id,
				message.chatId,
				message._updatedAt,
				await encodeData(message),
			],
		);
	}

	async function writeThreadMessage(
		db: SqliteExecutor,
		message: StoredThreadMessage,
	): Promise<void> {
		await db.runAsync(
			"INSERT OR REPLACE INTO thread_messages (id, thread_id, chat_id, updated_at, data) VALUES (?, ?, ?, ?, ?)",
			[
				message.id,
				message.threadId,
				message.chatId,
				message._updatedAt,
				await encodeData(message),
			],
		);
	}

	async function writeThread(
		db: SqliteExecutor,
		thread: StoredThread,
	): Promise<void> {
		await db.runAsync(
			"INSERT OR REPLACE INTO threads (id, chat_id, updated_at, data) VALUES (?, ?, ?, ?)",
			[thread.id, thread.chatId, thread._updatedAt, await encodeData(thread)],
		);
	}

	async function writeOutbox(db: SqliteExecutor, op: OutboxOp): Promise<void> {
		await db.runAsync(
			"INSERT OR REPLACE INTO outbox (op_id, chat_id, created_at, data) VALUES (?, ?, ?, ?)",
			[op.opId, op.chatId, op.createdAt, await encodeData(op)],
		);
	}

	async function writePendingBlob(
		db: SqliteExecutor,
		pending: PendingBlob,
	): Promise<void> {
		const bytes = await blobBytes(pending.blob);
		const meta = {
			id: pending.id,
			name: pending.name,
			mimeType: pending.mimeType,
			size: pending.size,
			plaintextHash: pending.plaintextHash,
			encrypted: pending.encrypted,
		};
		const storedBytes = metaCipher
			? await metaCipher.protectBytes(bytes)
			: bytes;
		await db.runAsync(
			"INSERT OR REPLACE INTO pending_blobs (id, meta, bytes) VALUES (?, ?, ?)",
			[pending.id, await encodeData(meta), storedBytes],
		);
	}

	async function readPendingBlob(
		db: SqliteExecutor,
		id: string,
	): Promise<PendingBlob | undefined> {
		const row = await db.getFirstAsync<{ meta: string; bytes: unknown }>(
			"SELECT meta, bytes FROM pending_blobs WHERE id = ?",
			[id],
		);
		if (row === null) return undefined;
		const meta = await decodeData<{
			id: string;
			name: string;
			mimeType: string;
			size: number;
			plaintextHash?: string;
			encrypted?: boolean;
		}>(row.meta);
		const rawBytes = toBytes(row.bytes);
		const bytes = metaCipher
			? await metaCipher.unprotectBytes(rawBytes)
			: rawBytes;
		const blob = writeBytesToCacheFile(
			bytes,
			`fastchat-pending-${id}`,
			meta.mimeType,
		) as unknown as Blob;
		return { ...meta, blob };
	}

	function scopedTx(
		tx: SqliteExecutor,
		expectedAccountKey: string | null,
		stores: OptimisticStoreName[],
	): OptimisticTxPort {
		const allowed = new Set<OptimisticStoreName>(stores);
		const assertScope = (store: OptimisticStoreName) => {
			if (activeKey !== expectedAccountKey) {
				throw new Error("sync account changed");
			}
			if (!allowed.has(store)) {
				throw new Error(`store ${store} is not part of the transaction`);
			}
		};
		return {
			async upsertMessage(message, status) {
				assertScope("messages");
				const existing = await readMessageRow<StoredMessage>(
					tx,
					"messages",
					message.chatId,
					message.id,
				);
				await writeMessage(tx, buildStoredMessage(existing, message, status));
				return existing;
			},
			async upsertThreadMessage(message, threadId, status) {
				assertScope("threadMessages");
				const existing = await readMessageRow<StoredThreadMessage>(
					tx,
					"thread_messages",
					message.chatId,
					message.id,
				);
				await writeThreadMessage(
					tx,
					buildStoredThreadMessage(existing, message, threadId, status),
				);
				return existing;
			},
			async bumpThreadCount(threadId, delta) {
				assertScope("threads");
				const existing = await readRow<StoredThread>(
					tx,
					"threads",
					"id",
					threadId,
				);
				if (existing === undefined) return;
				await writeThread(tx, {
					...existing,
					messageCount: Math.max(0, (existing.messageCount ?? 0) + delta),
				});
			},
			async putPendingBlobs(blobs) {
				assertScope("pendingBlobs");
				for (const blob of blobs) await writePendingBlob(tx, blob);
			},
			async enqueueOutbox(op) {
				assertScope("outbox");
				await writeOutbox(tx, op);
			},
			async applyDeleteMessage(chatId, messageId) {
				assertScope("messages");
				const existing = await readMessageRow<StoredMessage>(
					tx,
					"messages",
					chatId,
					messageId,
				);
				if (existing === undefined) return undefined;
				await writeMessage(tx, {
					...existing,
					status: "deleted",
					files: undefined,
				});
				return existing.files;
			},
			async applyDeleteThreadMessage(threadId, messageId) {
				assertScope("threadMessages");
				const existing = await readThreadMessageRow<StoredThreadMessage>(
					tx,
					threadId,
					messageId,
				);
				if (existing === undefined) return undefined;
				await writeThreadMessage(tx, {
					...existing,
					status: "deleted",
					files: undefined,
				});
				return existing.files;
			},
			async removeMessage(chatId, messageId) {
				assertScope("messages");
				const existing = await readMessageRow<StoredMessage>(
					tx,
					"messages",
					chatId,
					messageId,
				);
				if (existing === undefined) return undefined;
				await tx.runAsync("DELETE FROM messages WHERE chat_id = ? AND id = ?", [
					chatId,
					messageId,
				]);
				return existing.files;
			},
			async removeThreadMessage(threadId, messageId) {
				assertScope("threadMessages");
				const existing = await readThreadMessageRow<StoredThreadMessage>(
					tx,
					threadId,
					messageId,
				);
				if (existing === undefined) return undefined;
				await tx.runAsync(
					"DELETE FROM thread_messages WHERE chat_id = ? AND id = ?",
					[existing.chatId, messageId],
				);
				return existing.files;
			},
			async removeOutbox(opId) {
				assertScope("outbox");
				await tx.runAsync("DELETE FROM outbox WHERE op_id = ?", [opId]);
			},
			async deletePendingBlobs(ids) {
				assertScope("pendingBlobs");
				for (const id of ids) {
					await tx.runAsync("DELETE FROM pending_blobs WHERE id = ?", [id]);
				}
			},
		};
	}

	async function encodeMetaValue(value: unknown): Promise<string> {
		const raw = json(value);
		return metaCipher === undefined ? raw : metaCipher.protect(raw);
	}

	async function decodeMetaValue<T>(stored: string): Promise<T> {
		const raw =
			metaCipher === undefined ? stored : await metaCipher.unprotect(stored);
		return parseJson<T>(raw);
	}

	const encodeData = encodeMetaValue;
	const decodeData = decodeMetaValue;

	const meta: StoragePort["meta"] = {
		async get(key) {
			const db = await activeDatabase();
			const row = await db.getFirstAsync<{ value: string }>(
				"SELECT value FROM meta WHERE key = ?",
				[key],
			);
			return row === null ? undefined : decodeMetaValue<unknown>(row.value);
		},
		async getFor(accountKey, key) {
			const db = await databaseFor(accountKey);
			const row = await db.getFirstAsync<{ value: string }>(
				"SELECT value FROM meta WHERE key = ?",
				[key],
			);
			return row === null ? undefined : decodeMetaValue<unknown>(row.value);
		},
		async set(key, value) {
			const db = await activeDatabase();
			await db.runAsync(
				"INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
				[key, await encodeMetaValue(value)],
			);
			notify();
		},
		async setNoNotify(key, value) {
			const db = await activeDatabase();
			await db.runAsync(
				"INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
				[key, await encodeMetaValue(value)],
			);
		},
		async setNoNotifyFor(accountKey, key, value) {
			const db = await databaseFor(accountKey);
			await db.runAsync(
				"INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
				[key, await encodeMetaValue(value)],
			);
		},
		async deleteManyFor(accountKey, keys) {
			if (keys.length === 0) return;
			const db = await databaseFor(accountKey);
			await db.withTransaction(async (tx) => {
				for (const key of keys) {
					await tx.runAsync("DELETE FROM meta WHERE key = ?", [key]);
				}
			});
		},
		async getLastSyncedAt() {
			const db = await activeDatabase();
			const row = await db.getFirstAsync<{ value: string }>(
				"SELECT value FROM meta WHERE key = ?",
				["lastSyncedAt"],
			);
			if (row === null) return null;
			const value = await decodeMetaValue<unknown>(row.value);
			return typeof value === "string" ? value : null;
		},
		async setLastSyncedAt(value) {
			const db = await activeDatabase();
			await db.runAsync(
				"INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
				["lastSyncedAt", await encodeMetaValue(value)],
			);
			notify();
		},
	};

	const chats: StoragePort["chats"] = {
		async getAll() {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM chats",
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<StoredChat>(row.data)),
			);
			return all.sort(compareChats);
		},
		async getById(id) {
			return readRow<StoredChat>(await activeDatabase(), "chats", "id", id);
		},
		async upsert(chat) {
			const db = await activeDatabase();
			await writeChat(db, stampChat(chat));
			notify();
		},
		async upsertMany(list) {
			if (list.length === 0) return;
			const db = await activeDatabase();
			await db.withTransaction(async (tx) => {
				for (const chat of list) await writeChat(tx, stampChat(chat));
			});
			notify();
		},
		async mergeServerChat(chat) {
			const db = await activeDatabase();
			await db.withTransaction(async (tx) => {
				const existing = await readRow<StoredChat>(tx, "chats", "id", chat.id);
				await writeChat(tx, stampChat(mergeServerFields(chat, existing)));
			});
			notify();
		},
		async setPinnedAt(id, pinnedAt) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				const existing = await readRow<StoredChat>(tx, "chats", "id", id);
				if (existing === undefined) return;
				changed = true;
				await writeChat(tx, {
					...existing,
					pinnedAt,
					_updatedAt: new Date().toISOString(),
				});
			});
			if (changed) notify();
		},
		async setUnread(id, unreadCount) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				const existing = await readRow<StoredChat>(tx, "chats", "id", id);
				if (existing === undefined || existing.unreadCount === unreadCount) {
					return;
				}
				changed = true;
				await writeChat(tx, {
					...existing,
					unreadCount,
					_updatedAt: new Date().toISOString(),
				});
			});
			if (changed) notify();
		},
		async setName(id, name) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				const existing = await readRow<StoredChat>(tx, "chats", "id", id);
				if (existing === undefined) return;
				changed = true;
				await writeChat(tx, {
					...existing,
					name,
					_updatedAt: new Date().toISOString(),
				});
			});
			if (changed) notify();
		},
		async setMembers(id, members) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				const existing = await readRow<StoredChat>(tx, "chats", "id", id);
				if (existing === undefined) return;
				changed = true;
				await writeChat(tx, {
					...existing,
					members,
					_updatedAt: new Date().toISOString(),
				});
			});
			if (changed) notify();
		},
		async setAvatarUrl(id, avatarUrl) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				const existing = await readRow<StoredChat>(tx, "chats", "id", id);
				if (existing === undefined) return;
				changed = true;
				await writeChat(tx, {
					...existing,
					avatarUrl,
					_updatedAt: new Date().toISOString(),
				});
			});
			if (changed) notify();
		},
		async remove(id) {
			await chats.removeMany([id]);
		},
		async removeMany(ids) {
			if (ids.length === 0) return;
			const db = await activeDatabase();
			const placeholders = ids.map(() => "?").join(", ");
			const droppedFiles: FileInfo[][] = [];
			await db.withTransaction(async (tx) => {
				await tx.runAsync(
					`DELETE FROM chats WHERE id IN (${placeholders})`,
					ids,
				);
				const messageRows = await tx.getAllAsync<{ data: string }>(
					`SELECT data FROM messages WHERE chat_id IN (${placeholders})`,
					ids,
				);
				for (const row of messageRows) {
					const message = await decodeData<StoredMessage>(row.data);
					if (message.files !== undefined) droppedFiles.push(message.files);
				}
				await tx.runAsync(
					`DELETE FROM messages WHERE chat_id IN (${placeholders})`,
					ids,
				);
				const threadMessageRows = await tx.getAllAsync<{ data: string }>(
					`SELECT data FROM thread_messages WHERE chat_id IN (${placeholders})`,
					ids,
				);
				for (const row of threadMessageRows) {
					const message = await decodeData<StoredThreadMessage>(row.data);
					if (message.files !== undefined) droppedFiles.push(message.files);
				}
				await tx.runAsync(
					`DELETE FROM thread_messages WHERE chat_id IN (${placeholders})`,
					ids,
				);
				await tx.runAsync(
					`DELETE FROM threads WHERE chat_id IN (${placeholders})`,
					ids,
				);
				const outboxRows = await tx.getAllAsync<{ data: string }>(
					`SELECT data FROM outbox WHERE chat_id IN (${placeholders})`,
					ids,
				);
				const pendingIds: string[] = [];
				for (const row of outboxRows) {
					const op = await decodeData<OutboxOp>(row.data);
					pendingIds.push(...pendingFileIds(op));
				}
				await tx.runAsync(
					`DELETE FROM outbox WHERE chat_id IN (${placeholders})`,
					ids,
				);
				for (const pendingId of pendingIds) {
					await tx.runAsync("DELETE FROM pending_blobs WHERE id = ?", [
						pendingId,
					]);
				}
			});
			for (const files of droppedFiles) {
				releaseFiles(files);
				await dropDecrypted(files);
			}
			notify();
		},
		async updateMemberStatus(userId, online, lastSeenAt) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				const rows = await tx.getAllAsync<{ data: string }>(
					"SELECT data FROM chats",
				);
				for (const row of rows) {
					const chat = await decodeData<StoredChat>(row.data);
					const memberIndex = chat.members.findIndex((m) => m.id === userId);
					if (memberIndex === -1) continue;
					const member = chat.members[memberIndex];
					let seen: string | undefined;
					if (chat.type === "private") {
						seen = online ? undefined : (lastSeenAt ?? member.lastSeenAt);
					}
					if (member.online === online && member.lastSeenAt === seen) continue;
					const members = [...chat.members];
					members[memberIndex] = { ...member, online, lastSeenAt: seen };
					await writeChat(tx, {
						...chat,
						members,
						_updatedAt: new Date().toISOString(),
					});
					changed = true;
				}
			});
			if (changed) notify();
		},
		async updateMemberProfile(userId, displayName) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				const rows = await tx.getAllAsync<{ data: string }>(
					"SELECT data FROM chats",
				);
				for (const row of rows) {
					const chat = await decodeData<StoredChat>(row.data);
					const memberIndex = chat.members.findIndex((m) => m.id === userId);
					if (memberIndex === -1) continue;
					const member = chat.members[memberIndex];
					if (
						member.nick === displayName &&
						member.displayName === displayName
					) {
						continue;
					}
					const members = [...chat.members];
					members[memberIndex] = { ...member, nick: displayName, displayName };
					await writeChat(tx, {
						...chat,
						members,
						_updatedAt: new Date().toISOString(),
					});
					changed = true;
				}
			});
			if (changed) notify();
		},
	};

	const messages: StoragePort["messages"] = {
		async getByChat(chatId) {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM messages WHERE chat_id = ?",
				[chatId],
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<StoredMessage>(row.data)),
			);
			return all.sort((a, b) =>
				compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
			);
		},
		async getWindowByChat(chatId, limit) {
			if (limit <= 0) return [];
			const db = await activeDatabase();
			// data is encrypted at rest, so the window is selected in JS
			// after decryption rather than via json_extract in SQL.
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM messages WHERE chat_id = ?",
				[chatId],
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<StoredMessage>(row.data)),
			);
			all.sort((a, b) =>
				compareByCreatedAt(b.createdAt, a.createdAt, b.id, a.id),
			);
			return all
				.slice(0, limit)
				.sort((a, b) =>
					compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
				);
		},
		async getOlderByChat(chatId, beforeCreatedAt, beforeId, limit) {
			if (limit <= 0) return [];
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM messages WHERE chat_id = ?",
				[chatId],
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<StoredMessage>(row.data)),
			);
			const older = all.filter(
				(message) =>
					compareByCreatedAt(
						message.createdAt,
						beforeCreatedAt,
						message.id,
						beforeId,
					) < 0,
			);
			older.sort((a, b) =>
				compareByCreatedAt(b.createdAt, a.createdAt, b.id, a.id),
			);
			return older
				.slice(0, limit)
				.sort((a, b) =>
					compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
				);
		},
		async getAll() {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM messages",
			);
			return Promise.all(
				rows.map((row) => decodeData<StoredMessage>(row.data)),
			);
		},
		async getById(chatId, messageId) {
			return readMessageRow<StoredMessage>(
				await activeDatabase(),
				"messages",
				chatId,
				messageId,
			);
		},
		async getByIdAny(messageId) {
			const rows = await readMessagesById<StoredMessage>(
				await activeDatabase(),
				"messages",
				messageId,
			);
			return rows[0];
		},
		async upsert(message, status) {
			const db = await activeDatabase();
			const existing = await readMessageRow<StoredMessage>(
				db,
				"messages",
				message.chatId,
				message.id,
			);
			await writeMessage(db, buildStoredMessage(existing, message, status));
			dropReplaced(existing?.files, message.files);
			notify();
		},
		async updateReactions(chatId, messageId, reactions) {
			const db = await activeDatabase();
			const existing = await readMessageRow<StoredMessage>(
				db,
				"messages",
				chatId,
				messageId,
			);
			if (existing === undefined) return;
			await writeMessage(db, {
				...existing,
				reactions,
				_updatedAt: new Date().toISOString(),
			});
			notify();
		},
		async upsertMany(list, status = "sent") {
			if (list.length === 0) return;
			const db = await activeDatabase();
			const replaced: Array<{
				previous: FileInfo[] | undefined;
				next: FileInfo[] | undefined;
			}> = [];
			await db.withTransaction(async (tx) => {
				for (const message of list) {
					const existing = await readMessageRow<StoredMessage>(
						tx,
						"messages",
						message.chatId,
						message.id,
					);
					await writeMessage(tx, buildStoredMessage(existing, message, status));
					replaced.push({
						previous: existing?.files,
						next: message.files,
					});
				}
			});
			for (const row of replaced) dropReplaced(row.previous, row.next);
			notify();
		},
		async applyDelete(chatId, messageId) {
			const db = await activeDatabase();
			const existing = await readMessageRow<StoredMessage>(
				db,
				"messages",
				chatId,
				messageId,
			);
			if (existing === undefined) {
				notify();
				return;
			}
			await writeMessage(db, {
				...existing,
				status: "deleted",
				files: undefined,
			});
			releaseFiles(existing.files);
			await dropDecrypted(existing.files);
			notify();
		},
		async remove(chatId, messageId) {
			const db = await activeDatabase();
			const existing = await readMessageRow<StoredMessage>(
				db,
				"messages",
				chatId,
				messageId,
			);
			if (existing === undefined) return;
			await db.runAsync("DELETE FROM messages WHERE chat_id = ? AND id = ?", [
				chatId,
				messageId,
			]);
			releaseFiles(existing.files);
			await dropDecrypted(existing.files);
			notify();
		},
		async markStatus(chatId, messageId, status) {
			const db = await activeDatabase();
			const existing = await readMessageRow<StoredMessage>(
				db,
				"messages",
				chatId,
				messageId,
			);
			if (existing === undefined) return;
			await writeMessage(db, { ...existing, status });
			notify();
		},
		async removeByChat(chatId) {
			const db = await activeDatabase();
			const dropped: FileInfo[][] = [];
			await db.withTransaction(async (tx) => {
				const rows = await tx.getAllAsync<{ data: string }>(
					"SELECT data FROM messages WHERE chat_id = ?",
					[chatId],
				);
				for (const row of rows) {
					const message = await decodeData<StoredMessage>(row.data);
					if (message.files !== undefined) dropped.push(message.files);
				}
				await tx.runAsync("DELETE FROM messages WHERE chat_id = ?", [chatId]);
			});
			for (const files of dropped) {
				releaseFiles(files);
				await dropDecrypted(files);
			}
			notify();
		},
		async getPending() {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM messages",
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<StoredMessage>(row.data)),
			);
			return all.filter((message) => message.status === "queued");
		},
		async updateDeliveryStatus(messageId, deliveryStatus, readBy) {
			const db = await activeDatabase();
			const rows = await readMessagesById<StoredMessage>(
				db,
				"messages",
				messageId,
			);
			if (rows.length === 0) return;
			for (const existing of rows) {
				const updated: StoredMessage = {
					...existing,
					deliveryStatus,
					_updatedAt: new Date().toISOString(),
				};
				if (readBy !== undefined) updated.readBy = readBy;
				await writeMessage(db, updated);
			}
			notify();
		},
		async updateViewCount(messageId, viewCount) {
			const db = await activeDatabase();
			const rows = await readMessagesById<StoredMessage>(
				db,
				"messages",
				messageId,
			);
			let changed = false;
			for (const existing of rows) {
				if ((existing.viewCount ?? 0) >= viewCount) continue;
				changed = true;
				await writeMessage(db, {
					...existing,
					viewCount,
					_updatedAt: new Date().toISOString(),
				});
			}
			if (changed) notify();
		},
		async markAsRead(messageIds) {
			if (messageIds.length === 0) return;
			const db = await activeDatabase();
			await db.withTransaction(async (tx) => {
				for (const id of messageIds) {
					const rows = await readMessagesById<StoredMessage>(
						tx,
						"messages",
						id,
					);
					for (const existing of rows) {
						await writeMessage(tx, {
							...existing,
							deliveryStatus: "read",
							_updatedAt: new Date().toISOString(),
						});
					}
				}
			});
			notify();
		},
		async getReadMessageIds() {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM messages",
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<StoredMessage>(row.data)),
			);
			return all
				.filter((message) => message.deliveryStatus === "read")
				.map((message) => message.id);
		},
	};

	const threadMessages: StoragePort["threadMessages"] = {
		async removeByChat(chatId) {
			const db = await activeDatabase();
			const dropped: FileInfo[][] = [];
			await db.withTransaction(async (tx) => {
				const rows = await tx.getAllAsync<{ data: string }>(
					"SELECT data FROM thread_messages WHERE chat_id = ?",
					[chatId],
				);
				for (const row of rows) {
					const message = await decodeData<StoredThreadMessage>(row.data);
					if (message.files !== undefined) dropped.push(message.files);
				}
				await tx.runAsync("DELETE FROM thread_messages WHERE chat_id = ?", [
					chatId,
				]);
			});
			for (const files of dropped) {
				releaseFiles(files);
				await dropDecrypted(files);
			}
			notify();
		},
		async getByThread(threadId) {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM thread_messages WHERE thread_id = ?",
				[threadId],
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<StoredThreadMessage>(row.data)),
			);
			return all.sort((a, b) =>
				compareByCreatedAt(a.createdAt, b.createdAt, a.id, b.id),
			);
		},
		async getById(threadId, messageId) {
			return readThreadMessageRow<StoredThreadMessage>(
				await activeDatabase(),
				threadId,
				messageId,
			);
		},
		async getByIdAny(messageId) {
			const rows = await readMessagesById<StoredThreadMessage>(
				await activeDatabase(),
				"thread_messages",
				messageId,
			);
			return rows[0];
		},
		async upsert(message, threadId, status) {
			const db = await activeDatabase();
			const existing = await readMessageRow<StoredThreadMessage>(
				db,
				"thread_messages",
				message.chatId,
				message.id,
			);
			await writeThreadMessage(
				db,
				buildStoredThreadMessage(existing, message, threadId, status),
			);
			dropReplaced(existing?.files, message.files);
			notify();
		},
		async updateReactions(threadId, messageId, reactions) {
			const db = await activeDatabase();
			const existing = await readThreadMessageRow<StoredThreadMessage>(
				db,
				threadId,
				messageId,
			);
			if (existing === undefined) return;
			await writeThreadMessage(db, {
				...existing,
				reactions,
				_updatedAt: new Date().toISOString(),
			});
			notify();
		},
		async upsertMany(list, threadId, status = "sent") {
			if (list.length === 0) return;
			const db = await activeDatabase();
			const replaced: Array<{
				previous: FileInfo[] | undefined;
				next: FileInfo[] | undefined;
			}> = [];
			await db.withTransaction(async (tx) => {
				for (const message of list) {
					const existing = await readMessageRow<StoredThreadMessage>(
						tx,
						"thread_messages",
						message.chatId,
						message.id,
					);
					await writeThreadMessage(
						tx,
						buildStoredThreadMessage(existing, message, threadId, status),
					);
					replaced.push({
						previous: existing?.files,
						next: message.files,
					});
				}
			});
			for (const row of replaced) dropReplaced(row.previous, row.next);
			notify();
		},
		async applyDelete(threadId, messageId) {
			const db = await activeDatabase();
			const existing = await readThreadMessageRow<StoredThreadMessage>(
				db,
				threadId,
				messageId,
			);
			if (existing === undefined) {
				notify();
				return;
			}
			await writeThreadMessage(db, {
				...existing,
				status: "deleted",
				files: undefined,
			});
			releaseFiles(existing.files);
			await dropDecrypted(existing.files);
			notify();
		},
		async remove(threadId, messageId) {
			const db = await activeDatabase();
			const existing = await readThreadMessageRow<StoredThreadMessage>(
				db,
				threadId,
				messageId,
			);
			if (existing === undefined) return;
			await db.runAsync(
				"DELETE FROM thread_messages WHERE chat_id = ? AND id = ?",
				[existing.chatId, messageId],
			);
			releaseFiles(existing.files);
			await dropDecrypted(existing.files);
			notify();
		},
		async markStatus(threadId, messageId, status) {
			const db = await activeDatabase();
			const existing = await readThreadMessageRow<StoredThreadMessage>(
				db,
				threadId,
				messageId,
			);
			if (existing === undefined) return;
			await writeThreadMessage(db, { ...existing, status });
			notify();
		},
		async updateDeliveryStatus(messageId, deliveryStatus, readBy) {
			const db = await activeDatabase();
			const rows = await readMessagesById<StoredThreadMessage>(
				db,
				"thread_messages",
				messageId,
			);
			if (rows.length === 0) return;
			for (const existing of rows) {
				const updated: StoredThreadMessage = {
					...existing,
					deliveryStatus,
					_updatedAt: new Date().toISOString(),
				};
				if (readBy !== undefined) updated.readBy = readBy;
				await writeThreadMessage(db, updated);
			}
			notify();
		},
		async updateViewCount(messageId, viewCount) {
			const db = await activeDatabase();
			const rows = await readMessagesById<StoredThreadMessage>(
				db,
				"thread_messages",
				messageId,
			);
			let changed = false;
			for (const existing of rows) {
				if ((existing.viewCount ?? 0) >= viewCount) continue;
				changed = true;
				await writeThreadMessage(db, {
					...existing,
					viewCount,
					_updatedAt: new Date().toISOString(),
				});
			}
			if (changed) notify();
		},
		async markAsRead(messageIds) {
			if (messageIds.length === 0) return;
			const db = await activeDatabase();
			await db.withTransaction(async (tx) => {
				for (const id of messageIds) {
					const rows = await readMessagesById<StoredThreadMessage>(
						tx,
						"thread_messages",
						id,
					);
					for (const existing of rows) {
						await writeThreadMessage(tx, {
							...existing,
							deliveryStatus: "read",
							_updatedAt: new Date().toISOString(),
						});
					}
				}
			});
			notify();
		},
	};

	const threads: StoragePort["threads"] = {
		async getAll() {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM threads",
			);
			return Promise.all(rows.map((row) => decodeData<StoredThread>(row.data)));
		},
		async getByChat(chatId) {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM threads WHERE chat_id = ?",
				[chatId],
			);
			return Promise.all(rows.map((row) => decodeData<StoredThread>(row.data)));
		},
		async getById(id) {
			return readRow<StoredThread>(await activeDatabase(), "threads", "id", id);
		},
		async upsert(thread) {
			const db = await activeDatabase();
			await writeThread(db, stampThread(thread));
			notify();
		},
		async upsertMany(list) {
			if (list.length === 0) return;
			const db = await activeDatabase();
			await db.withTransaction(async (tx) => {
				for (const thread of list) await writeThread(tx, stampThread(thread));
			});
			notify();
		},
		async bumpMessageCount(id, delta) {
			const db = await activeDatabase();
			const existing = await readRow<StoredThread>(db, "threads", "id", id);
			if (existing === undefined) return;
			await writeThread(db, {
				...existing,
				messageCount: Math.max(0, (existing.messageCount ?? 0) + delta),
			});
			notify();
		},
		async remove(id) {
			const db = await activeDatabase();
			await db.runAsync("DELETE FROM threads WHERE id = ?", [id]);
			notify();
		},
		async removeByChat(chatId) {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM threads WHERE chat_id = ?",
				[chatId],
			);
			if (rows.length === 0) return;
			await db.withTransaction(async (tx) => {
				for (const row of rows) {
					const thread = await decodeData<StoredThread>(row.data);
					await tx.runAsync("DELETE FROM threads WHERE id = ?", [thread.id]);
				}
			});
			notify();
		},
	};

	const outbox: StoragePort["outbox"] = {
		async list() {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM outbox",
			);
			const all = await Promise.all(
				rows.map((row) => decodeData<OutboxOp>(row.data)),
			);
			return all.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
		},
		async enqueue(op) {
			const db = await activeDatabase();
			await writeOutbox(db, op);
			notify();
		},
		async remove(opId) {
			const db = await activeDatabase();
			await db.runAsync("DELETE FROM outbox WHERE op_id = ?", [opId]);
			notify();
		},
		async update(op) {
			const db = await activeDatabase();
			await writeOutbox(db, op);
			notify();
		},
		async removeByChat(chatId) {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ data: string }>(
				"SELECT data FROM outbox WHERE chat_id = ?",
				[chatId],
			);
			const ops = await Promise.all(
				rows.map((row) => decodeData<OutboxOp>(row.data)),
			);
			if (ops.length === 0) return;
			await db.withTransaction(async (tx) => {
				await tx.runAsync("DELETE FROM outbox WHERE chat_id = ?", [chatId]);
				for (const op of ops) {
					for (const blobId of pendingFileIds(op)) {
						await tx.runAsync("DELETE FROM pending_blobs WHERE id = ?", [
							blobId,
						]);
					}
				}
			});
			notify();
		},
		async count() {
			const db = await activeDatabase();
			const row = await db.getFirstAsync<{ count: number }>(
				"SELECT COUNT(*) AS count FROM outbox",
			);
			return row?.count ?? 0;
		},
	};

	const pendingBlobs: StoragePort["pendingBlobs"] = {
		async put(blob) {
			const db = await activeDatabase();
			await writePendingBlob(db, blob);
		},
		async get(id) {
			return readPendingBlob(await activeDatabase(), id);
		},
		async delete(id) {
			const db = await activeDatabase();
			await db.runAsync("DELETE FROM pending_blobs WHERE id = ?", [id]);
			notify();
		},
		async deleteMany(ids) {
			if (ids.length === 0) return;
			const db = await activeDatabase();
			await db.withTransaction(async (tx) => {
				for (const id of ids) {
					await tx.runAsync("DELETE FROM pending_blobs WHERE id = ?", [id]);
				}
			});
			notify();
		},
		async listIds() {
			const db = await activeDatabase();
			const rows = await db.getAllAsync<{ id: string }>(
				"SELECT id FROM pending_blobs ORDER BY id",
			);
			return rows.map((row) => row.id);
		},
	};

	const storage: MobileStorage = {
		meta,
		chats,
		messages,
		threadMessages,
		threads,
		outbox,
		pendingBlobs,
		getActiveAccountKey() {
			return activeKey;
		},
		setActiveAccountKey(key) {
			if (activeKey === key) return;
			activeKey = key;
			notify();
		},
		async readBackgroundSession() {
			const db = await backgroundDatabase();
			const row = await db.getFirstAsync<{ account_key: string }>(
				"SELECT account_key FROM background_session WHERE slot = 'active'",
			);
			if (row === null) return null;
			const token = await backgroundTokens.getItem(BACKGROUND_TOKEN_KEY);
			if (token === null || token === "") return null;
			return { token, accountKey: row.account_key };
		},
		async clearBackgroundSession() {
			const db = await backgroundDatabase();
			await db.runAsync("DELETE FROM background_session WHERE slot = 'active'");
			await backgroundTokens
				.deleteItem(BACKGROUND_TOKEN_KEY)
				.catch(() => undefined);
		},
		setBackgroundSession(session) {
			void (async () => {
				try {
					const db = await backgroundDatabase();
					if (session === null) {
						await db.runAsync(
							"DELETE FROM background_session WHERE slot = 'active'",
						);
						await backgroundTokens.deleteItem(BACKGROUND_TOKEN_KEY);
					} else {
						await db.runAsync(
							"INSERT OR REPLACE INTO background_session (slot, account_key) VALUES ('active', ?)",
							[session.accountKey],
						);
						await backgroundTokens.setItem(BACKGROUND_TOKEN_KEY, session.token);
					}
				} catch {
					// Background-session mirror is best-effort, like the web adapter.
				}
			})();
		},
		async runReadWriteTx(stores, fn) {
			const expected = activeKey;
			const db = await databaseFor(expected);
			return db.withTransaction(async (tx) => {
				if (activeKey !== expected) throw new Error("sync account changed");
				const result = await fn(scopedTx(tx, expected, stores));
				if (activeKey !== expected) throw new Error("sync account changed");
				return result;
			});
		},
		async applyReadState(messageId, readerId) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				for (const table of ["messages", "thread_messages"] as const) {
					const rows = await readMessagesById<
						StoredMessage | StoredThreadMessage
					>(tx, table, messageId);
					for (const existing of rows) {
						if (
							existing.deliveryStatus === "read" &&
							existing.readBy?.includes(readerId) === true
						) {
							continue;
						}
						changed = true;
						const updated = {
							...existing,
							deliveryStatus: "read" as const,
							readBy: appendReader(existing.readBy, readerId),
							_updatedAt: new Date().toISOString(),
						};
						if (table === "messages") await writeMessage(tx, updated);
						else await writeThreadMessage(tx, updated as StoredThreadMessage);
					}
				}
			});
			if (changed) notify();
		},
		async applyViewCount(messageId, viewCount) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				for (const table of ["messages", "thread_messages"] as const) {
					const rows = await readMessagesById<
						StoredMessage | StoredThreadMessage
					>(tx, table, messageId);
					for (const existing of rows) {
						if ((existing.viewCount ?? 0) >= viewCount) continue;
						changed = true;
						const updated = {
							...existing,
							viewCount,
							_updatedAt: new Date().toISOString(),
						};
						if (table === "messages") await writeMessage(tx, updated);
						else await writeThreadMessage(tx, updated as StoredThreadMessage);
					}
				}
			});
			if (changed) notify();
		},
		async applyReactionsState(messageId, reactions) {
			const db = await activeDatabase();
			let changed = false;
			await db.withTransaction(async (tx) => {
				for (const table of ["messages", "thread_messages"] as const) {
					const rows = await readMessagesById<
						StoredMessage | StoredThreadMessage
					>(tx, table, messageId);
					for (const existing of rows) {
						if (existing.status === "deleted") continue;
						if (sameReactions(existing.reactions, reactions)) continue;
						changed = true;
						const updated = {
							...existing,
							reactions,
							_updatedAt: new Date().toISOString(),
						};
						if (table === "messages") await writeMessage(tx, updated);
						else await writeThreadMessage(tx, updated as StoredThreadMessage);
					}
				}
			});
			if (changed) notify();
		},
		async deleteAccountDatabase(accountKey) {
			if (provider.deleteDatabase === undefined) return;
			const name = accountDatabaseName(accountKey);
			const pending = databases.get(name);
			databases.delete(name);
			if (activeKey === accountKey) activeKey = null;
			if (pending !== undefined) {
				try {
					const db = await pending;
					await db.execAsync("VACUUM");
				} catch {
					// A failed open has no connection to release.
				}
			}
			await provider.deleteDatabase(name);
		},
	};
	return storage;
}
