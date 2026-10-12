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
	/**
	 * Deletes chunks whose metadata matches ALL `where` entries — flat equality on
	 * SCALAR-STORAGE fields only: keys whose values were string/number/boolean at
	 * ingest time. STATED LIMITATION (stale across engines): keys that stored an
	 * array or object at ingest (DocumentMetadata.tags[], customFields{}) are
	 * sanitized by chroma (array→joined string, object→JSON) while Memory keeps
	 * them raw, so even a primitive-valued where on THOSE keys matches on Chroma
	 * and never on Memory (`{tags:"a,b"}`). The engine translation of `where`
	 * (chroma's structure vs memory's maps) stays inside each engine; the port
	 * stays flat and scalar-storage-scoped so a caller cannot construct filters
	 * that rely on chroma's sanitization and thereby diverge from Memory.
	 *
	 * Returns the REAL number deleted: Memory counts removals directly; Chroma
	 * computes an adapter-side ARITHMETIC DELTA of collection.count() before vs
	 * after the delete — the deployed compose server is chroma 1.0.0, whose
	 * `/delete` returns `{}` with no count on the wire, so the client's own
	 * `deleted ?? 0` always reports 0 (even on real deletions); the delta is the
	 * only honest source of the number, at the cost of racing only under
	 * concurrent writers. MISSING-COLLECTION mapping is 0-on-not-found ONLY:
	 * Memory returns 0 outright; Chroma maps only ChromaNotFoundError
	 * (404-mapped) to 0 at the resolution step — before any count is taken — and
	 * propagates every other failure — a transient connection error must never
	 * masquerade as "0 deleted" and leave stale chunks silently.
	 *
	 * An EMPTY `where` (no own keys) is REJECTED with OperationError on both
	 * engines, BEFORE collection resolution and any store effect: a zero-key
	 * filter has undefined semantics — on Memory it would vacuously match every
	 * metadata-bearing document (delete-all hazard), and chromadb's own client
	 * rejects it client-side (`validateWhere` on key count != 1) but only after
	 * the collection resolution + count() round-trips, with an error outside this
	 * package's taxonomy. The facade never passes one: its only where is
	 * `{ source: <stamped path> }`.
	 */
	deleteDocuments(collection: string, where: Record<string, string | number | boolean>): Promise<number>;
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
