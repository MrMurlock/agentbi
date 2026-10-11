import { InitializationError, IngestionError, MissingDependencyError, OperationError, UnknownReferenceError } from "./errors";
import { deriveReferenceId } from "./ids";
import type { EngineHealth, LineageStore, StructuredStore, VectorStore } from "./ports";
import type { ParserRegistry } from "./parsers";
import { assertSelectStatement, bindNamedParameters, inlineParameters, quoteIdentifier } from "./sql";
import {
	buildAggregateSelect,
	buildFilterSelect,
	buildJoinSelect,
	buildSampleSelect,
	derivedViewName,
	requireFields,
	staticSchemaForOperation,
} from "./operations";
import type {
	AggregationFunction,
	CatalogEntry,
	DatasetDescription,
	FieldStatistics,
	FilterCondition,
	AggregationSpec,
	ColumnSchema,
	DataReference,
	DescribeOptions,
	IngestOptions,
	JoinCondition,
	JoinType,
	LineageNode,
	DocumentSource,
	DocumentReference,
	IngestDocumentsOptions,
	OperationSpec,
	ProbeOptions,
	ProbeResult,
	PurgeCriteria,
	PurgeReport,
	ReadOptions,
	ReadResult,
	SampleMethod,
	SessionKey,
	StructuredSource,
	VectorSearchOptions,
	VectorSearchResult,
	SortDirection,
} from "./types";
import { defaultTableName, mapIngestedData } from "../ingestion/schema-mapper";
import { createDefaultParserRegistry } from "../ingestion";
import { resolveConfig, type ConfigOverrides, type DataIntegrationConfig } from "../config";
import { DuckDBStructuredEngine } from "../engines/duckdb/structured-engine";
import { StoreBackedLineageStore } from "../engines/duckdb/lineage-store";
import { MemoryLineageStore } from "../engines/memory/lineage-store";
import { ChromaVectorEngine, type EmbeddingFunction } from "../engines/chroma/vector-engine";
import { processDocumentSource } from "../ingestion/documents/documents";

export interface DataIntegrationOptions {
	config?: ConfigOverrides;
	engines?: {
		structured?: StructuredStore;
		vector?: VectorStore;
		lineageStore?: LineageStore;
	};
	parsers?: ParserRegistry;
	embeddingFunction?: EmbeddingFunction;
	/** When true, the default vector engine is created eagerly and initialized with the facade (server mode; requires the Chroma service). */
	strictEngines?: boolean;
}

export interface OperationOptions {
	session?: SessionKey;
	/** Origin provenance tag — only meaningful for root queries (no parent reference). */
	tag?: string;
}

export interface AggregateInput {
	groupBy?: string[];
	aggregations: Record<string, { fn: AggregationFunction; field: string; alias?: string }>;
	orderBy?: { field: string; direction: SortDirection }[];
	limit?: number;
}

export interface JoinInput {
	joinType: JoinType;
	on: JoinCondition[];
}

export interface SampleInput {
	size: number;
	method?: SampleMethod;
	seed?: number;
}

export type { AggregationSpec };

interface ResolvedRelation {
	node: LineageNode;
	relation: string;
}

/** The two numbers that bound one column's value set, both already validated. */
interface ValueSetBounds {
	valuesLimit: number;
	maxValueChars: number;
}

/**
 * Decide whether this call fetches value sets, and under what bounds.
 *
 * `valuesLimit` is the opt-in and has no default: without it the aggregate is
 * exactly what it was before value sets existed. `maxValueChars` is required
 * alongside it, because the distinct count bounds how *many* values there are and
 * nothing about how *long* they are.
 */function resolveValueSetOptions(options?: DescribeOptions): ValueSetBounds | undefined {
	if (options?.valuesLimit === undefined) {
		return undefined;
	}
	if (!Number.isInteger(options.valuesLimit) || options.valuesLimit < 1) {
		throw new OperationError("describe valuesLimit must be a positive integer");
	}
	if (options.maxValueChars === undefined) {
		throw new OperationError("describe maxValueChars is required when valuesLimit is set");
	}
	if (!Number.isInteger(options.maxValueChars) || options.maxValueChars < 1) {
		throw new OperationError("describe maxValueChars must be a positive integer");
	}
	return { valuesLimit: options.valuesLimit, maxValueChars: options.maxValueChars };
}

function referenceFromNode(node: LineageNode): DataReference {
	return {
		id: node.id,
		kind: node.operation.kind === "ingest" ? "base" : "derived",
		schema: node.schema,
		rowCount: node.rowCount,
		provenance: node.provenance,
		session: node.session,
		createdAt: node.createdAt,
	};
}

export class DataIntegration {
	private readonly structured: StructuredStore;
	private readonly lineage: LineageStore;
	private vector: VectorStore | undefined;
	private readonly parsers: ParserRegistry;
	private readonly config: DataIntegrationConfig;
	private readonly embeddingFunction: EmbeddingFunction | undefined;
	private initialized = false;
	private initializationPromise: Promise<void> | null = null;

	constructor(options?: DataIntegrationOptions) {
		this.config = resolveConfig(options?.config);
		const engines = options?.engines;
		const usingDefaultStructured = engines?.structured === undefined;
		this.structured = engines?.structured ?? new DuckDBStructuredEngine(this.config.structured);
		this.lineage =
			engines?.lineageStore ??
			(usingDefaultStructured ? new StoreBackedLineageStore(this.structured) : new MemoryLineageStore());
		this.vector =
			engines?.vector ??
			(options?.strictEngines === true ? new ChromaVectorEngine(this.config.vector, options?.embeddingFunction) : undefined);
		this.parsers = options?.parsers ?? createDefaultParserRegistry();
		this.embeddingFunction = options?.embeddingFunction;
	}

	private async ensureInitialized(): Promise<void> {
		if (this.initialized) {
			return;
		}
		if (!this.initializationPromise) {
			this.initializationPromise = this.doInitialize().finally(() => {
				this.initializationPromise = null;
			});
		}
		await this.initializationPromise;
	}

	private async doInitialize(): Promise<void> {
		await this.structured.initialize?.();
		await this.lineage.initialize?.();
		await this.vector?.initialize?.();
		this.initialized = true;
	}

	/**
	 * The default vector engine is lazy: created and initialized on first document
	 * use, so structured-only consumers (and kernel tests) never require Chroma.
	 * Injected engines and strictEngines mode are honored as-is.
	 */
	private async ensureVector(): Promise<VectorStore> {
		if (!this.vector) {
			const engine = new ChromaVectorEngine(this.config.vector, this.embeddingFunction);
			await engine.initialize();
			this.vector = engine;
		}
		return this.vector;
	}

	async initialize(): Promise<void> {
		await this.ensureInitialized();
	}

	async ingest(source: StructuredSource, options: IngestOptions): Promise<DataReference> {
		await this.ensureInitialized();
		if (options.id === undefined || options.id.trim() === "") {
			throw new IngestionError("Ingest requires a caller-provided base id");
		}

		const parser = this.parsers.get(source.type);
		const rawRows = await parser.parse(source);
		if (rawRows.length === 0) {
			throw new IngestionError(`No data found in ${source.type} source`);
		}

		const mapped = mapIngestedData(rawRows, options.columnMapping);
		const tableName =
			options.targetTable !== undefined && options.targetTable.trim() !== ""
				? options.targetTable.trim()
				: defaultTableName(source, options.id);
		const detectTypes = options.detectTypes !== false;

		let schema: ColumnSchema[];
		const existingSchema = await this.tryGetTableSchema(tableName);
		if (detectTypes) {
			schema = mapped.schema;
		} else {
			schema = existingSchema ?? mapped.columns.map((column) => ({ name: column, type: "VARCHAR" }));
		}

		await this.structured.createTable(tableName, schema);
		await this.structured.insertRows(tableName, mapped.rows);

		const createdAt = new Date().toISOString();
		const node: LineageNode = {
			id: options.id,
			operation: { kind: "ingest", table: tableName, ephemeral: options.ephemeral === true },
			parents: [],
			provenance: options.tag,
			session: options.session,
			createdAt,
			schema,
			rowCount: mapped.rows.length,
		};
		await this.lineage.record(node);

		return {
			id: options.id,
			kind: "base",
			schema,
			rowCount: mapped.rows.length,
			provenance: options.tag,
			session: options.session,
			createdAt,
		};
	}

	async read(target: DataReference | string, options?: ReadOptions): Promise<ReadResult> {
		await this.ensureInitialized();
		const id = typeof target === "string" ? target : target.id;
		const node = await this.lineage.get(id);
		if (!node) {
			throw new UnknownReferenceError(`Unknown reference "${id}"`);
		}

		const params: unknown[] = [];
		let pagination = "";
		if (options?.limit !== undefined) {
			pagination += " LIMIT ?";
			params.push(options.limit);
		}
		if (options?.offset !== undefined) {
			pagination += " OFFSET ?";
			params.push(options.offset);
		}

		let sql: string;
		if (node.operation.kind === "ingest") {
			sql = `SELECT * FROM ${quoteIdentifier(node.operation.table)}${pagination}`;
		} else if (node.operation.kind === "query") {
			// Query-derived references read via direct bound execution (no view needed).
			sql = `SELECT * FROM (${node.operation.sql}) AS __di_read${pagination}`;
			params.unshift(...(node.operation.parameters ?? []));
		} else {
			const view = await this.ensureMaterialized(node);
			sql = `SELECT * FROM ${quoteIdentifier(view)}${pagination}`;
		}

		const rows = await this.structured.execute(sql, params);
		return { rows, schema: node.schema, rowCount: node.rowCount };
	}

	async executeScript(script: string): Promise<void> {
		await this.ensureInitialized();
		await this.structured.executeScript(script);
	}

	async filter(
		target: DataReference | string,
		conditions: FilterCondition[],
		options?: OperationOptions,
	): Promise<DataReference> {
		await this.ensureInitialized();
		const parent = await this.relationOf(target);
		requireFields(
			conditions.map((condition) => condition.field),
			parent.node.schema,
			"filter conditions",
		);
		const operation: OperationSpec = { kind: "filter", conditions };
		const built = buildFilterSelect(parent.relation, conditions);
		return this.derive(parent, operation, built, { session: options?.session });
	}

	async aggregate(
		target: DataReference | string,
		input: AggregateInput,
		options?: OperationOptions,
	): Promise<DataReference> {
		await this.ensureInitialized();
		const parent = await this.relationOf(target);
		const groupBy = input.groupBy ?? [];
		const aggregations: AggregationSpec[] = Object.entries(input.aggregations)
			.map(([key, spec]) => ({ fn: spec.fn, field: spec.field, alias: spec.alias ?? key }))
			.sort((left, right) => (left.alias < right.alias ? -1 : left.alias > right.alias ? 1 : 0));

		const referencedFields = [
			...groupBy,
			...aggregations.filter((spec) => spec.field !== "*").map((spec) => spec.field),
		];
		requireFields(referencedFields, parent.node.schema, "aggregate");
		const aggregateAliases = new Set(aggregations.map((spec) => spec.alias));
		for (const order of input.orderBy ?? []) {
			if (!groupBy.includes(order.field) && !aggregateAliases.has(order.field)) {
				throw new OperationError(
					`Order by field "${order.field}" must be a grouping field or an aggregation alias`,
				);
			}
		}

		const operation: OperationSpec = {
			kind: "aggregate",
			groupBy,
			aggregations,
			orderBy: (input.orderBy ?? []).map((order) => ({ field: order.field, direction: order.direction })),
			limit: input.limit,
		};
		const built = buildAggregateSelect(parent.relation, groupBy, aggregations, operation.orderBy, input.limit);
		return this.derive(parent, operation, built, { session: options?.session });
	}

	async join(
		left: DataReference | string,
		right: DataReference | string,
		input: JoinInput,
		options?: OperationOptions,
	): Promise<DataReference> {
		await this.ensureInitialized();
		const leftRelation = await this.relationOf(left);
		const rightRelation = await this.relationOf(right);
		requireFields(
			input.on.map((condition) => condition.leftField),
			leftRelation.node.schema,
			"join (left)",
		);
		requireFields(
			input.on.map((condition) => condition.rightField),
			rightRelation.node.schema,
			"join (right)",
		);

		const operation: OperationSpec = { kind: "join", joinType: input.joinType, on: input.on };
		const built = buildJoinSelect(
			{ relation: leftRelation.relation, schema: leftRelation.node.schema },
			{ relation: rightRelation.relation, schema: rightRelation.node.schema },
			input.joinType,
			input.on,
		);
		return this.derive(leftRelation, operation, { sql: built.sql }, { session: options?.session, right: rightRelation });
	}

	async sample(
		target: DataReference | string,
		input: SampleInput,
		options?: OperationOptions,
	): Promise<DataReference> {
		await this.ensureInitialized();
		const parent = await this.relationOf(target);
		if (!Number.isInteger(input.size) || input.size <= 0) {
			throw new OperationError("Sample size must be a positive integer");
		}
		const method = input.method ?? "random";

		const stableColumn = parent.node.schema[0]?.name;
		let built = buildSampleSelect(parent.relation, input.size, method, stableColumn, input.seed);
		if (built.needsCount) {
			const total = await this.relationRowCount(parent.relation);
			const offset = Math.max(0, total - input.size);
			built = { ...built, sql: built.sql.replace("@offset@", String(offset)) };
		}

		const operation: OperationSpec = {
			kind: "sample",
			size: input.size,
			method,
			seed: input.seed,
		};
		return this.derive(parent, operation, built, { session: options?.session });
	}

	async describe(
		target: DataReference | string,
		options?: DescribeOptions,
	): Promise<DatasetDescription> {
		await this.ensureInitialized();
		const { node, relation } = await this.relationOf(target);
		const fields = options?.fields ?? node.schema.map((column) => column.name);
		requireFields(fields, node.schema, "describe");
		const valueSets = resolveValueSetOptions(options);

		const statistics: Record<string, FieldStatistics> = {};
		for (const field of fields) {
			statistics[field] = await this.describeField(relation, field, node.schema, valueSets);
		}
		return { reference: referenceFromNode(node), statistics };
	}

	async query(
		target: DataReference | string | undefined,
		sql: string,
		parameters: unknown[] = [],
		options?: OperationOptions,
	): Promise<DataReference> {
		await this.ensureInitialized();
		if (sql.trim() === "") {
			throw new OperationError("Query SQL must not be empty");
		}
		const parent = target === undefined ? undefined : await this.relationOf(target);

		const operation: OperationSpec = { kind: "query", sql, parameters };
		const id = deriveReferenceId(parent === undefined ? [] : [parent.node.id], operation);
		const existing = await this.lineage.get(id);
		if (existing) {
			return referenceFromNode(existing);
		}

		// Trust boundary (spec AD-9): caller SQL is executed with bound parameters;
		// schema/rowCount are probed without materializing full results.
		const schema = (await this.structured.describeQuery?.(sql, parameters)) ?? [];
		const countRows = await this.structured.execute(
			`SELECT COUNT(*)::BIGINT AS n FROM (${sql}) AS __di_count`,
			parameters,
		);
		const rowCount = Number(countRows[0]?.n ?? 0);

		const node: LineageNode = {
			id,
			operation,
			parents: parent === undefined ? [] : [parent.node.id],
			provenance: parent === undefined ? options?.tag : parent.node.provenance,
			session: options?.session,
			createdAt: new Date().toISOString(),
			schema,
			rowCount,
		};
		await this.lineage.record(node);
		return referenceFromNode(node);
	}

	/**
	 * Inventory of durable base references (schema, live row count, provenance).
	 * Derived nodes and explicitly ephemeral bases are excluded: only datasets an
	 * agent may cite survive here, without composing information-schema SQL.
	 */
	async catalog(): Promise<CatalogEntry[]> {
		await this.ensureInitialized();
		const nodes = await this.lineage.listAll();
		const entries: CatalogEntry[] = [];
		for (const node of nodes) {
			if (node.operation.kind !== "ingest" || node.operation.ephemeral) {
				continue;
			}
			const table = node.operation.table;
			entries.push({
				id: node.id,
				schema: await this.structured.getTableSchema(table),
				rowCount: await this.structured.getRowCount(table),
				provenance: node.provenance ?? null,
			});
		}
		return entries;
	}

	/**
	 * Read-only probe of arbitrary SELECT SQL with bound named parameters
	 * (`:name`). Returns the output schema, a COUNT-wrapped row count, and
	 * optional sample rows. Records nothing in lineage and creates no view, so a
	 * probe can never produce a reference the agent tooling would later cite.
	 */
	async probeQuery(
		sql: string,
		parameters: Record<string, unknown> = {},
		options: ProbeOptions = {},
	): Promise<ProbeResult> {
		await this.ensureInitialized();
		assertSelectStatement(sql);
		if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 0)) {
			throw new OperationError("Probe sample limit must be a non-negative integer");
		}
		const bound = bindNamedParameters(sql, parameters);

		const schema = (await this.structured.describeQuery?.(bound.sql, bound.parameters)) ?? [];
		const countRows = await this.structured.execute(
			`SELECT COUNT(*)::BIGINT AS n FROM (${bound.sql}) AS __di_probe_count`,
			bound.parameters,
		);
		const rowCount = Number(countRows[0]?.n ?? 0);

		if (options.limit === undefined) {
			return { schema, rowCount };
		}
		const sample = await this.structured.execute(
			`SELECT * FROM (${bound.sql}) AS __di_probe_sample LIMIT ?`,
			[...bound.parameters, options.limit],
		);
		return { schema, rowCount, sample };
	}

	async resolve(target: DataReference | string): Promise<DataReference> {
		await this.ensureInitialized();
		const id = typeof target === "string" ? target : target.id;
		const node = await this.lookupNode(id);
		await this.ensureMaterialized(node);
		return referenceFromNode(node);
	}

	async purge(criteria: PurgeCriteria): Promise<PurgeReport> {
		await this.ensureInitialized();
		const report: PurgeReport = { deleted: [], droppedBases: [], kept: [] };

		const hasCriteria =
			("session" in criteria && typeof criteria.session === "string") ||
			("olderThan" in criteria && typeof criteria.olderThan === "string") ||
			("all" in criteria && criteria.all === true);
		if (!hasCriteria) {
			throw new OperationError("Purge requires explicit criteria: { session }, { olderThan }, or { all: true }");
		}

		if ("session" in criteria) {
			const sessionNodes = await this.lineage.listBySession(criteria.session);
			const candidates = new Set(sessionNodes.map((node) => node.id));
			const toDelete: LineageNode[] = [];

			for (const node of sessionNodes) {
				const isBase = node.operation.kind === "ingest";
				const ephemeral = node.operation.kind === "ingest" && node.operation.ephemeral === true;
				if (isBase && !ephemeral) {
					report.kept.push({ id: node.id, reason: "durable base" });
					continue;
				}
				const externalDependents = (await this.lineage.dependents(node.id)).filter(
					(dependent) => !candidates.has(dependent.id) && dependent.session !== criteria.session,
				);
				if (externalDependents.length > 0) {
					report.kept.push({
						id: node.id,
						reason: `external dependents: ${externalDependents.map((dependent) => dependent.id).join(", ")}`,
					});
					continue;
				}
				toDelete.push(node);
			}

			for (const node of toDelete) {
				if (node.operation.kind === "ingest") {
					await this.structured.dropTable(node.operation.table);
					report.droppedBases.push(node.id);
				} else {
					await this.structured.dropView?.(derivedViewName(node.id));
				}
				await this.lineage.delete(node.id);
				report.deleted.push(node.id);
			}
			return report;
		}

		const nodes =
			"all" in criteria ? await this.lineage.listAll() : await this.lineage.listCreatedBefore(criteria.olderThan);
		for (const node of nodes) {
			if (node.operation.kind === "ingest") {
				await this.structured.dropTable(node.operation.table);
				report.droppedBases.push(node.id);
			} else {
				await this.structured.dropView?.(derivedViewName(node.id));
			}
			await this.lineage.delete(node.id);
			report.deleted.push(node.id);
		}
		return report;
	}

	async ingestDocuments(
		source: DocumentSource,
		options: IngestDocumentsOptions = {},
	): Promise<DocumentReference[]> {
		// Guard FIRST, before any store call: replace identity is source.path, so
		// an inline (pathless) source has nothing replaceable — the refusal must
		// not wait for engine initialization or collection creation.
		const replaceIdentity =
			options.replaceSource === true ? (source.path === undefined || source.path === "" ? null : source.path) : undefined;
		if (options.replaceSource === true && replaceIdentity === null) {
			throw new IngestionError(
				`replaceSource requires a "path" document source; a pathless ${source.type} source has no replaceable identity`,
			);
		}
		await this.ensureInitialized();
		const vector = await this.ensureVector();
		const collection = options.collection ?? "default";
		await vector.ensureCollection(collection);
		const processed = await processDocumentSource(source, options, collection, this.config.ingestion);
		if (processed.chunks.length === 0) {
			throw new IngestionError(`No content extracted from ${source.type} source`);
		}
		// Order is load-bearing: extract -> chunk -> empty-chunk guard -> delete ->
		// upsert. The delete runs only after a successful, non-empty extraction, so
		// a failed re-import never destroys the previous chunks. Delete-then-upsert
		// is one call: coordination stays in the facade, the "0 deleted is fine"
		// first-import case is the port's not-found mapping.
		if (replaceIdentity !== undefined && replaceIdentity !== null) {
			await vector.deleteDocuments(collection, { source: replaceIdentity });
		}
		return vector.addDocuments(
			collection,
			processed.chunks.map((chunk) => ({ id: chunk.id, content: chunk.content, metadata: chunk.metadata })),
		);
	}

	async search(
		collection: string,
		query: string,
		options: VectorSearchOptions = {},
	): Promise<VectorSearchResult> {
		await this.ensureInitialized();
		const vector = await this.ensureVector();
		return vector.search(collection, query, options);
	}

	async healthCheck(): Promise<EngineHealth> {
		const structured = await this.structured.status();
		const vector = this.vector ? await this.vector.status() : false;
		return { structured, vector, overall: structured && vector };
	}

	async close(): Promise<void> {
		await this.lineage.close();
		await this.structured.close();
		await this.vector?.close();
		this.initialized = false;
	}

	private async tryGetTableSchema(tableName: string): Promise<ColumnSchema[] | undefined> {
		try {
			return await this.structured.getTableSchema(tableName);
		} catch (error) {
			if (error instanceof InitializationError) {
				throw error;
			}
			return undefined;
		}
	}

	private async relationOf(target: DataReference | string): Promise<ResolvedRelation> {
		const id = typeof target === "string" ? target : target.id;
		const node = await this.lineage.get(id);
		if (!node) {
			throw new UnknownReferenceError(`Unknown reference "${id}"`);
		}
		if (node.operation.kind === "ingest") {
			return { node, relation: node.operation.table };
		}
		const view = await this.ensureMaterialized(node);
		return { node, relation: view };
	}

	private async lookupNode(id: string): Promise<LineageNode> {
		const node = await this.lineage.get(id);
		if (!node) {
			throw new UnknownReferenceError(`Unknown reference "${id}"`);
		}
		return node;
	}

	/**
	 * Resolution engine (spec FR-07/FR-08): ensures the node's relation is queryable,
	 * reconstructing derived views from lineage recursively (one deterministic
	 * statement per node). Already-materialized views are reused without SQL.
	 */
	private async ensureMaterialized(node: LineageNode): Promise<string> {
		if (node.operation.kind === "ingest") {
			const table = node.operation.table;
			const schema = await this.tryGetTableSchema(table);
			if (schema === undefined || schema.length === 0) {
				throw new MissingDependencyError(
					`Base data for reference "${node.id}" (table "${table}") is missing; it may have been purged`,
					node.id,
				);
			}
			return table;
		}

		const view = derivedViewName(node.id);
		if (await this.structured.viewExists(view)) {
			return view;
		}

		const parentNodes: LineageNode[] = [];
		for (const parentId of node.parents) {
			const parentNode = await this.lineage.get(parentId);
			if (!parentNode) {
				throw new MissingDependencyError(
					`Reference "${node.id}" depends on missing reference "${parentId}"`,
					parentId,
				);
			}
			parentNodes.push(parentNode);
		}
		const parentRelations: string[] = [];
		for (const parentNode of parentNodes) {
			parentRelations.push(await this.ensureMaterialized(parentNode));
		}

		await this.structured.createView(view, this.rebuildSqlFor(node, parentNodes, parentRelations));
		return view;
	}

	private rebuildSqlFor(node: LineageNode, parentNodes: LineageNode[], parentRelations: string[]): string {
		switch (node.operation.kind) {
			case "query":
				return inlineParameters(node.operation.sql, node.operation.parameters ?? []);
			case "filter": {
				const built = buildFilterSelect(parentRelations[0] ?? "", node.operation.conditions);
				return built.sql;
			}
			case "aggregate": {
				const built = buildAggregateSelect(
					parentRelations[0] ?? "",
					node.operation.groupBy,
					node.operation.aggregations,
					node.operation.orderBy,
					node.operation.limit,
				);
				return built.sql;
			}
			case "join": {
				const built = buildJoinSelect(
					{ relation: parentRelations[0] ?? "", schema: parentNodes[0]?.schema ?? [] },
					{ relation: parentRelations[1] ?? "", schema: parentNodes[1]?.schema ?? [] },
					node.operation.joinType,
					node.operation.on,
				);
				return built.sql;
			}
			case "sample": {
				const parent = parentNodes[0];
				let built = buildSampleSelect(
					parentRelations[0] ?? "",
					node.operation.size,
					node.operation.method,
					parent?.schema[0]?.name,
					node.operation.seed,
				);
				if (built.needsCount) {
					// Deterministic: the parent's recorded row count fixes the offset.
					const total = parent?.rowCount ?? 0;
					const offset = Math.max(0, total - node.operation.size);
					built = { ...built, sql: built.sql.replace("@offset@", String(offset)) };
				}
				return built.sql;
			}
			case "ingest": {
				throw new OperationError("Base references do not reconstruct views");
			}
		}
	}

	private async describeField(
		relation: string,
		field: string,
		schema: ColumnSchema[],
		valueSets?: ValueSetBounds,
	): Promise<FieldStatistics> {
		const column = quoteIdentifier(field);
		const columnType = schema.find((entry) => entry.name === field)?.type ?? "";
		const numeric = /^(BIGINT|INTEGER|SMALLINT|TINYINT|HUGEINT|DOUBLE|FLOAT|REAL|DECIMAL)/i.test(columnType);
		const numericStats = numeric
			? `, AVG(${column})::DOUBLE AS mean_v, MEDIAN(${column})::DOUBLE AS median_v, STDDEV(${column})::DOUBLE AS stddev_v`
			: "";
		// The value set folds into the aggregate the call already issues, so asking
		// for one costs no extra statement per column: the distinct count this gate
		// needs is already in the same SELECT. `BETWEEN 2 AND …` excludes
		// single-distinct columns on purpose — 17 of the 153 columns in the real ops
		// data are constant, and a constant carries nothing a prompt can use that
		// min/max do not already say. Both bounds are validated integers, so
		// interpolating them is not a parameterisation gap.
		//
		// The gate does not make the work conditional, though: the CASE is evaluated
		// after the aggregate, so `string_agg(DISTINCT …)` runs for every column
		// whether or not it qualifies. Measured over the 153 ops columns, value sets
		// take describe from 201 ms to 324 ms regardless of the limit.
		const valueSetStats =
			valueSets === undefined
				? ""
				: `, CASE WHEN COUNT(DISTINCT ${column}) BETWEEN 2 AND ${valueSets.valuesLimit}` +
						` THEN left(string_agg(DISTINCT ${column}, ','), ${valueSets.maxValueChars}) END AS values_csv`;
		const rows = await this.structured.execute(
			`SELECT COUNT(*)::BIGINT AS row_count, COUNT(${column})::BIGINT AS non_null, COUNT(DISTINCT ${column})::BIGINT AS unique_count, MIN(${column}) AS min_v, MAX(${column}) AS max_v${numericStats}${valueSetStats} FROM ${quoteIdentifier(relation)}`,
		);
		const row = rows[0] ?? {};
		const rowCount = Number(row.row_count ?? 0);
		const nonNull = Number(row.non_null ?? 0);
		const value = (key: string) => {
			const raw = row[key];
			return raw === null || raw === undefined ? undefined : raw;
		};
		const statistics: FieldStatistics = {
			count: rowCount,
			nullCount: rowCount - nonNull,
			uniqueCount: Number(row.unique_count ?? 0),
			min: value("min_v"),
			max: value("max_v"),
		};
		if (numeric) {
			const mean = row.mean_v;
			const median = row.median_v;
			const stddev = row.stddev_v;
			statistics.mean = mean === null || mean === undefined ? undefined : Number(mean);
			statistics.median = median === null || median === undefined ? undefined : Number(median);
			statistics.stddev = stddev === null || stddev === undefined ? undefined : Number(stddev);
		}
		// Absent means the column did not qualify (fewer than 2 distinct values,
		// or more than the cap), not an empty set — a column of NULLs yields NULL
		// here rather than an error, and that is the same absence.
		const valuesCsv = row.values_csv;
		if (typeof valuesCsv === "string" && valuesCsv.length > 0) {
			// Already truncated in SQL, so the split cannot exceed the cap: the byte
			// bound applies transitively to the array length. A value containing a
			// comma splits into two entries, which is accepted rather than filtered:
			// a filter would silently drop legitimate values, and the alternative —
			// refusing to describe the column — costs more than a lossy entry. Measured
			// on the real ops data: 0 of the 37 low-cardinality catalogued columns are
			// affected; the known counter-examples live in DuckDB's internal
			// `_di_lineage` tables, which `catalog` does not expose.
			statistics.values = valuesCsv.split(",");
		}
		return statistics;
	}

	private async relationRowCount(relation: string): Promise<number> {
		const rows = await this.structured.execute(`SELECT COUNT(*)::BIGINT AS n FROM ${quoteIdentifier(relation)}`);
		return Number(rows[0]?.n ?? 0);
	}

	private async derive(
		parent: ResolvedRelation,
		operation: OperationSpec,
		built: { sql: string },
		options?: { session?: SessionKey; right?: ResolvedRelation },
	): Promise<DataReference> {
		const parentNodes = options?.right === undefined ? [parent.node] : [parent.node, options.right.node];
		const parentIdOrder = parentNodes.map((node) => node.id);
		const id = deriveReferenceId(parentIdOrder, operation);

		const existing = await this.lineage.get(id);
		if (existing) {
			// Deterministic ids collapse identical derivations onto the existing reference.
			return referenceFromNode(existing);
		}

		const view = derivedViewName(id);
		await this.structured.createView(view, built.sql);
		const introspected = await this.tryGetTableSchema(view);
		const schema =
			introspected !== undefined && introspected.length > 0
				? introspected
				: staticSchemaForOperation(operation, parentNodes);
		const rowCount = await this.relationRowCount(view);

		const node: LineageNode = {
			id,
			operation,
			parents: parentIdOrder,
			// Multi-parent provenance: the first parent carrying an origin tag wins
			// (deterministic; untagged plain bases do not erase the other side's tag).
			provenance: parentNodes.map((parentNode) => parentNode.provenance).find((tag) => tag !== undefined),
			session: options?.session,
			createdAt: new Date().toISOString(),
			schema,
			rowCount,
		};
		await this.lineage.record(node);
		return referenceFromNode(node);
	}
}
