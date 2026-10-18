/**
 * The S2 tool surface's barrel — the modules an agent runtime (S3+) composes
 * from, plus the rag-s4 context-search factory. The tools' machinery stays
 * inside; this is the import point, not a re-shuffle.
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
	// Machinery, not a tool name: the shared parse the context-tools factory
	// validates through. The name-registry pins pin names, not helpers.
	parseToolInput,
} from "./kpi-tools";
export {
	ToolInputParsingError,
	ToolSurfaceError,
	contextUnavailableError,
	mapToolError,
	withToolError,
} from "./errors";
export { makeContextTools } from "./context-tools";
export {
	CONTEXT_ERROR_SHIELD_NAME,
	CONTEXT_ERROR_SHIELD_TOOL_NAMES,
	contextErrorShield,
} from "./context-error-shield";
export {
	type CreatePlotInput,
	CreatePlotInputSchema,
	type PlotRenderer,
	type PlotResult,
	type PlotRowsGetter,
	makePlotTools,
} from "./plot-tools";
export {
	makeReportTools,
	type MakeReportToolsOptions,
	type ReportWriteResult,
	REPORT_CLASSES,
	type ReportInput,
	ReportInputSchema,
} from "./report-tools";
export {
	AggregateToolInputSchema,
	type AggregateToolInput,
	type DescribeDatabaseInput,
	DescribeDatabaseInputSchema,
	type DescribeReferenceInput,
	DescribeReferenceInputSchema,
	type FilterToolInput,
	FilterToolInputSchema,
	type GetKpiInput,
	GetKpiInputSchema,
	type JoinToolInput,
	JoinToolInputSchema,
	type NativeSqlInput,
	NativeSqlInputSchema,
	type OperationName,
	type SampleToolInput,
	SampleToolInputSchema,
	type ReadReferenceInput,
	ReadReferenceInputSchema,
} from "./op-schemas";
export { coerceParameters, declaredParameters } from "./kpi-parameters";
