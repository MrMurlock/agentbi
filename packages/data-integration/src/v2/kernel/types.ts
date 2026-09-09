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
	extractMetadata?: boolean;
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
	min?: unknown;
	max?: unknown;
	mean?: number;
	median?: number;
	stddev?: number;
}

export interface DatasetDescription {
	reference: DataReference;
	statistics: Record<string, FieldStatistics>;
}

export type PurgeCriteria = { session: SessionKey } | { olderThan: string } | { all: true };

export interface PurgeReport {
	deleted: ReferenceId[];
	droppedBases: ReferenceId[];
	kept: { id: ReferenceId; reason: string }[];
}
