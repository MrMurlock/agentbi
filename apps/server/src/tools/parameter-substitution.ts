/**
 * Parameter Substitution Engine
 * 
 * Safely substitutes parameters into SQL queries with validation and injection prevention.
 * Handles various parameter types and ensures proper formatting.
 */

import type { KPIParameter, ParameterType } from "../config/kpi.schema";

/**
 * Validation result for parameter substitution
 */
export interface ValidationResult {
	/** Whether the parameters are valid */
	valid: boolean;
	/** Validation errors, if any */
	errors: string[];
	/** Missing required parameters */
	missingParameters: string[];
	/** Invalid parameters */
	invalidParameters: string[];
}

/**
 * Parameter substitution result
 */
export interface SubstitutionResult {
	/** The SQL query with substituted parameters */
	sql: string;
	/** The parameters array for prepared statement */
	parameters: unknown[];
	/** Validation result */
	validation: ValidationResult;
}

/**
 * Parameter substitution engine class
 */
export class ParameterSubstitution {
	private dateFormat: string;
	private timeZone: string;

	constructor(dateFormat: string = "YYYY-MM-DD", timeZone: string = "America/Santiago") {
		this.dateFormat = dateFormat;
		this.timeZone = timeZone;
	}

	/**
	 * Substitute parameters into SQL query
	 * @param sql The SQL query with named parameters (e.g., :start_date)
	 * @param parameters The parameter values provided
	 * @param kpiParameters The KPI parameter definitions
	 * @returns Substitution result with prepared SQL and parameters
	 */
	substituteParameters(
		sql: string,
		parameters: Record<string, unknown>,
		kpiParameters: KPIParameter[],
	): SubstitutionResult {
		// Validate parameters first
		const validation = this.validateParameters(parameters, kpiParameters);
		if (!validation.valid) {
			return {
				sql,
				parameters: [],
				validation,
			};
		}

		// Apply default values for missing optional parameters
		const completeParameters = this.applyDefaults(parameters, kpiParameters);

		// Convert named parameters to positional parameters
		const { sql: preparedSql, parameters: preparedParameters } =
			this.convertToPositionalParameters(sql, completeParameters, kpiParameters);

		return {
			sql: preparedSql,
			parameters: preparedParameters,
			validation,
		};
	}

	/**
	 * Validate provided parameters against KPI parameter definitions
	 */
	validateParameters(
		parameters: Record<string, unknown>,
		kpiParameters: KPIParameter[],
	): ValidationResult {
		const errors: string[] = [];
		const missingParameters: string[] = [];
		const invalidParameters: string[] = [];

		// Check for missing required parameters
		for (const kpiParam of kpiParameters) {
			if (kpiParam.required && !(kpiParam.name in parameters)) {
				missingParameters.push(kpiParam.name);
			}
		}

		// Validate provided parameters
		for (const [paramName, paramValue] of Object.entries(parameters)) {
			const kpiParam = kpiParameters.find((p) => p.name === paramName);
			if (!kpiParam) {
				invalidParameters.push(paramName);
				errors.push(`Unknown parameter: ${paramName}`);
				continue;
			}

			const typeValidation = this.validateParameterType(paramValue, kpiParam.type, kpiParam);
			if (!typeValidation.valid) {
				invalidParameters.push(paramName);
				errors.push(...typeValidation.errors);
			}
		}

		return {
			valid: errors.length === 0 && missingParameters.length === 0,
			errors,
			missingParameters,
			invalidParameters,
		};
	}

	/**
	 * Validate a single parameter's type and value
	 */
	private validateParameterType(
		value: unknown,
		type: ParameterType,
		kpiParam: KPIParameter,
	): { valid: boolean; errors: string[] } {
		const errors: string[] = [];

		switch (type) {
			case "string":
				if (typeof value !== "string") {
					errors.push(`Parameter ${kpiParam.name} must be a string`);
				}
				break;

			case "number":
				if (typeof value !== "number" || isNaN(value)) {
					errors.push(`Parameter ${kpiParam.name} must be a number`);
				}
				break;

			case "boolean":
				if (typeof value !== "boolean") {
					errors.push(`Parameter ${kpiParam.name} must be a boolean`);
				}
				break;

			case "date":
				if (!this.isValidDate(value)) {
					errors.push(`Parameter ${kpiParam.name} must be a valid date`);
				}
				break;

			case "dateRange":
				if (!this.isValidDateRange(value)) {
					errors.push(`Parameter ${kpiParam.name} must be a valid date range (object with start and end)`);
				}
				break;

			case "enum":
				if (typeof value !== "string" || !kpiParam.values?.includes(value)) {
					errors.push(
						`Parameter ${kpiParam.name} must be one of: ${kpiParam.values?.join(", ")}`,
					);
				}
				break;

			case "array":
				if (!Array.isArray(value)) {
					errors.push(`Parameter ${kpiParam.name} must be an array`);
				}
				break;

			default:
				errors.push(`Unknown parameter type: ${type}`);
		}

		return { valid: errors.length === 0, errors };
	}

	/**
	 * Apply default values for missing optional parameters
	 */
	private applyDefaults(
		parameters: Record<string, unknown>,
		kpiParameters: KPIParameter[],
	): Record<string, unknown> {
		const result = { ...parameters };

		for (const kpiParam of kpiParameters) {
			if (!kpiParam.required && !(kpiParam.name in parameters) && kpiParam.default !== undefined) {
				result[kpiParam.name] = kpiParam.default;
			}
		}

		return result;
	}

	/**
	 * Convert named parameters to positional parameters for prepared statements
	 * This prevents SQL injection by using parameterized queries
	 */
	private convertToPositionalParameters(
		sql: string,
		parameters: Record<string, unknown>,
		kpiParameters: KPIParameter[],
	): { sql: string; parameters: unknown[] } {
		let preparedSql = sql;
		const preparedParameters: unknown[] = [];
		const paramMap = new Map<string, number>();

		// Find all named parameters in the SQL
		const paramPattern = /:(\w+)/g;
		let match;
		let paramIndex = 0;

		while ((match = paramPattern.exec(sql)) !== null) {
			const paramName = match[1];
			const kpiParam = kpiParameters.find((p) => p.name === paramName);

			if (!kpiParam) {
				// Skip unknown parameters (they should have been caught in validation)
				continue;
			}

			// Check if we've already processed this parameter
			if (paramMap.has(paramName)) {
				// Replace with existing parameter index
				const existingIndex = paramMap.get(paramName)!;
				preparedSql = preparedSql.replace(`:${paramName}`, `$${existingIndex + 1}`);
				// Reset regex to handle the replacement
				paramPattern.lastIndex = 0;
				continue;
			}

			// Format the parameter value
			const formattedValue = this.formatParameterValue(
				parameters[paramName],
				kpiParam.type,
			);
			preparedParameters.push(formattedValue);
			paramMap.set(paramName, paramIndex);

			// Replace named parameter with positional parameter
			preparedSql = preparedSql.replace(`:${paramName}`, `$${paramIndex + 1}`);
			paramIndex++;

			// Reset regex to handle the replacement
			paramPattern.lastIndex = 0;
		}

		return { sql: preparedSql, parameters: preparedParameters };
	}

	/**
	 * Format a parameter value for SQL
	 */
	private formatParameterValue(value: unknown, type: ParameterType): unknown {
		switch (type) {
			case "string":
			case "enum":
				return String(value);

			case "number":
				return Number(value);

			case "boolean":
				return Boolean(value);

			case "date":
				return this.formatDate(value);

			case "dateRange":
				if (this.isValidDateRange(value)) {
					const range = value as { start: unknown; end: unknown };
					return {
						start: this.formatDate(range.start),
						end: this.formatDate(range.end),
					};
				}
				return value;

			case "array":
				return Array.isArray(value) ? value : [value];

			default:
				return value;
		}
	}

	/**
	 * Format a date value
	 */
	private formatDate(value: unknown): string {
		if (typeof value === "string") {
			// Assume ISO format or already formatted
			return value;
		}

		if (value instanceof Date) {
			return value.toISOString().split("T")[0]; // YYYY-MM-DD
		}

		if (typeof value === "number") {
			// Unix timestamp
			return new Date(value * 1000).toISOString().split("T")[0];
		}

		// Fallback
		return String(value);
	}

	/**
	 * Check if a value is a valid date
	 */
	private isValidDate(value: unknown): boolean {
		if (value instanceof Date) {
			return !isNaN(value.getTime());
		}

		if (typeof value === "string") {
			const date = new Date(value);
			return !isNaN(date.getTime());
		}

		if (typeof value === "number") {
			const date = new Date(value * 1000);
			return !isNaN(date.getTime());
		}

		return false;
	}

	/**
	 * Check if a value is a valid date range
	 */
	private isValidDateRange(value: unknown): boolean {
		if (typeof value !== "object" || value === null) {
			return false;
		}

		const range = value as Record<string, unknown>;
		return "start" in range && "end" in range && this.isValidDate(range.start) && this.isValidDate(range.end);
	}

	/**
	 * Set the date format for date parameter formatting
	 */
	setDateFormat(format: string): void {
		this.dateFormat = format;
	}

	/**
	 * Set the time zone for date parameter formatting
	 */
	setTimeZone(timeZone: string): void {
		this.timeZone = timeZone;
	}
}

/**
 * Create a parameter substitution instance with default configuration
 */
export function createParameterSubstitution(
	dateFormat?: string,
	timeZone?: string,
): ParameterSubstitution {
	return new ParameterSubstitution(dateFormat, timeZone);
}
