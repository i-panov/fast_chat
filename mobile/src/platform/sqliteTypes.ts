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
