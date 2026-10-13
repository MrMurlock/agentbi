/**
 * The model-visible input schemas for the KPI tool surface.
 *
 * **Kernel types mirrored verbatim, small subset.** Every schema below is the
 * zod image of `packages/data-integration`'s own operation input — the field
 * names, the operator vocabularies and the value shapes are copied, never
 * invented — and the copy is genuinely small: the model-visible budget is the
 * ~40 lines these schemas occupy. What is excluded is excluded ON PURPOSE and
 * re-derivable from the kernel types: per-condition `or` groups, limits above
 * 1000, sample sizes above 10 000, any SQL-shaped input (that is the
 * `allowNativeSql` seam), `where`/`sort` on `read_reference` (the aggregation
 * vocabulary lives in `operate_reference`), and the facade's input plumbing
 * (`alias` inside an aggregation stays caller-owned — the tool aliases by the
 * record key).
 *
 * The mirror's one deliberate ADDITION: `read_reference.offset` (kernel
 * `ReadOptions.offset`) is now exposed, so the model can page to later rows
 * instead of seeing only the first N — kernel paging plus `operate_reference`'s
 * `sample method:"last"` close the reach-the-tail hole together.
 *
 * `strict()` everywhere: an operation the kernel could not express must not
 * reach the tool as a silently-dropped extra field.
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

export const FilterConditionSchema: z.ZodType<FilterConditionInput> = z
	.object({
		field: z.string().min(1),
		operator: z.enum(FILTER_OPERATORS),
		value: z.union([scalarSchema, z.array(scalarSchema)]),
	})
	.strict();

/** Per-agent caveat: `"*"` is accepted by the kernel only under `count`. */
const aggregationSpec = z
	.object({
		fn: z.enum(AGGREGATION_FUNCTIONS),
		field: z.string().min(1),
	})
	.strict();

export const OperateInputSchema = z.discriminatedUnion("operation", [
	z
		.object({
			operation: z.literal("filter"),
			referenceId: z.string().min(1),
			conditions: z.array(FilterConditionSchema).min(1),
		})
		.strict(),
	z
		.object({
			operation: z.literal("aggregate"),
			referenceId: z.string().min(1),
			groupBy: z.array(z.string().min(1)).optional(),
			aggregations: z.record(z.string(), aggregationSpec),
			orderBy: z.array(z.object({ field: z.string().min(1), direction: z.enum(["asc", "desc"]) })).optional(),
			limit: z.number().int().min(1).max(1000).optional(),
		})
		.strict(),
	z
		.object({
			operation: z.literal("join"),
			referenceId: z.string().min(1),
			rightReferenceId: z.string().min(1),
			joinType: z.enum(["inner", "left", "right", "full"]),
			on: z.array(z.object({ leftField: z.string().min(1), rightField: z.string().min(1) })).min(1),
		})
		.strict(),
	z
		.object({
			operation: z.literal("sample"),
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
		.strict(),
]);
export type OperateInput = z.infer<typeof OperateInputSchema>;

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
