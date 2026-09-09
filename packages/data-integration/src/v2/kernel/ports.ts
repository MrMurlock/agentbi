import type {
	ColumnSchema,
	DocumentReference,
	LineageNode,
	ReferenceId,
	SessionKey,
	VectorDocument,
	VectorSearchOptions,
	VectorSearchResult,
} from "./types";

export interface EngineHealth {
	structured: boolean;
	vector: boolean;
	overall: boolean;
}

export interface StructuredStore {
	initialize?(): Promise<void>;
	execute(sql: string, parameters?: unknown[]): Promise<Record<string, unknown>[]>;
	/** Extracts the result schema of a SELECT without executing it fully (LIMIT 0 probe). */
	describeQuery?(sql: string, parameters?: unknown[]): Promise<ColumnSchema[]>;
	createTable(tableName: string, schema: ColumnSchema[]): Promise<void>;
	insertRows(tableName: string, rows: Record<string, unknown>[]): Promise<void>;
	getTableSchema(tableName: string): Promise<ColumnSchema[]>;
	getRowCount(tableName: string): Promise<number>;
	createView(viewName: string, selectSql: string): Promise<void>;
	viewExists(viewName: string): Promise<boolean>;
	dropTable(tableName: string): Promise<void>;
	dropView?(viewName: string): Promise<void>;
	executeScript(script: string): Promise<void>;
	status(): Promise<boolean>;
	close(): Promise<void>;
}

export interface VectorStore {
	initialize?(): Promise<void>;
	ensureCollection(name: string): Promise<void>;
	addDocuments(collection: string, documents: VectorDocument[]): Promise<DocumentReference[]>;
	search(collection: string, query: string, options: VectorSearchOptions): Promise<VectorSearchResult>;
	status(): Promise<boolean>;
	close(): Promise<void>;
}

export interface LineageStore {
	initialize?(): Promise<void>;
	record(node: LineageNode): Promise<void>;
	get(id: ReferenceId): Promise<LineageNode | undefined>;
	listBySession(session: SessionKey): Promise<LineageNode[]>;
	listCreatedBefore(isoDate: string): Promise<LineageNode[]>;
	dependents(id: ReferenceId): Promise<LineageNode[]>;
	listAll(): Promise<LineageNode[]>;
	delete(id: ReferenceId): Promise<void>;
	deleteMany(ids: ReferenceId[]): Promise<void>;
	status(): Promise<boolean>;
	close(): Promise<void>;
}
