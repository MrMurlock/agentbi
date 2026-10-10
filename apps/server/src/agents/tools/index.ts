/**
 * The S2 tool surface's barrel — the four modules an agent runtime (S3+)
 * composes from. The tools' machinery stays inside; this is the import point,
 * not a re-shuffle.
 */

export {
	type KpiQueryResult,
	type KpiSummary,
	KPI_TOOL_NAMES,
	type KpiTool,
	type KpiTools,
	type MakeKpiToolsOptions,
	makeKpiTools,
	type OperationToolResult,
} from "./kpi-tools";
export { ToolInputParsingError, ToolSurfaceError, mapToolError, withToolError } from "./errors";
export {
	type DescribeDatabaseInput,
	DescribeDatabaseInputSchema,
	type DescribeReferenceInput,
	DescribeReferenceInputSchema,
	type GetKpiInput,
	GetKpiInputSchema,
	type NativeSqlInput,
	NativeSqlInputSchema,
	type OperateInput,
	OperateInputSchema,
	type ReadReferenceInput,
	ReadReferenceInputSchema,
} from "./op-schemas";
export { coerceParameters, declaredParameters } from "./kpi-parameters";
