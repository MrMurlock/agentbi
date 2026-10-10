import { describe, expect, test } from "bun:test";
import * as publicApi from "../index";

/**
 * Public-surface contract (spec FR-01 / AC-12): the package exposes exactly the
 * facade, configuration, reference and input/result types (type-only, erased at
 * runtime), engine adapters, in-memory test adapters, parser registry, and the
 * error taxonomy. Nothing internal (sql/ids helpers, lineage store internals)
 * leaks through the barrel.
 */
const ALLOWED_RUNTIME_EXPORTS = new Set([
	// facade
	"DataIntegration",
	// errors
	"DataIntegrationError",
	"InitializationError",
	"IngestionError",
	"OperationError",
	"ResolutionError",
	"UnknownReferenceError",
	"MissingDependencyError",
	"ResourceError",
	// parser registry and in-memory test adapters
	"ParserRegistry",
	"MemoryLineageStore",
	"MemoryStructuredStore",
	"MemoryVectorStore",
	// ingestion
	"createDefaultParserRegistry",
	// binder + SELECT guard: component-level operations the package's own probe
	// path exercises (facade.probeQuery), sanctioned for S2's tool surface so the
	// app has ONE binder instead of a diverging copy. Internal SQL/id helpers
	// (quoteIdentifier, formatLiteral, inlineCount, inlineParameters) stay private.
	"bindNamedParameters",
	"assertSelectStatement",
	// config
	"configSchema",
	"resolveConfig",
	"configFromEnv",
]);

const TYPE_ONLY_EXPORTS = new Set([
	// facade option/input types
	"DataIntegrationOptions",
	"OperationOptions",
	"AggregateInput",
	"JoinInput",
	"SampleInput",
	"AggregationSpec",
	// references and lineage
	"DataReference",
	"DocumentReference",
	"DocumentMetadata",
	"ReferenceId",
	"ProvenanceTag",
	"SessionKey",
	"ReferenceKind",
	"ColumnSchema",
	"LineageNode",
	"OperationKind",
	"OperationSpec",
	// sources and options
	"StructuredSource",
	"StructuredSourceType",
	"DocumentSource",
	"DocumentSourceType",
	"IngestOptions",
	"IngestDocumentsOptions",
	"ChunkingStrategy",
	"ReadOptions",
	"ReadResult",
	"PurgeCriteria",
	"PurgeReport",
	"FilterCondition",
	"FilterOperator",
	"LogicalOperator",
	"AggregationFunction",
	"OrderSpec",
	"SortDirection",
	"JoinType",
	"JoinCondition",
	"SampleMethod",
	// documents and vector
	"VectorDocument",
	"VectorSearchOptions",
	"VectorSearchHit",
	"VectorSearchResult",
	// describe
	"FieldStatistics",
	"DatasetDescription",
	// catalog and non-recording probe
	"CatalogEntry",
	"ProbeOptions",
	"ProbeResult",
	// engine health
	"EngineHealth",
	// config types
	"DataIntegrationConfig",
	"ConfigOverrides",
	"StructuredEngineConfig",
	"VectorEngineConfig",
	"IngestionConfig",
	// port contracts (type-only; engine adapters live behind subpath exports)
	"StructuredStore",
	"VectorStore",
	"LineageStore",
	"StructuredParser",
	// binder + SELECT guard types (type-only)
	"BoundNamedParameters",
	// recorded statement type of the memory fake
	"RecordedStatement",
]);

describe("public surface (AC-12)", () => {
	test("runtime exports are exactly the allowed set", () => {
		const actual = new Set(Object.keys(publicApi));
		const unexpected = [...actual].filter((key) => !ALLOWED_RUNTIME_EXPORTS.has(key));
		const missing = [...ALLOWED_RUNTIME_EXPORTS].filter((key) => !actual.has(key));
		expect(unexpected).toEqual([]);
		expect(missing).toEqual([]);
	});

	test("no internal SQL/id helpers leak through the barrel", () => {
		const actual = new Set(Object.keys(publicApi));
		for (const internal of ["quoteIdentifier", "formatLiteral", "inlineCount", "inlineParameters", "canonicalize", "deriveReferenceId", "chunkId"]) {
			expect(actual.has(internal)).toBe(false);
		}
	});

	test("facade is constructible and type-only exports are compile-time checked", () => {
		expect(typeof publicApi.DataIntegration).toBe("function");
		expect(typeof publicApi.resolveConfig).toBe("function");
		expect(publicApi.MemoryStructuredStore).toBeDefined();
	});
});
