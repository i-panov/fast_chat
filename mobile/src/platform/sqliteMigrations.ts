// Legacy SQLite schema migrations for databases created before composite
// message keys, outbox chat_id or the SecureStore-backed background session.
import type { SqliteExecutor } from "./sqliteStorage.ts";

export const BACKGROUND_SCHEMA_SQL =
	"CREATE TABLE IF NOT EXISTS background_session (slot TEXT PRIMARY KEY NOT NULL, account_key TEXT NOT NULL);";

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

export async function migrateAccountSchema(db: SqliteExecutor): Promise<void> {
	await migrateCompositePrimaryKey(db, "messages");
	await migrateCompositePrimaryKey(db, "thread_messages");
	await migrateOutboxChatId(db);
}

export async function migrateBackgroundSchema(
	db: SqliteExecutor,
): Promise<void> {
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
