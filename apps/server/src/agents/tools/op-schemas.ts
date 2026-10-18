/**
 * The model-visible input schemas for the KPI tool surface.
 *
 * **Four flat operation schemas, no top-level union.** The former
 * `operate_reference` discriminated union is replaced by
 * `filter_reference` / `aggregate_reference` / `join_reference` / `sample_reference`:
 * plain object schemas — no top-level `oneOf` anywhere — so a model cannot
 * invent wrapper keys for one merged bag.
 *
 * **Kernel types mirrored verbatim, small subset.** Every schema below is the
 * zod image of `packages/data-integration`'s own operation input — the field
 * names, the operator vocabularies and the value shapes are copied, never
 * invented — and the copy is genuinely small: the model-visible budget is the
 * ~40 lines these schemas occupy. What is excluded is excluded ON PURPOSE and
 * re-derivable from the kernel types: per-condition `or` groups, limits above
 * 1000, sample sizes above 10 000, any SQL-shaped input (that is the
 * `allowNativeSql` seam), `where`/`sort` on `read_reference` (the aggregation
 * vocabulary lives in the four operation tools), and the facade's input plumbing
 * (`alias` inside an aggregation stays caller-owned — the tool aliases by the
 * record key).
 *
 * The mirror's one deliberate ADDITION: `read_reference.offset` (kernel
 * `ReadOptions.offset`) is now exposed, so the model can page to later rows
 * instead of seeing only the first N — kernel paging plus `sample_reference`'s
 * `method:"last"` close the reach-the-tail hole together.
 *
 * `strict()` everywhere: an operation the kernel could not express must not
 * reach the tool as a silently-dropped extra field.
 *
 * **JSON-string tolerance on the shaped arguments — JSON-schema-VISIBLE only.** Production failure, verbatim:
 * the model invoked the join tool with `on: "[{\"leftField\": …, \"rightField\": …}]"`
 * — the ARRAY as one JSON STRING. Models routinely stringify nested arguments,
 * so the array/object-shaped fields below unwrap a string that parses to a
 * shaped value. WRAPPING MUST STAY JSON-SCHEMA-VISIBLE — `z.preprocess` is NOT
 * allowed here: production hands langchain a STATIC JSON schema built by
 * `z.toJSONSchema` (`asLangChainTool` in `../domain-subagents.ts`), and langchain
 * validates model tool_call args against that schema BEFORE the record's
 * `invoke` — while `z.toJSONSchema` silently DROPS preprocess, so any
 * preprocess-based tolerance never executes in production. The visible shape is
 * `z.union([<original shape>, z.string().transform(unwrap).pipe(<original shape>)])`
 * → `anyOf: [<shape>, {"type":"string"}]`: the union's string branch accepts raw
 * strings, the transform JSON.parses them — on parse failure the ORIGINAL string
 * comes back, so the pipe's shape validation fires with its normal detailed
 * message (nothing is thrown inside the transform) — and a parsed value is
 * validated exactly as before. The tolerance is NOT looser
 * validation: a string that is not JSON (or parses to an unshaped scalar) is
 * passed through UNCHANGED, so the schema's own — detailed — error fires as it
 * always did. Deliberately NOT unwrapped: scalar fields (`join`'s per-entry
 * `leftField`/`rightField`, a condition's scalar `value` on its own) — a name like
 * `purchase_order_id` is not valid JSON, so there is nothing unwritable-more;
 * unwrapping scalar strings would corrupt a legitimately-quoted value for a
 * doubly-encoded specimen this surface has never observed. (A condition's scalar
 * `value` carries the union too so its LIST form — the same nested-arg encoding
 * as the containers — survives the static gate; a scalar string validates
 * unchanged against the union's string branch.)
 */

import { z } from "zod";

/** The kernel's own 11 filter operators (kernel `FilterOperator`), in its order. */
export const FILTER_OPERATORS = [
	"eq",
	"ne",
	"gt",
	"gte",
	"lt",
	"lte",
	"in",
	"notIn",
	"contains",
	"startsWith",
	"endsWith",
] as const;

/** The kernel's six aggregation functions (kernel `AggregationFunction`). */
export const AGGREGATION_FUNCTIONS = ["sum", "avg", "count", "min", "max", "stddev"] as const;

/** One condition's value shape, as the kernel's `FilterCondition.value` accepts it: scalar or scalar list. */
type ScalarOrList = string | number | boolean | null | (string | number | boolean | null)[];

/**
 * One filter condition, kernel shape minus `logicalOperator`: the tool's filter
 * is conjunction-only, and an `or` group returns as a union member when a caller
 * earns it.
 *
 * Annotated against the kernel's own `FilterCondition` — not to zod's inference
 * of the union — so the facade call is argued by judgment and this file is the
 * one place the mirror is stated; the parse result is then a kernel
 * `FilterCondition` verbatim at the type level.
 */
export interface FilterConditionInput {
	field: string;
	operator: (typeof FILTER_OPERATORS)[number];
	value: ScalarOrList;
}

const scalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

/**
 * The one shape-aware unwrap: a STRING whose `JSON.parse` yields an array or a
 * plain object becomes that value; anything else — non-strings, non-JSON
 * strings, JSON scalars — passes through UNCHANGED, so zod's own detailed
 * rejection (path included) is unchanged for genuine errors.
 */
function unwrapEncodedShape(value: unknown): unknown {
	if (typeof value !== "string") {
		return value;
	}
	try {
		const parsed: unknown = JSON.parse(value);
		if (Array.isArray(parsed) || (parsed !== null && typeof parsed === "object")) {
			return parsed;
		}
	} catch {
		// Not JSON — the string belongs to the field itself; the schema will speak.
	}
	return value;
}

/**
 * The JSON-schema-VISIBLE encoded-shape tolerance. Wrap a shaped field's schema
 * as `z.union([<shape>, z.string().transform(unwrap).pipe(<shape>)])`:
 * `z.toJSONSchema` emits `anyOf: [<shape>, {"type":"string"}]` for it, so the
 * static gate langchain validates against (see the header) lets strings in,
 * while the record's `invoke` receives the parsed-and-validated value. A string
 * that is not JSON (or parses to an unshaped scalar) passes through UNCHANGED,
 * so the shape's own — detailed — error fires; nothing is thrown inside the
 * transform.
 */
function shaped<S extends z.ZodType>(schema: S) {
	return z.union([schema, z.string().transform(unwrapEncodedShape).pipe(schema)], {
		// The union's own wrapper flattens to a bare "Invalid input"; the LAST
		// branch's nested issues — the pipe's shape validation over the parsed
		// value — ARE the detailed array-branch errors, so they surface verbatim.
		error: (issue) => {
			const { errors } = issue as unknown as { errors?: { path: (string | number)[]; message: string }[][] };
			const nested = (errors ?? []).at(-1) ?? [];
			const detail = nested.map((nestedIssue) =>
				nestedIssue.path.length > 0 ? `${nestedIssue.path.join(".")}: ${nestedIssue.message}` : nestedIssue.message,
			).join(" / ");
			return detail.length > 0 ? detail : issue.message;
		},
	});
}

export const FilterConditionSchema: z.ZodType<FilterConditionInput> = z
	.object({
		field: z.string().min(1),
		operator: z.enum(FILTER_OPERATORS),
		// A stringified list (`"value": "[\"a\", \"b\"]"`) is the same nested-arg
		// encoding as the containers — unwrapped shaped; a scalar string stays.
		value: shaped(z.union([scalarSchema, z.array(scalarSchema)])),
	})
	.strict();

/** Per-agent caveat: `"*"` is accepted by the kernel only under `count`. */
const aggregationSpec = z
	.object({
		fn: z.enum(AGGREGATION_FUNCTIONS),
		field: z.string().min(1),
	})
	.strict();

/** The literal the result carries back beside `{ reference, sample }` — the skills doc's teaching stays verbatim. */
export type OperationName = "filter" | "aggregate" | "join" | "sample";

export const FilterToolInputSchema = z
	.object({
		referenceId: z.string().min(1),
		conditions: shaped(z.array(FilterConditionSchema).min(1)),
	})
	.strict();
export type FilterToolInput = z.infer<typeof FilterToolInputSchema>;

export const AggregateToolInputSchema = z
	.object({
		referenceId: z.string().min(1),
		groupBy: shaped(z.array(z.string().min(1))).optional(),
		aggregations: shaped(z.record(z.string(), aggregationSpec)),
		orderBy: shaped(z.array(z.object({ field: z.string().min(1), direction: z.enum(["asc", "desc"]) }))).optional(),
		limit: z.number().int().min(1).max(1000).optional(),
	})
	.strict();
export type AggregateToolInput = z.infer<typeof AggregateToolInputSchema>;

export const JoinToolInputSchema = z
	.object({
		referenceId: z.string().min(1),
		rightReferenceId: z.string().min(1),
		joinType: z.enum(["inner", "left", "right", "full"]),
		on: shaped(z.array(z.object({ leftField: z.string().min(1), rightField: z.string().min(1) })).min(1)),
	})
	.strict();
export type JoinToolInput = z.infer<typeof JoinToolInputSchema>;

export const SampleToolInputSchema = z
	.object({
		referenceId: z.string().min(1),
		size: z.number().int().min(1).max(10_000),
		method: z.enum(["random", "first", "last"]).optional(),
		seed: z
			.number()
			.int()
			.optional()
			.describe(
				"omitting it collapses unseeded calls onto one reference by the deterministic-id contract (spec AD-5); " +
					"provided → a different id per seed",
			),
	})
	.strict();
export type SampleToolInput = z.infer<typeof SampleToolInputSchema>;


export const GetKpiInputSchema = z
	.object({
		kpiId: z.string().min(1),
		/** Values for the KPI's declared parameters, matched by name. */
		parameters: z.record(z.string(), z.unknown()).optional(),
	})
	.strict();
export type GetKpiInput = z.infer<typeof GetKpiInputSchema>;

export const DescribeReferenceInputSchema = z
	.object({
		referenceId: z.string().min(1),
		/** Columns to describe; omitted means every column of the reference. */
		fields: z.array(z.string().min(1)).optional(),
	})
	.strict();
export type DescribeReferenceInput = z.infer<typeof DescribeReferenceInputSchema>;

export const ReadReferenceInputSchema = z
	.object({
		referenceId: z.string().min(1),
		limit: z.number().int().min(1).max(100).optional(),
		/** Rows to skip before reading; omitted means the first rows (row order unchanged). */
		offset: z.number().int().min(0).optional(),
	})
	.strict();
export type ReadReferenceInput = z.infer<typeof ReadReferenceInputSchema>;

export const DescribeDatabaseInputSchema = z
	.object({
		/** Restrict the catalog to these base-reference ids; omitted means every one. */
		tables: z.array(z.string().min(1)).optional(),
	})
	.strict();
export type DescribeDatabaseInput = z.infer<typeof DescribeDatabaseInputSchema>;

/** list_kpis is a zero-input tool: its domain is bound by the factory. */
export const ListKpisInputSchema = z.object({}).strict();

/** The reserved native-SQL seam: registered only under `allowNativeSql: true`. */
export const NativeSqlInputSchema = z.object({
	sql: z.string().min(1),
	parameters: z.record(z.string(), scalarSchema.or(z.array(scalarSchema))).optional(),
});
export type NativeSqlInput = z.infer<typeof NativeSqlInputSchema>;
