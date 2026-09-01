import { DuckDBInstance } from '@duckdb/node-api';
import type { Config } from "@/config/schema";
import type { DatasetReference } from "@/types";
import { ReferenceManager } from "./ReferenceManager";

export class DuckDBManager {
	private db: any = null;
	private config: Config["duckdb"];
	private referenceManager: ReferenceManager;
	private initialized = false;

	constructor(config: Config["duckdb"] | undefined = undefined) {
		this.config = config || {
			databasePath: ":memory:",
			readonly: false,
			threads: 4,
		};
		this.referenceManager = new ReferenceManager();
	}

	async initialize(): Promise<void> {
		if (this.initialized) {
			return;
		}

		try {
			this.db = await DuckDBInstance.create(this.config.databasePath || ":memory:");
			
			if (this.config.memoryLimit) {
				await this.db.exec(`SET memory_limit='${this.config.memoryLimit}'`);
			}
			
			if (this.config.threads) {
				await this.db.exec(`SET threads=${this.config.threads}`);
			}

			this.initialized = true;
		} catch (error) {
			throw new Error(`Failed to initialize DuckDB: ${error}`);
		}
	}

	async createTable(schema: string): Promise<void> {
		if (!this.db) {
			throw new Error("DuckDB not initialized");
		}

		try {
			await this.db.exec(schema);
		} catch (error) {
			throw new Error(`Failed to create table: ${error}`);
		}
	}

	async insertData(tableName: string, data: Record<string, unknown>[], agentId: string, operationId: string): Promise<DatasetReference> {
		if (!this.db) {
			throw new Error("DuckDB not initialized");
		}

		if (data.length === 0) {
			throw new Error("No data to insert");
		}

		try {
			const columns = Object.keys(data[0]);
			const placeholders = columns.map(() => "?").join(", ");
			const columnNames = columns.join(", ");

			const conn = await this.db.connect();
			
			for (const row of data) {
				const values = columns.map(col => row[col]);
				const query = `INSERT INTO ${tableName} (${columnNames}) VALUES (${placeholders})`;
				await conn.run(query, ...values);
			}

			await conn.close();

			// Create reference for the inserted data
			const schema = await this.getTableSchema(tableName);
			const rowCount = await this.getRowCount(tableName);

			return this.referenceManager.createReference(agentId, operationId, schema, rowCount, tableName);
		} catch (error) {
			throw new Error(`Failed to insert data: ${error}`);
		}
	}

	async query(query: string, parameters?: unknown[]): Promise<Record<string, unknown>[]> {
		if (!this.db) {
			throw new Error("DuckDB not initialized");
		}

		try {
			const conn = await this.db.connect();
			const result = await conn.all(query, ...(parameters || []));
			await conn.close();
			return result as Record<string, unknown>[];
		} catch (error) {
			throw new Error(`Query failed: ${error}`);
		}
	}
	
	async queryReference(query: string, agentId: string, operationId: string, parameters?: unknown[]): Promise<DatasetReference> {
		const data = await this.query(query, parameters);
		
		// Infer schema from data
		const schema = data.length > 0 
			? Object.keys(data[0]).map(key => ({ name: key, type: this.inferType(data[0][key]) }))
			: [];

		// Create temp view for this query result
		const tempViewName = `temp_${agentId}_${operationId}_${Date.now()}`;
		await this.createTable(`CREATE TEMP VIEW ${tempViewName} AS ${query}`);

		return this.referenceManager.createReference(agentId, operationId, schema, data.length, tempViewName);
	}

	private inferType(value: unknown): string {
		if (value === null || value === undefined) return "VARCHAR";
		if (typeof value === "number") return Number.isInteger(value) ? "INTEGER" : "DOUBLE";
		if (typeof value === "boolean") return "BOOLEAN";
		return "VARCHAR";
	}

	async getTableSchema(tableName: string): Promise<{ name: string; type: string }[]> {
		if (!this.db) {
			throw new Error("DuckDB not initialized");
		}

		try {
			const schema = await this.query(`
				SELECT column_name as name, data_type as type 
				FROM information_schema.columns 
				WHERE table_name = '${tableName}'
				ORDER BY ordinal_position
			`);
			return schema as { name: string; type: string }[];
		} catch (error) {
			throw new Error(`Failed to get table schema: ${error}`);
		}
	}

	async getRowCount(tableName: string): Promise<number> {
		if (!this.db) {
			throw new Error("DuckDB not initialized");
		}

		try {
			const result = await this.query(`SELECT COUNT(*) as count FROM ${tableName}`);
			return (result[0]?.count as number) || 0;
		} catch (error) {
			throw new Error(`Failed to get row count: ${error}`);
		}
	}

	async executeScript(script: string): Promise<void> {
		if (!this.db) {
			throw new Error("DuckDB not initialized");
		}

		try {
			await this.db.exec(script);
		} catch (error) {
			throw new Error(`Failed to execute script: ${error}`);
		}
	}

	async close(): Promise<void> {
		this.referenceManager.cleanup();
		if (this.db) {
			await this.db.close();
			this.db = null;
			this.initialized = false;
		}
	}

	isInitialized(): boolean {
		return this.initialized;
	}

	getReferenceManager(): ReferenceManager {
		return this.referenceManager;
	}

	async createDatasetReference(
		agentId: string,
		operationId: string,
		viewName: string,
	): Promise<DatasetReference> {
		const schema = await this.getTableSchema(viewName);
		const rowCount = await this.getRowCount(viewName);

		return this.referenceManager.createReference(agentId, operationId, schema, rowCount, viewName);
	}
}