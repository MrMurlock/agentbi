import type { StructuredStore } from "../../kernel/ports";
import type { ColumnSchema } from "../../kernel/types";
import { ResourceError } from "../../kernel/errors";

export interface RecordedStatement {
	sql: string;
	parameters: unknown[];
}

interface StoredTable {
	schema: ColumnSchema[];
	rows: Record<string, unknown>[];
}

interface CannedResult {
	match: (sql: string) => boolean;
	rows: Record<string, unknown>[];
}

interface CannedSchema {
	match: (sql: string) => boolean;
	schema: ColumnSchema[];
}

/**
 * In-memory structured store fake for kernel tests.
 *
 * Genuinely implements table/view lifecycle (create, insert, schema, row count,
 * views, drop). `execute` cannot run arbitrary SQL: tests enqueue canned results
 * matched by predicate, and every statement executed through the store is recorded
 * with its bound parameters so kernel tests can assert what SQL would run and that
 * values are bound, not interpolated.
 */
export class MemoryStructuredStore implements StructuredStore {
	readonly statements: RecordedStatement[] = [];
	private tables = new Map<string, StoredTable>();
	private views = new Map<string, string>();
	private canned: CannedResult[] = [];
	private cannedSchemas: CannedSchema[] = [];

	enqueueCannedResult(match: (sql: string) => boolean, rows: Record<string, unknown>[]): void {
		this.canned.push({ match, rows });
	}

	enqueueCannedSchema(match: (sql: string) => boolean, schema: ColumnSchema[]): void {
		this.cannedSchemas.push({ match, schema });
	}

	clearCannedResults(): void {
		this.canned = [];
	}

	async describeQuery(sql: string, parameters: unknown[] = []): Promise<ColumnSchema[]> {
		this.statements.push({ sql, parameters });
		const canned = this.cannedSchemas.find((entry) => entry.match(sql));
		if (!canned) {
			return [];
		}
		return structuredClone(canned.schema);
	}

	async execute(sql: string, parameters: unknown[] = []): Promise<Record<string, unknown>[]> {
		this.statements.push({ sql, parameters });
		const canned = this.canned.find((entry) => entry.match(sql));
		if (!canned) {
			throw new ResourceError(`No canned result configured for statement: ${sql}`);
		}
		return canned.rows;
	}

	async createTable(tableName: string, schema: ColumnSchema[]): Promise<void> {
		this.tables.set(tableName, { schema: structuredClone(schema), rows: [] });
	}

	async insertRows(tableName: string, rows: Record<string, unknown>[]): Promise<void> {
		const table = this.table(tableName);
		table.rows.push(...structuredClone(rows));
	}

	async getTableSchema(tableName: string): Promise<ColumnSchema[]> {
		const table = this.tables.get(tableName);
		if (!table) {
			return [];
		}
		return structuredClone(table.schema);
	}

	async getRowCount(tableName: string): Promise<number> {
		return this.table(tableName).rows.length;
	}

	async createView(viewName: string, selectSql: string): Promise<void> {
		this.views.set(viewName, selectSql);
		// Record the statement a real engine would execute, for kernel SQL inspection.
		this.statements.push({ sql: `CREATE TEMP VIEW ${viewName} AS ${selectSql}`, parameters: [] });
	}

	async viewExists(viewName: string): Promise<boolean> {
		return this.views.has(viewName);
	}

	async dropView(viewName: string): Promise<void> {
		this.views.delete(viewName);
	}

	async dropTable(tableName: string): Promise<void> {
		this.tables.delete(tableName);
	}

	async executeScript(script: string): Promise<void> {
		this.statements.push({ sql: script, parameters: [] });
	}

	async status(): Promise<boolean> {
		return true;
	}

	async close(): Promise<void> {
		this.tables.clear();
		this.views.clear();
		this.canned = [];
	}

	table(tableName: string): StoredTable {
		const table = this.tables.get(tableName);
		if (!table) {
			throw new ResourceError(`Unknown table "${tableName}"`);
		}
		return table;
	}

	viewSelectSql(viewName: string): string | undefined {
		return this.views.get(viewName);
	}
}
