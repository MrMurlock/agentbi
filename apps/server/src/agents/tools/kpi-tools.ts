/**
 * The reference-native KPI tool surface: read-only, catalog-native tools the
 * agent runtime will carry (S3), typed as local records this file owns. The
 * four derivation tools (`filter_reference`, `aggregate_reference`,
 * `join_reference`, `sample_reference`) replaced the former merged
 * `operate_reference` union; they dispatch verbatim to `dataLayer.filter`,
 * `aggregate`, `join` and `sample`.
 *
 * **Read-only is structural, not a promise**: the only `dataLayer` calls made
 * here are `query`, `filter`, `aggregate`, `join`, `sample`, `read`, `describe`
 * and `catalog` — never `ingest*`, `executeScript`, `purge`. `purge` and
 * `executeScript` are never exposed, and get_kpi's `query` records a citable
 * derived reference while the native-SQL seam's probe path records nothing.
 *
 * **One `ConfigLoader`, always the live memo.** `config()` re-reads
 * `configLoader.get()` on every call, so a layer the writer refreshed is served
 * by the next tool call — no snapshot is ever taken, mirroring the boot serve.
 *
 * **Sessions and provenance.** Every tool's `invoke` takes an OPTIONAL
 * `{ sessionId }` context: the adapter forwards the graph's thread id per
 * invocation (ADR-0003's closed session channel), and every agent-created
 * operation books it through the facade's `{ session }` — get_kpi's tag stays
 * `kpi:<id>`, and derived operations inherit their parent's provenance from the
 * facade. No context means unbooked: the session is per-call data, never
 * construction state.
 *
 * **Injection prevention is bind-only.** KPI parameter values never meet SQL
 * text: they reach `bindNamedParameters` (the package's one binder) and the
 * engine as positional parameters. The derived-reference id is the kernel's own
 * sha256 over parents+operation, so identical re-invocations collapse onto the
 * same reference at zero cost.
 *
 * `chat-model.ts` and any agent runtime are out of scope here: tests invoke
 * these records directly, with no LLM and no keys.
 */

import { z } from "zod";
import {
	assertSelectStatement,
	bindNamedParameters,
	type DataReference,
	type DataIntegration,
	UnknownReferenceError,
} from "data-integration";
import type { ConfigLoader, KPIDefinition } from "config";
import { coerceParameters, declaredParameters } from "./kpi-parameters";
import {
	type DescribeDatabaseInput,
	DescribeDatabaseInputSchema,
	type DescribeReferenceInput,
	DescribeReferenceInputSchema,
	type GetKpiInput,
	GetKpiInputSchema,
	ListKpisInputSchema,
	type NativeSqlInput,
	NativeSqlInputSchema,
	type FilterToolInput,
	FilterToolInputSchema,
	type AggregateToolInput,
	AggregateToolInputSchema,
	type JoinToolInput,
	JoinToolInputSchema,
	type SampleToolInput,
	SampleToolInputSchema,
	type OperationName,
	type ReadReferenceInput,
	ReadReferenceInputSchema,
} from "./op-schemas";
import {
	ToolInputParsingError,
	mapToolError,
	starAggregationError,
	unknownKpiError,
	unknownTablesError,
	withToolError,
} from "./errors";
import { logToolFailure } from "./failure-log";

/** The payload sample's hard cap: "≤ 10-row sample" is the card's budget, per the docstring. */
const SAMPLE_CAP = 10;

export interface MakeKpiToolsOptions {
	/**
	 * The native-SQL seam, off by default — and off means **absence, not
	 * refusal**: with `false` (or unset) the free-SQL tool is not constructed at
	 * all. `true` registers it, guarded: `assertSelectStatement` rejects
	 * non-SELECT input before the engine ever parses it, and the binder — the
	 * package's one binder — sends values as engine parameters.
	 */
	allowNativeSql?: boolean;
	/**
	 * Row cap of every payload's sample and `read_reference`'s default, bounded
	 * by `SAMPLE_CAP`; `read_reference`'s explicit limit reaches 100.
	 */
	sampleLimit?: number;
}

/**
 * One tool record: name, description, input schema, and the direct invocation
 * the surface offers. Shape is deliberately local — the adapter that binds these
 * into an agent runtime (S3) receives this without the module importing it;
 * input validation is the tool's own parse, so a raw payload cannot bypass the
 * schemas it declares.
 *
 * The optional second argument of `invoke` is the per-invoke session channel:
 * the adapter translates the graph's thread id into `{ sessionId }`, and this
 * layer never names the graph config shape. Direct callers (tests, REPL-level
 * probes) omit it and the operation stays unbooked.
 */
export interface KpiTool<O = unknown> {
	name: string;
	description: string;
	schema: z.ZodTypeAny;
	invoke: (input: unknown, context?: { sessionId?: string }) => Promise<O>;
}

/** `list_kpis`' payload: the declared facts of every KPI in one domain. */
export interface KpiSummary {
	id: string;
	name: string;
	description: string;
	outputFormat: string;
	visualizationType: string;
	unit?: string;
	parameters: { name: string; type: string; required: boolean }[];
}

/** `get_kpi`'s payload: the derived reference, its sample, the bound statement and its parameters. */
export interface KpiQueryResult {
	reference: DataReference;
	sample: Record<string, unknown>[];
	statement: string;
	parameters: unknown[];
	kpiId: string;
}

/** A derivation tool's payload: which operation ran, its derived reference, its sample. */
export interface OperationToolResult {
	operation: OperationName;
	reference: DataReference;
	sample: Record<string, unknown>[];
}

export interface KpiTools {
	/** `list_kpis` factory — bind a domain per subagent; the subagent holds the bound tool, never this factory. */
	makeListKpis: (domainId: string) => KpiTool<KpiSummary[]>;
	getKpi: KpiTool<KpiQueryResult>;
	describeReference: KpiTool<unknown>;
	readReference: KpiTool<unknown>;
	filterReference: KpiTool<OperationToolResult>;
	aggregateReference: KpiTool<OperationToolResult>;
	joinReference: KpiTool<OperationToolResult>;
	sampleReference: KpiTool<OperationToolResult>;
	describeDatabase: KpiTool<unknown>;
	/** Present only under `allowNativeSql: true` — the guarded native-SQL seam. */
	nativeSql?: KpiTool<unknown>;
}

/** The names of the nine always-present tools, in registration order. */
export const KPI_TOOL_NAMES = [
	"list_kpis",
	"get_kpi",
	"describe_reference",
	"read_reference",
	"filter_reference",
	"aggregate_reference",
	"join_reference",
	"sample_reference",
	"describe_database",
] as const;

/**
 * Parse a raw tool payload against its schema, translating zod's report into the
 * `ToolInputParsingError` the table promises: the failing fields and their paths
 * are in the message, and the rest of a multi-issue payload never hides.
 *
 * Shared, not copied: the context-tools factory validates through the same
 * canonical parse — a local fork would drift the first time either side changes
 * (machinery, not a tool name; the name-registry pins pin names, not helpers).
 */
export function parseToolInput<I>(schema: z.ZodType<I>, input: unknown, tool?: string): I {
	const parsed = schema.safeParse(input);
	if (!parsed.success) {
		const issues = parsed.error.issues
			.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
			.join("; ");
		// The validation seam's operator line: the model still gets the row below
		// (it rides the error ToolMessage), and this makes the rejection visible
		// to a live run at the moment it happens.
		logToolFailure({ kind: "validation", tool, detail: issues });
		throw new ToolInputParsingError(issues, { cause: parsed.error });
	}
	return parsed.data;
}

/**
 * Build the whole surface. Every tool closes over the same loader and facade —
 * one `ConfigLoader` per process is the app's invariant, and the tool set
 * constructs nothing: it adapts the instances boot already published.
 */
export function makeKpiTools(
	configLoader: ConfigLoader,
	dataLayer: DataIntegration,
	options: MakeKpiToolsOptions = {},
): KpiTools {
	const sampleLimit = Math.min(options.sampleLimit ?? SAMPLE_CAP, SAMPLE_CAP);

	/** Always the live memo — the serve-side contract, never a snapshot. */
	const config = async () => configLoader.get();

	const kpiById = async (kpiId: string): Promise<KPIDefinition> => {
		const { kpis } = await config();
		const kpi = kpis.find((entry) => entry.id === kpiId);
		if (kpi === undefined) {
			throw unknownKpiError(kpiId);
		}
		return kpi;
	};

	/** Read up to the payload cap of a reference's rows, as the sample. */
	const readSample = async (referenceId: string): Promise<Record<string, unknown>[]> => {
		const read = await dataLayer.read(referenceId, { limit: sampleLimit });
		return read.rows;
	};

	const makeListKpis = (domainId: string): KpiTool<KpiSummary[]> => ({
		name: "list_kpis",
		description: `List this domain's KPIs (domain: ${domainId}) with their declared parameters.`,
		schema: ListKpisInputSchema,
		invoke: async (raw) => {
			// The contract is the module's: every tool validates its raw payload,
			// even a zero-input one — a concrete key is a payload typed at the wrong tool.
			parseToolInput(ListKpisInputSchema, raw, "list_kpis");
			const { kpis } = await config();
			return kpis
				.filter((kpi) => kpi.domain === domainId)
				.map((kpi) => ({
					id: kpi.id,
					name: kpi.name,
					description: kpi.description,
					outputFormat: kpi.outputFormat,
					visualizationType: kpi.visualizationType,
					unit: kpi.unit,
					parameters: declaredParameters(kpi).map((parameter) => ({
						name: parameter.name,
						type: parameter.type,
						required: parameter.required,
					})),
				}));
		},
	});

	const getKpi: KpiTool<KpiQueryResult> = {
		name: "get_kpi",
		description:
			"Execute a KPI's certified SQL with its declared parameters; returns a derived reference, a " +
			"sample, and the bound statement. Not domain-locked: any KPI id in the layer.",
		schema: GetKpiInputSchema,
		invoke: async (raw, context) => {
			const input: GetKpiInput = parseToolInput(GetKpiInputSchema, raw, "get_kpi");
			const kpi = await kpiById(input.kpiId);
			const values = coerceParameters(kpi, input.parameters ?? {});
			// The binder runs before any statement exists, so its own missing-value
			// row (a placeholder the KPI never declared) is a tool error too.
			let bound: { sql: string; parameters: unknown[] };
			try {
				bound = bindNamedParameters(kpi.sqlQuery, values);
			} catch (error) {
				throw mapToolError(error);
			}
			const reference = await withToolError(() =>
				dataLayer.query(undefined, bound.sql, bound.parameters, {
					tag: `kpi:${kpi.id}`,
					session: context?.sessionId,
				}),
			);
			// A read failure is an engine failure, not a silent empty sample: the
			// reference exists, and the mapper relays what the store said.
			const sample = await withToolError(() => readSample(reference.id));
			return {
				reference,
				sample,
				statement: bound.sql,
				parameters: bound.parameters,
				kpiId: kpi.id,
			};
		},
	};

	const describeReference: KpiTool<unknown> = {
		name: "describe_reference",
		description: "Column statistics of a base or derived reference (numeric moments only for numeric columns).",
		schema: DescribeReferenceInputSchema,
		invoke: async (raw) => {
			const input: DescribeReferenceInput = parseToolInput(DescribeReferenceInputSchema, raw, "describe_reference");
			return withToolError(() =>
				dataLayer.describe(
					input.referenceId,
					input.fields === undefined ? undefined : { fields: input.fields },
				),
			);
		},
	};

	const readReference: KpiTool<unknown> = {
		name: "read_reference",
		description:
			"Read rows of a reference in row order (up to 10 by default, max 100); " +
			"pass offset to page past the first rows without re-deriving anything.",
		schema: ReadReferenceInputSchema,
		invoke: async (raw) => {
			const input: ReadReferenceInput = parseToolInput(ReadReferenceInputSchema, raw, "read_reference");
			const options: { limit: number; offset?: number } = { limit: Math.min(input.limit ?? sampleLimit, 100) };
			if (input.offset !== undefined) {
				options.offset = input.offset;
			}
			// No offset → byte-identical to the pre-paging contract: the first rows.
			return withToolError(() => dataLayer.read(input.referenceId, options));
		},
	};

	/**
	 * The shared routing of the four derivation tools' failures: the relation
	 * first — an unknown reference is the gone-reference row regardless of the
	 * operation that tripped on it, so a double fault (sum('*') over a gone
	 * reference) never emits the wrong row — then the aggregate-only star
	 * pre-hint, then the verbatim relay. The star detector is the aggregate
	 * tool's argument: the hint moves with `aggregate_reference` (the union
	 * tool's single description is redistributed).
	 */
	function routeDerivationError(error: unknown, starNonCount = false): never {
		if (error instanceof UnknownReferenceError) {
			throw mapToolError(error);
		}
		if (starNonCount) {
			throw starAggregationError(error);
		}
		throw mapToolError(error);
	}

	/**
	 * The one tool-authored pre-hint, aggregate-only: a star under a non-count
	 * aggregate is not defined, and the tool saw the input, so it may say so —
	 * without ever claiming a column type, which the kernel never computed.
	 */
	const starNonCountAggregate = (aggregations: Record<string, { fn: string; field: string }>): boolean =>
		Object.values(aggregations).some((spec) => spec.field === "*" && spec.fn !== "count");

	/**
	 * The derivation + sample read of one operation tool: result shape
	 * `{ operation, reference, sample }` — the skills doc's teaching verbatim.
	 */
	async function deriveAndSample(
		operation: OperationName,
		derive: () => Promise<DataReference>,
	): Promise<OperationToolResult> {
		let reference: DataReference;
		try {
			reference = await derive();
		} catch (error) {
			routeDerivationError(error);
		}
		const sample = await withToolError(() => readSample(reference.id));
		return { operation, reference, sample };
	}

	const filterReference: KpiTool<OperationToolResult> = {
		name: "filter_reference",
		description:
			"Deriva una referencia filtrada de otra (sin tope de filas; la derivada viaja en `reference` con una vista previa). " +
			'Ejemplo: filter_reference({ referenceId: "orders", conditions: [{ field: "region", operator: "eq", value: "south" }] }).',
		schema: FilterToolInputSchema,
		invoke: async (raw, context) => {
			const input: FilterToolInput = parseToolInput(FilterToolInputSchema, raw, "filter_reference");
			return deriveAndSample(
				"filter",
				() => dataLayer.filter(input.referenceId, input.conditions, { session: context?.sessionId }),
			);
		},
	};

	const aggregateReference: KpiTool<OperationToolResult> = {
		name: "aggregate_reference",
		description:
			"Agrega una referencia en UNA fila por grupo (un agregado, no datos crudos). `field: \"*\"` solo bajo `count`. " +
			'Ejemplo: aggregate_reference({ referenceId: "orders", groupBy: ["region"], aggregations: { revenue: { fn: "sum", field: "amount" } } }).',
		schema: AggregateToolInputSchema,
		invoke: async (raw, context) => {
			const input: AggregateToolInput = parseToolInput(AggregateToolInputSchema, raw, "aggregate_reference");
			let reference: DataReference;
			try {
				reference = await dataLayer.aggregate(
					input.referenceId,
					{
						groupBy: input.groupBy,
						aggregations: input.aggregations,
						orderBy: input.orderBy,
						limit: input.limit,
					},
					{ session: context?.sessionId },
				);
			} catch (error) {
				routeDerivationError(error, starNonCountAggregate(input.aggregations));
			}
			const sample = await withToolError(() => readSample(reference.id));
			return { operation: "aggregate", reference, sample };
		},
	};

	const joinReference: KpiTool<OperationToolResult> = {
		name: "join_reference",
		description:
			"Cruza dos referencias (`rightReferenceId`, `joinType`, pares `on`). " +
			'Ejemplo: join_reference({ referenceId: "orders", rightReferenceId: "customers", joinType: "inner", on: [{ leftField: "order_id", rightField: "order_id" }] }).',
		schema: JoinToolInputSchema,
		invoke: async (raw, context) => {
			const input: JoinToolInput = parseToolInput(JoinToolInputSchema, raw, "join_reference");
			return deriveAndSample(
				"join",
				() =>
					dataLayer.join(
						input.referenceId,
						input.rightReferenceId,
						{ joinType: input.joinType, on: input.on },
						{ session: context?.sessionId },
					),
			);
		},
	};

	const sampleReference: KpiTool<OperationToolResult> = {
		name: "sample_reference",
		description:
			"Selección de ≤ 10000 filas de una referencia (define CUÁNTAS filas se eligen, no cuántas entrega la herramienta; " +
			"la derivada viaja en `reference` con una vista previa). " +
			"Ejemplo: sample_reference({ referenceId: \"orders\", size: 5, method: \"random\", seed: 7 }).",
		schema: SampleToolInputSchema,
		invoke: async (raw, context) => {
			const input: SampleToolInput = parseToolInput(SampleToolInputSchema, raw, "sample_reference");
			return deriveAndSample(
				"sample",
				() => dataLayer.sample(input.referenceId, { size: input.size, method: input.method, seed: input.seed }, { session: context?.sessionId }),
			);
		},
	};

	const describeDatabase: KpiTool<unknown> = {
		name: "describe_database",
		description: "Every durable base reference: id, row count, provenance, and all columns with types.",
		schema: DescribeDatabaseInputSchema,
		invoke: async (raw) => {
			const input: DescribeDatabaseInput = parseToolInput(DescribeDatabaseInputSchema, raw, "describe_database");
			const entries = await withToolError(() => dataLayer.catalog());
			if (input.tables === undefined) {
				return entries;
			}
			const byId = new Map(entries.map((entry) => [entry.id, entry]));
			const missing = input.tables.filter((tableId) => !byId.has(tableId));
			if (missing.length > 0) {
				throw unknownTablesError(missing, entries.map((entry) => entry.id));
			}
			return input.tables.map((tableId) => byId.get(tableId)).filter((entry) => entry !== undefined);
		},
	};

	const surface: KpiTools = {
		makeListKpis,
		getKpi,
		describeReference,
		readReference,
		filterReference,
		aggregateReference,
		joinReference,
		sampleReference,
		describeDatabase,
	};

	if (options.allowNativeSql === true) {
		surface.nativeSql = {
			name: "sql_query",
			description: "Run a read-only SELECT as a non-recording probe. Guarded and bound before the engine parses.",
			schema: NativeSqlInputSchema,
			invoke: async (raw) => {
				const input: NativeSqlInput = parseToolInput(NativeSqlInputSchema, raw, "sql_query");
				// The seam's guard runs BEFORE any statement reaches the engine, and
				// its refusal is a mapped tool row. The binding itself is the package's
				// one binder on this path: the facade's probe re-runs both functions
				// behind this call, and pre-binding the SQL to "?" here would bind
				// twice and strip the values — so the named form passes through, and
				// the guard is the one thing called twice.
				try {
					assertSelectStatement(input.sql);
				} catch (error) {
					throw mapToolError(error);
				}
				return withToolError(() => dataLayer.probeQuery(input.sql, input.parameters ?? {}, { limit: sampleLimit }));
			},
		};
	}

	return surface;
}
