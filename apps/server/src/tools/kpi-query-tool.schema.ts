/**
 * KPI Query Tool Schema Definition
 * 
 * Defines the tool schema for deepagents integration using LangChain's tool pattern.
 * Provides Zod schema for input validation and LangChain tool definition.
 */

import { tool } from "langchain";
import { z } from "zod";
import { getKPIQueryTool, type KPIQueryResult } from "./kpi-query-tool";
import { getKPILoader } from "../config/kpi-loader";

/**
 * Zod schema for KPI query tool input validation
 */
export const QueryKPIInputSchema = z.object({
	kpiId: z
		.string()
		.describe("The unique identifier of the KPI to query (e.g., 'sales_revenue', 'gross_profit', 'inventory_level')"),
	parameters: z
		.record(z.unknown())
		.optional()
		.describe(
			"Optional parameter values for the KPI query. Parameters vary by KPI and may include dates, thresholds, filters, etc.",
		),
});

/**
 * Type for KPI query tool input
 */
export type QueryKPIInput = z.infer<typeof QueryKPIInputSchema>;

/**
 * Get available KPI IDs for documentation
 */
function getAvailableKPIIds(): string[] {
	try {
		const kpiLoader = getKPILoader();
		const config = kpiLoader.getConfiguration();
		if (!config) {
			return [];
		}
		return kpiLoader.getAllKPIs().map((k) => k.id);
	} catch (error) {
		return [];
	}
}

/**
 * Get KPI documentation string
 */
function getKPIDocumentation(): string {
	try {
		const kpiLoader = getKPILoader();
		const config = kpiLoader.getConfiguration();
		if (!config) {
			return "No KPI configuration loaded.";
		}

		const kpis = kpiLoader.getAllKPIs();
		const kpiList = kpis
			.map(
				(k) =>
					`- ${k.id}: ${k.name} - ${k.description}\n  Parameters: ${k.parameters?.map((p) => p.name).join(", ") || "none"}`,
			)
			.join("\n");

		return `Available KPIs:\n${kpiList}`;
	} catch (error) {
		return "Error loading KPI documentation.";
	}
}

/**
 * KPI query tool function for LangChain
 * 
 * This function is wrapped by LangChain's tool decorator to create a callable tool
 * that can be used by deepagents.
 */
async function queryKPIFunction(input: QueryKPIInput): Promise<string> {
	try {
		const kpiQueryTool = getKPIQueryTool();
		const result = await kpiQueryTool.queryKPI(input.kpiId, input.parameters);

		// Return the result as a JSON string for LangChain
		return JSON.stringify(result, null, 2);
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error);
		return JSON.stringify(
			{
				error: errorMessage,
				kpiId: input.kpiId,
				parameters: input.parameters,
			},
			null,
			2,
		);
	}
}

/**
 * LangChain tool definition for KPI querying
 * 
 * This tool can be passed to deepagents createDeepAgent function in the tools array.
 * The tool uses the KPI query tool to execute KPI queries with parameter substitution
 * and result formatting.
 */
export const queryKPITool = tool(
	queryKPIFunction,
	{
		name: "query_kpi",
		description: `Query a specific KPI (Key Performance Indicator) from the business intelligence system.

This tool allows you to retrieve KPI data with dynamic parameters and receive formatted results
appropriate for the KPI's output type (time series, ranking, distribution, etc.).

${getKPIDocumentation()}

Example usage:
- Query sales revenue for a date range: { "kpiId": "sales_revenue", "parameters": { "start_date": "2024-01-01", "end_date": "2024-01-31" } }
- Query inventory level: { "kpiId": "inventory_level", "parameters": {} }
- Query gross profit margin: { "kpiId": "gross_margin", "parameters": { "start_date": "2024-01-01", "end_date": "2024-01-31" } }

The tool returns formatted data with metadata including:
- KPI name and description
- Formatted data based on output type
- Visualization type recommendation
- Unit of measurement
- Execution metadata`,
		schema: QueryKPIInputSchema,
	},
);

/**
 * Alternative tool definition with simplified description
 * Use this if the full description is too long for your use case
 */
export const queryKPIToolSimple = tool(
	queryKPIFunction,
	{
		name: "query_kpi",
		description: `Query a specific KPI from the business intelligence system. 
Available KPIs: ${getAvailableKPIIds().join(", ")}. 
Provide kpiId and optional parameters based on the KPI definition.`,
		schema: QueryKPIInputSchema,
	},
);

/**
 * Helper function to parse KPI query tool results
 */
export function parseKPIQueryResult(result: string): KPIQueryResult | null {
	try {
		return JSON.parse(result) as KPIQueryResult;
	} catch (error) {
		console.error("Failed to parse KPI query result:", error);
		return null;
	}
}

/**
 * Helper function to check if a result is an error
 */
export function isKPIQueryError(result: string): boolean {
	try {
		const parsed = JSON.parse(result);
		return "error" in parsed;
	} catch (error) {
		return false;
	}
}

/**
 * Helper function to extract error message from result
 */
export function getKPIQueryErrorMessage(result: string): string | null {
	try {
		const parsed = JSON.parse(result);
		if ("error" in parsed) {
			return String(parsed.error);
		}
		return null;
	} catch (error) {
		return null;
	}
}
