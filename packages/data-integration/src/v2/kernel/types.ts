export type ReferenceId = string;
export type ProvenanceTag = string;
export type SessionKey = string;

export type ReferenceKind = "base" | "derived";

export interface ColumnSchema {
	name: string;
	type: string;
}

export interface DataReference {
	id: ReferenceId;
	kind: ReferenceKind;
	schema: ColumnSchema[];
	rowCount: number;
	provenance?: ProvenanceTag;
	session?: SessionKey;
	createdAt: string;
}

export interface DocumentMetadata {
	filename?: string;
	fileType?: string;
	author?: string;
	createdAt?: string;
	modifiedAt?: string;
	sizeBytes?: number;
	language?: string;
	/** The caller's replace identity, stamped by the documents pipeline verbatim
	 *  from DocumentSource.path (pathless sources have none), applied LAST in the
	 *  merge chain — after options.metadata — so the stamp is authoritative and a
	 *  caller-supplied options.metadata.source is overridden, silently ignored.
	 *  Distinct from `filename` (the extracted basename) so replace-by-path cannot
	 *  collide with extraction. */
	source?: string;
	tags?: string[];
	customFields?: Record<string, unknown>;
}

export interface DocumentReference {
	id: ReferenceId;
	collection: string;
	documentId: string;
	title?: string;
	metadata?: DocumentMetadata;
}

/** Built-in structured source types; open to custom registered formats via string extension. */
export type StructuredSourceType = "csv" | "xlsx" | "xls" | (string & {});

export interface StructuredSource {
	type: StructuredSourceType;
	path?: string;
	sheet?: string;
	content?: string;
}

export type FilterOperator =
	| "eq"
	| "ne"
	| "gt"
	| "gte"
	| "lt"
	| "lte"
	| "in"
	| "notIn"
	| "contains"
	| "startsWith"
	| "endsWith";

export type LogicalOperator = "and" | "or";

export interface FilterCondition {
	field: string;
	operator: FilterOperator;
	value: unknown;
	logicalOperator?: LogicalOperator;
}

export type AggregationFunction = "sum" | "avg" | "count" | "min" | "max" | "stddev";

export interface AggregationSpec {
	fn: AggregationFunction;
	field: string;
	alias?: string;
}

export type SortDirection = "asc" | "desc";

export interface OrderSpec {
	field: string;
	direction: SortDirection;
}

export type JoinType = "inner" | "left" | "right" | "full";

export interface JoinCondition {
	leftField: string;
	rightField: string;
}

export type SampleMethod = "random" | "first" | "last";

export type OperationKind = "ingest" | "filter" | "aggregate" | "join" | "sample" | "query";

export type OperationSpec =
	| { kind: "ingest"; table: string; ephemeral: boolean }
	| { kind: "filter"; conditions: FilterCondition[] }
	| {
			kind: "aggregate";
			groupBy: string[];
			aggregations: AggregationSpec[];
			orderBy: OrderSpec[];
			limit?: number;
	  }
	| { kind: "join"; joinType: JoinType; on: JoinCondition[] }
	| { kind: "sample"; size: number; method: SampleMethod; seed?: number }
	| { kind: "query"; sql: string; parameters?: unknown[] };

export interface LineageNode {
	id: ReferenceId;
	operation: OperationSpec;
	parents: ReferenceId[];
	provenance?: ProvenanceTag;
	session?: SessionKey;
	createdAt: string;
	schema: ColumnSchema[];
	rowCount: number;
}

export interface IngestOptions {
	id: string;
	tag?: ProvenanceTag;
	session?: SessionKey;
	ephemeral?: boolean;
	targetTable?: string;
	detectTypes?: boolean;
	columnMapping?: Record<string, string>;
}

export type ChunkingStrategy = "paragraph" | "sentence" | "token" | "fixed";

export type DocumentSourceType = "pdf" | "txt" | "md" | (string & {});

export interface DocumentSource {
	type: DocumentSourceType;
	path?: string;
	content?: string;
}

export interface IngestDocumentsOptions {
	collection?: string;
	chunkSize?: number;
	chunkOverlap?: number;
	strategy?: ChunkingStrategy;
	/** When true, all prior chunks stamped with this source's path are deleted
	 *  after extraction/chunking succeed (edit-in-place semantics). Requires a
	 *  `path` source: an inline `content` blob has no replace identity. */
	replaceSource?: boolean;
	metadata?: DocumentMetadata;
}

export interface VectorDocument {
	id?: string;
	content: string;
	metadata?: Record<string, unknown>;
}

export interface VectorSearchOptions {
	nResults?: number;
	where?: Record<string, unknown>;
	whereDocument?: Record<string, unknown>;
}

export interface VectorSearchHit {
	documentId: string;
	content: string;
	score: number;
	metadata?: Record<string, unknown>;
}

export interface VectorSearchResult {
	hits: VectorSearchHit[];
}

export interface ReadOptions {
	limit?: number;
	offset?: number;
}

export interface ReadResult {
	rows: Record<string, unknown>[];
	schema: ColumnSchema[];
	rowCount: number;
}

export interface FieldStatistics {
	count: number;
	nullCount: number;
	uniqueCount?: number;
	/**
	 * The column's value set, present only when `describe` was asked for one *and*
	 * the column qualified: 2 to `valuesLimit` distinct values, truncated to
	 * `maxValueChars` characters. A column with a single distinct value has no set
	 * — a constant tells a reader nothing they cannot read off `min`/`max`.
	 *
	 * Split on commas in SQL-then-code order, so a value that itself contains a
	 * comma arrives as two entries. Deliberate: a guard that dropped such values
	 * would silently discard legitimate input.
	 */
	values?: string[];
	min?: unknown;
	max?: unknown;
	mean?: number;
	median?: number;
	stddev?: number;
}

/**
 * Options for `describe`.
 *
 * There is deliberately no default for `valuesLimit`: a caller that does not ask
 * for value sets pays nothing for them, and the statements `describe` issues stay
 * exactly what they were. A caller that wants them opts in with its own cap.
 */
export interface DescribeOptions {
	/** Columns to describe; omitted means every column. */
	fields?: string[];
	/**
	 * Fetch a value set for columns whose distinct count is between 2 and this
	 * number, inclusive. Omitted means no value sets are fetched at all.
	 */
	valuesLimit?: number;
	/**
	 * Caps the serialised value set, and is **required** whenever `valuesLimit` is
	 * set: `valuesLimit` bounds how many values there are and nothing about how
	 * long they are, so without this a high-cardinality column puts an unbounded
	 * string into every prompt that reads it (`customer.last_name`, 1247 distinct,
	 * serialises to 17,531 bytes on the real ops data).
	 *
	 * **Characters, not bytes.** The cap is applied in SQL with `left()`, which
	 * counts characters — measured, `left(x, 6)` over 2-byte-per-character text
	 * yields 6 characters and 12 bytes. So this is a byte bound only for ASCII
	 * data, which is what the ops corpus is; the name says what the implementation
	 * does rather than what it cannot promise.
	 */
	maxValueChars?: number;
}

export interface DatasetDescription {
	reference: DataReference;
	statistics: Record<string, FieldStatistics>;
}

/** One durable, non-ephemeral base reference in the dataset catalog. */
export interface CatalogEntry {
	id: ReferenceId;
	schema: ColumnSchema[];
	rowCount: number;
	provenance: ProvenanceTag | null;
}

export interface ProbeOptions {
	/** Maximum number of sample rows to return; omitted means no sample rows are fetched. */
	limit?: number;
}

export interface ProbeResult {
	schema: ColumnSchema[];
	rowCount: number;
	sample?: Record<string, unknown>[];
}

export type PurgeCriteria = { session: SessionKey } | { olderThan: string } | { all: true };

export interface PurgeReport {
	deleted: ReferenceId[];
	droppedBases: ReferenceId[];
	kept: { id: ReferenceId; reason: string }[];
}
