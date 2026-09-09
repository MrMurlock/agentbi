/**
 * Tools Index
 * 
 * Central export point for all tools and utilities.
 * Provides factory functions and exports for tool registration with deepagents.
 */

// Parameter substitution
export {
	ParameterSubstitution,
	createParameterSubstitution,
	type ValidationResult,
	type SubstitutionResult,
} from "./parameter-substitution";

// Result formatting
export {
	KPIResultFormatter,
	createKPIResultFormatter,
	type FormattedKPIResult,
	type TimeSeriesData,
	type RankingData,
	type DistributionData,
	type ComparisonData,
	type BreakdownData,
	type MatrixData,
} from "./kpi-result-formatter";

// KPI query tool
export {
	KPIQueryTool,
	createKPIQueryTool,
	getKPIQueryTool,
	resetKPIQueryTool,
	type KPIQueryResult,
	KPIQueryError,
} from "./kpi-query-tool";

// Tool schema
export {
	queryKPITool,
	queryKPIToolSimple,
	QueryKPIInputSchema,
	type QueryKPIInput,
	parseKPIQueryResult,
	isKPIQueryError,
	getKPIQueryErrorMessage,
} from "./kpi-query-tool.schema";

/**
 * Get all available tools for deepagents integration
 * 
 * This function returns an array of LangChain tools that can be passed
 * to the createDeepAgent function.
 */
export function getAllTools() {
	return [queryKPITool];
}

/**
 * Get tools by category
 * 
 * @param category - Tool category ('kpi', 'aggregation', etc.)
 * @returns Array of tools in the specified category
 */
export function getToolsByCategory(category: string) {
	switch (category) {
		case "kpi":
			return [queryKPITool];
		default:
			return [];
	}
}

/**
 * Get tool by name
 * 
 * @param name - Tool name
 * @returns The tool if found, undefined otherwise
 */
export function getToolByName(name: string) {
	switch (name) {
		case "query_kpi":
			return queryKPITool;
		default:
			return undefined;
	}
}

/**
 * Get all tool names
 * 
 * @returns Array of available tool names
 */
export function getToolNames(): string[] {
	return ["query_kpi"];
}

/**
 * Tool metadata for documentation and discovery
 */
export const toolMetadata = {
	query_kpi: {
		name: "query_kpi",
		category: "kpi",
		description: "Query a specific KPI from the business intelligence system",
		inputSchema: "QueryKPIInputSchema",
		version: "1.0.0",
	},
} as const;

/**
 * Get tool metadata
 * 
 * @param name - Tool name
 * @returns Tool metadata if found, undefined otherwise
 */
export function getToolMetadata(name: string) {
	return toolMetadata[name as keyof typeof toolMetadata];
}

/**
 * Get all tool metadata
 * 
 * @returns All tool metadata
 */
export function getAllToolMetadata() {
	return toolMetadata;
}
