import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DuckDBInstance, type DuckDBConnection, type DuckDBValue } from "@duckdb/node-api";
import type { StructuredStore } from "../../kernel/ports";
import type { ColumnSchema } from "../../kernel/types";
import type { StructuredEngineConfig } from "../../config";
import { InitializationError, OperationError } from "../../kernel/errors";
import { quoteIdentifier } from "../../kernel/sql";

export function toDuckDBValue(value: unknown): DuckDBValue {
	if (value === undefined) {
		return null;
	}
	if (value === null || typeof value === "string" || typeof value === "boolean") {
		return value;
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			throw new OperationError(`Unsupported non-finite parameter value: ${value}`);
		}
		return value;
	}
	if (typeof value === "bigint") {
		return value;
	}
	throw new OperationError(`Unsupported parameter value of type ${typeof value}`);
}

/** Builds a single multi-row INSERT statement (bulk insertion, not per-row round trips). */
export function buildInsertSql(tableName: string, columns: string[], rowCount: number): string {
	const columnList = columns.map(quoteIdentifier).join(", ");
	const rowPlaceholder = `(${columns.map(() => "?").join(", ")})`;
	const rowGroups = Array.from({ length: rowCount }, () => rowPlaceholder);
	return `INSERT INTO ${quoteIdentifier(tableName)} (${columnList}) VALUES ${rowGroups.join(", ")}`;
}

export const INSERT_CHUNK_ROWS = 500;

/**
 * Normalizes JS-native result values into the kernel's JSON-friendly contract:
 * BigInt integers become numbers when safe, strings otherwise (no precision loss).
 */
export function normalizeResultValue(value: unknown): unknown {
	if (typeof value === "bigint") {
		return value <= Number.MAX_SAFE_INTEGER && value >= Number.MIN_SAFE_INTEGER ? Number(value) : String(value);
	}
	return value;
}

export function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
	const normalized: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(row)) {
		normalized[key] = normalizeResultValue(value);
	}
	return normalized;
}

export class DuckDBStructuredEngine implements StructuredStore {
	private instance: DuckDBInstance | null = null;
	private connection: DuckDBConnection | null = null;
	private createdViews = new Set<string>();

	constructor(private readonly config: StructuredEngineConfig) {}

	async initialize(): Promise<void> {
		if (this.connection) {
			return;
		}
		try {
			if (this.config.databasePath !== ":memory:" && !this.config.readonly) {
				const parent = dirname(this.config.databasePath);
				if (parent !== "" && parent !== ".") {
					mkdirSync(parent, { recursive: true });
				}
			}
			const options = this.config.readonly ? { access_mode: "READ_ONLY" } : undefined;
			const instance = await DuckDBInstance.create(this.config.databasePath, options);
			const connection = await instance.connect();
			this.instance = instance;
			this.connection = connection;
			if (this.config.memoryLimit) {
				await connection.run(`SET memory_limit='${this.config.memoryLimit}'`);
			}
			if (this.config.threads) {
				await connection.run(`SET threads=${this.config.threads}`);
			}
		} catch (error) {
			this.instance = null;
			this.connection = null;
			throw new InitializationError(`Failed to initialize DuckDB engine at "${this.config.databasePath}"`, {
				cause: error,
			});
		}
	}

	private conn(): DuckDBConnection {
		if (!this.connection) {
			throw new InitializationError("DuckDB engine is not initialized");
		}
		return this.connection;
	}

	async execute(sql: string, parameters: unknown[] = []): Promise<Record<string, unknown>[]> {
		try {
			const result = await this.conn().run(sql, parameters.map(toDuckDBValue));
			const rows = await result.getRowObjectsJS();
			return rows.map(normalizeRow);
		} catch (error) {
			if (error instanceof OperationError) {
				throw error;
			}
			throw new OperationError(`Statement failed: ${sql.slice(0, 120)}`, { cause: error });
		}
	}

	async describeQuery(sql: string, parameters: unknown[] = []): Promise<ColumnSchema[]> {
		try {
			const result = await this.conn().run(`SELECT * FROM (${sql}) AS __di_q LIMIT 0`, parameters.map(toDuckDBValue));
			return result.columnNames().map((name, index) => ({
				name,
				// The type object's toString() is the same spelling information_schema
				// reports for stored tables ("BIGINT", "VARCHAR", "DECIMAL(10,2)", …),
				// so query-derived and table-derived schema strings stay interchangeable.
				// columnTypeJson() returns a descriptor OBJECT and stringifies as
				// "[object Object]" — that was the bug.
				type: result.columnType(index).toString(),
			}));
		} catch (error) {
			throw new OperationError(`Failed to describe query: ${sql.slice(0, 120)}`, { cause: error });
		}
	}

	async createTable(tableName: string, schema: ColumnSchema[]): Promise<void> {
		const columnList = schema.map((column) => `${quoteIdentifier(column.name)} ${column.type}`).join(", ");
		try {
			await this.conn().run(`DROP TABLE IF EXISTS ${quoteIdentifier(tableName)}`);
			await this.conn().run(`CREATE TABLE ${quoteIdentifier(tableName)} (${columnList})`);
		} catch (error) {
			throw new OperationError(`Failed to create table "${tableName}"`, { cause: error });
		}
	}

	async insertRows(tableName: string, rows: Record<string, unknown>[]): Promise<void> {
		if (rows.length === 0) {
			return;
		}
		const first = rows[0];
		if (!first) {
			return;
		}
		const columns = Object.keys(first);
		try {
			for (let start = 0; start < rows.length; start += INSERT_CHUNK_ROWS) {
				const chunk = rows.slice(start, start + INSERT_CHUNK_ROWS);
				const sql = buildInsertSql(tableName, columns, chunk.length);
				const values = chunk.flatMap((row) => columns.map((column) => toDuckDBValue(row[column])));
				await this.conn().run(sql, values);
			}
		} catch (error) {
			throw new OperationError(`Failed to insert rows into "${tableName}"`, { cause: error });
		}
	}

	async getTableSchema(tableName: string): Promise<ColumnSchema[]> {
		const rows = await this.execute(
			`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ? ORDER BY ordinal_position`,
			[tableName],
		);
		return rows.map((row) => ({ name: String(row.column_name), type: String(row.data_type) }));
	}

	async getRowCount(tableName: string): Promise<number> {
		const rows = await this.execute(`SELECT COUNT(*)::BIGINT AS n FROM ${quoteIdentifier(tableName)}`);
		return Number(rows[0]?.n ?? 0);
	}

	async createView(viewName: string, selectSql: string): Promise<void> {
		try {
			await this.conn().run(`CREATE TEMP VIEW ${quoteIdentifier(viewName)} AS ${selectSql}`);
			this.createdViews.add(viewName);
		} catch (error) {
			throw new OperationError(`Failed to create view "${viewName}"`, { cause: error });
		}
	}

	async viewExists(viewName: string): Promise<boolean> {
		if (this.createdViews.has(viewName)) {
			return true;
		}
		const rows = await this.execute(
			`SELECT COUNT(*)::BIGINT AS n FROM information_schema.tables WHERE table_name = ? AND table_type = 'VIEW'`,
			[viewName],
		);
		return Number(rows[0]?.n ?? 0) > 0;
	}

	async dropView(viewName: string): Promise<void> {
		try {
			await this.conn().run(`DROP VIEW IF EXISTS ${quoteIdentifier(viewName)}`);
			this.createdViews.delete(viewName);
		} catch (error) {
			throw new OperationError(`Failed to drop view "${viewName}"`, { cause: error });
		}
	}

	async dropTable(tableName: string): Promise<void> {
		try {
			await this.conn().run(`DROP TABLE IF EXISTS ${quoteIdentifier(tableName)}`);
		} catch (error) {
			throw new OperationError(`Failed to drop table "${tableName}"`, { cause: error });
		}
	}

	async executeScript(script: string): Promise<void> {
		try {
			const extracted = await this.conn().extractStatements(script);
			for (let index = 0; index < extracted.count; index += 1) {
				const statement = await extracted.prepare(index);
				await statement.run();
			}
		} catch (error) {
			throw new OperationError("Failed to execute script", { cause: error });
		}
	}

	async status(): Promise<boolean> {
		return this.connection !== null && this.instance !== null;
	}

	async close(): Promise<void> {
		this.createdViews.clear();
		if (this.connection) {
			this.connection.closeSync();
			this.connection = null;
		}
		if (this.instance) {
			this.instance.closeSync();
			this.instance = null;
		}
	}
}
