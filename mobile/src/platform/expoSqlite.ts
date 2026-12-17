import {
	deleteDatabaseAsync,
	openDatabaseAsync,
	type SQLiteBindValue,
} from "expo-sqlite";
import type {
	SqliteDatabaseProvider,
	SqliteExecutor,
	SqliteValue,
} from "./sqliteStorage.ts";

function bind(params: SqliteValue[] | undefined): SQLiteBindValue[] {
	return params ?? [];
}

// expo-sqlite adapter for the minimal SqliteExecutor contract. Statements in
// a transaction must run on the exclusive transaction connection, not on the
// outer handle, so the callback receives that executor.
export const expoDatabaseProvider: SqliteDatabaseProvider = {
	async open(name) {
		const db = await openDatabaseAsync(name);
		return {
			execAsync: (sql) => db.execAsync(sql),
			async runAsync(sql, params) {
				const result = await db.runAsync(sql, bind(params));
				return { changes: result.changes };
			},
			getAllAsync: <T>(sql: string, params?: SqliteValue[]) =>
				db.getAllAsync<T>(sql, bind(params)),
			getFirstAsync: <T>(sql: string, params?: SqliteValue[]) =>
				db.getFirstAsync<T>(sql, bind(params)),
			async withTransaction<T>(task: (tx: SqliteExecutor) => Promise<T>) {
				let result!: T;
				await db.withExclusiveTransactionAsync(async (txn) => {
					const tx: SqliteExecutor = {
						execAsync: (sql) => txn.execAsync(sql),
						async runAsync(statement, values) {
							const result = await txn.runAsync(statement, bind(values));
							return { changes: result.changes };
						},
						getAllAsync: <R>(
							statement: string,
							values?: SqliteValue[],
						): Promise<R[]> => txn.getAllAsync<R>(statement, bind(values)),
						getFirstAsync: <R>(
							statement: string,
							values?: SqliteValue[],
						): Promise<R | null> =>
							txn.getFirstAsync<R>(statement, bind(values)),
						withTransaction() {
							throw new Error("nested sqlite transaction is not supported");
						},
					};
					result = await task(tx);
				});
				return result;
			},
		};
	},
	deleteDatabase(name) {
		return deleteDatabaseAsync(name);
	},
};
