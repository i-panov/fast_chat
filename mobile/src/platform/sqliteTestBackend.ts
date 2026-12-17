import { DatabaseSync } from "node:sqlite";
import type {
	SqliteDatabaseProvider,
	SqliteExecutor,
	SqliteRunResult,
	SqliteValue,
} from "./sqliteStorage.ts";

type BindValue = string | number | null | Uint8Array;

function bind(params: SqliteValue[] | undefined): BindValue[] {
	return params ?? [];
}

// node:sqlite backend used by mobile unit tests. It implements the same
// statement semantics as expo-sqlite so the StoragePort contract is exercised
// against real SQLite instead of a second fake store.
export class NodeSqliteExecutor implements SqliteExecutor {
	private readonly db = new DatabaseSync(":memory:");

	async execAsync(sql: string): Promise<void> {
		this.db.exec(sql);
	}

	async runAsync(
		sql: string,
		params?: SqliteValue[],
	): Promise<SqliteRunResult> {
		const result = this.db.prepare(sql).run(...bind(params));
		return { changes: Number(result.changes) };
	}

	async getAllAsync<T>(sql: string, params?: SqliteValue[]): Promise<T[]> {
		return this.db.prepare(sql).all(...bind(params)) as T[];
	}

	async getFirstAsync<T>(
		sql: string,
		params?: SqliteValue[],
	): Promise<T | null> {
		const row = this.db.prepare(sql).get(...bind(params));
		return row === undefined ? null : (row as T);
	}

	async withTransaction<T>(
		task: (tx: SqliteExecutor) => Promise<T>,
	): Promise<T> {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const result = await task(this);
			this.db.exec("COMMIT");
			return result;
		} catch (error) {
			try {
				this.db.exec("ROLLBACK");
			} catch {
				// SQLite already rolled the transaction back after an error.
			}
			throw error;
		}
	}

	close(): void {
		this.db.close();
	}
}

export function createNodeSqliteProvider(): SqliteDatabaseProvider & {
	closeAll(): void;
} {
	const opened = new Map<string, NodeSqliteExecutor>();
	return {
		async open(name) {
			const existing = opened.get(name);
			if (existing !== undefined) return existing;
			const db = new NodeSqliteExecutor();
			opened.set(name, db);
			return db;
		},
		async deleteDatabase(name) {
			const db = opened.get(name);
			if (db !== undefined) {
				db.close();
				opened.delete(name);
			}
		},
		closeAll() {
			for (const db of opened.values()) db.close();
			opened.clear();
		},
	};
}
