/**
 * KPI Query Tool
 * 
 * Main tool function that integrates parameter substitution, query execution, 
 * and result formatting for querying specific KPIs from the data-integration service.
 */

import { ServiceContext } from "../services/service-context";
import { getKPILoader } from "../config/kpi-loader";
import { ParameterSubstitution } from "./parameter-substitution";
import { KPIResultFormatter, type FormattedKPIResult } from "./kpi-result-formatter";
import type { KPIDefinition } from "../config/kpi.schema";
import type { DataReference } from "data-integration";

/**
 * KPI query result with full metadata
 */
export interface KPIQueryResult extends FormattedKPIResult {
	/** Dataset reference for further operations */
	datasetReference?: DataReference;
	/** Query execution metadata */
	queryMetadata: {
		/** Original SQL query */
		originalSql: string;
		/** Substituted SQL query */
		substitutedSql: string;
		/** Parameters used */
		parameters: Record<string, unknown>;
		/** Execution time in milliseconds */
		executionTimeMs: number;
	};
}

/**
 * KPI query error
 */
export class KPIQueryError extends Error {
	constructor(
		message: string,
		public readonly code: string,
		public readonly details?: Record<string, unknown>,
	) {
		super(message);
		this.name = "KPIQueryError";
	}
}

/**
 * KPI query tool class
 */
export class KPIQueryTool {
	private parameterSubstitution: ParameterSubstitution;
	private resultFormatter: KPIResultFormatter;
	private kpiLoader: ReturnType<typeof getKPILoader>;

	constructor(
		parameterSubstitution?: ParameterSubstitution,
		resultFormatter?: KPIResultFormatter,
	) {
		this.parameterSubstitution =
			parameterSubstitution ||
			new ParameterSubstitution("YYYY-MM-DD", "America/Santiago");
		this.resultFormatter = resultFormatter || new KPIResultFormatter();
		this.kpiLoader = getKPILoader();
	}

	/**
	 * Query a specific KPI by ID
	 * @param kpiId The KPI identifier
	 * @param parameters Optional parameter values
	 * @returns Formatted KPI query result
	 */
	async queryKPI(
		kpiId: string,
		parameters?: Record<string, unknown>,
	): Promise<KPIQueryResult> {
		const startTime = Date.now();

		try {
			// Ensure KPI configuration is loaded
			if (!this.kpiLoader.getConfiguration()) {
				await this.kpiLoader.load();
			}

			// Get KPI definition
			const kpi = this.validateKPIExists(kpiId);

			// Substitute parameters into SQL query
			const substitutionResult = this.parameterSubstitution.substituteParameters(
				kpi.sqlQuery,
				parameters || {},
				kpi.parameters || [],
			);

			// Check if parameter validation failed
			if (!substitutionResult.validation.valid) {
				throw new KPIQueryError(
					`Parameter validation failed: ${substitutionResult.validation.errors.join(", ")}`,
					"INVALID_PARAMETERS",
					{
						missingParameters: substitutionResult.validation.missingParameters,
						invalidParameters: substitutionResult.validation.invalidParameters,
					},
				);
			}

			// Execute query using data-integration service
			const datasetReference = await this.executeQuery(
				substitutionResult.sql,
				substitutionResult.parameters,
				kpiId,
			);

			// Get data from dataset reference
			const data = await this.getDataFromReference(datasetReference);

			// Format results
			const formattedResult = this.resultFormatter.formatResult(data, kpi);

			const executionTime = Date.now() - startTime;

			return {
				...formattedResult,
				datasetReference,
				queryMetadata: {
					originalSql: kpi.sqlQuery,
					substitutedSql: substitutionResult.sql,
					parameters: parameters || {},
					executionTimeMs: executionTime,
				},
			};
		} catch (error) {
			if (error instanceof KPIQueryError) {
				throw error;
			}
			throw new KPIQueryError(
				`Failed to query KPI: ${error instanceof Error ? error.message : String(error)}`,
				"QUERY_EXECUTION_FAILED",
				{ originalError: error },
			);
		}
	}

	/**
	 * Validate that a KPI exists and return its definition
	 */
	private validateKPIExists(kpiId: string): KPIDefinition {
		const kpi = this.kpiLoader.getKPIById(kpiId);
		if (!kpi) {
			throw new KPIQueryError(
				`KPI not found: ${kpiId}`,
				"KPI_NOT_FOUND",
				{ availableKPIs: this.kpiLoader.getAllKPIs().map((k) => k.id) },
			);
		}
		return kpi;
	}

	/**
	 * Execute SQL query using data-integration service
	 */
	private async executeQuery(
		sql: string,
		parameters: unknown[],
		kpiId: string,
	): Promise<DataReference> {
		try {
			// Root query against the operational data (no parent reference):
			// the vetted KPI SQL runs with bound parameters; the reference records
			// the lineage node so the result is resolvable/reconstructable later.
			void kpiId;
			const dataIntegration = ServiceContext.getDataIntegration();
			return await dataIntegration.query(undefined, sql, parameters);
		} catch (error) {
			throw new KPIQueryError(
				`Query execution failed: ${error instanceof Error ? error.message : String(error)}`,
				"QUERY_EXECUTION_FAILED",
				{ sql, parameters },
			);
		}
	}

	/**
	 * Get data from a dataset reference
	 */
	private async getDataFromReference(
		datasetReference: DataReference,
	): Promise<Record<string, unknown>[]> {
		try {
			const dataIntegration = ServiceContext.getDataIntegration();
			const result = await dataIntegration.read(datasetReference);
			return result.rows;
		} catch (error) {
			throw new KPIQueryError(
				`Failed to get data from reference: ${error instanceof Error ? error.message : String(error)}`,
				"DATA_RETRIEVAL_FAILED",
				{ referenceId: datasetReference.id },
			);
		}
	}

	/**
	 * Get available KPI IDs
	 */
	getAvailableKPIs(): string[] {
		if (!this.kpiLoader.getConfiguration()) {
			return [];
		}
		return this.kpiLoader.getAllKPIs().map((k) => k.id);
	}

	/**
	 * Get KPI definition by ID
	 */
	getKPIDefinition(kpiId: string): KPIDefinition | null {
		if (!this.kpiLoader.getConfiguration()) {
			return null;
		}
		return this.kpiLoader.getKPIById(kpiId);
	}

	/**
	 * Get all KPI definitions
	 */
	getAllKPIDefinitions(): KPIDefinition[] {
		if (!this.kpiLoader.getConfiguration()) {
			return [];
		}
		return this.kpiLoader.getAllKPIs();
	}

	/**
	 * Set the date format for parameter substitution
	 */
	setDateFormat(format: string): void {
		this.parameterSubstitution.setDateFormat(format);
	}

	/**
	 * Set the time zone for parameter substitution
	 */
	setTimeZone(timeZone: string): void {
		this.parameterSubstitution.setTimeZone(timeZone);
	}
}

/**
 * Create a KPI query tool instance
 */
export function createKPIQueryTool(
	parameterSubstitution?: ParameterSubstitution,
	resultFormatter?: KPIResultFormatter,
): KPIQueryTool {
	return new KPIQueryTool(parameterSubstitution, resultFormatter);
}

/**
 * Global KPI query tool instance
 */
let globalKPIQueryTool: KPIQueryTool | null = null;

/**
 * Get the global KPI query tool instance
 */
export function getKPIQueryTool(): KPIQueryTool {
	if (!globalKPIQueryTool) {
		globalKPIQueryTool = new KPIQueryTool();
	}
	return globalKPIQueryTool;
}

/**
 * Reset the global KPI query tool instance (useful for testing)
 */
export function resetKPIQueryTool(): void {
	globalKPIQueryTool = null;
}
