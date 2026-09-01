/**
 * KPI Configuration Loader
 * 
 * Loads and validates KPI configuration from YAML files.
 * Provides basic SQL syntax validation and caching.
 */

import * as yaml from "js-yaml";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { z } from "zod";
import type {
	KPIConfiguration,
	KPIDefinition,
	SubagentDefinition,
	ValidationResult,
	SQLValidationResult,
	VisualizationType,
	OutputFormat,
	ParameterType,
} from "./kpi.schema";

// Zod schemas for validation
const VisualizationTypeSchema = z.enum([
	"line",
	"bar",
	"grouped_bar",
	"stacked_bar",
	"pie",
	"donut",
	"histogram",
	"heatmap",
	"scatter",
	"table",
	"card",
	"area",
	"gauge",
	"treemap",
	"waterfall",
]);

const OutputFormatSchema = z.enum([
	"value",
	"timeSeries",
	"ranking",
	"distribution",
	"breakdown",
	"comparison",
	"matrix",
	"table",
]);

const ParameterTypeSchema = z.enum([
	"string",
	"number",
	"date",
	"dateRange",
	"enum",
	"boolean",
	"array",
]);

const KPIParameterSchema = z.object({
	name: z.string(),
	type: ParameterTypeSchema,
	required: z.boolean(),
	default: z.any().optional(),
	description: z.string().optional(),
	values: z.array(z.string()).optional(),
	format: z.string().optional(),
});

const KPIDefinitionSchema = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string(),
	sqlQuery: z.string(),
	parameters: z.array(KPIParameterSchema).optional(),
	outputFormat: OutputFormatSchema,
	visualizationType: VisualizationTypeSchema,
	unit: z.string().optional(),
	higherIsBetter: z.boolean().optional(),
	targets: z
		.object({
			min: z.number().optional(),
			target: z.number().optional(),
			max: z.number().optional(),
		})
		.optional(),
	relatedKPIs: z.array(z.string()).optional(),
	tags: z.array(z.string()).optional(),
});

const SubagentDefinitionSchema = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string(),
	responsibility: z.string(),
	kpis: z.array(KPIDefinitionSchema),
});

const KPIConfigurationSchema = z.object({
	version: z.string(),
	subagents: z.record(z.string(), SubagentDefinitionSchema),
	options: z
		.object({
			defaultDateFormat: z.string().optional(),
			defaultTimeZone: z.string().optional(),
			cache: z
				.object({
					enabled: z.boolean(),
					ttl: z.number().optional(),
				})
				.optional(),
		})
		.optional(),
});

/**
 * Basic SQL syntax validator
 * Performs basic validation without full SQL parsing
 */
class SQLValidator {
	/**
	 * Basic SQL syntax validation
	 * Checks for common SQL syntax errors
	 */
	static validate(sql: string): SQLValidationResult {
		const errors: string[] = [];
		const warnings: string[] = [];

		// Remove comments and normalize whitespace
		const normalizedSQL = this.normalizeSQL(sql);

		// Check for basic SQL structure
		if (!this.hasValidStructure(normalizedSQL)) {
			errors.push("SQL query does not appear to have a valid SELECT structure");
		}

		// Check for common syntax errors
		this.checkCommonErrors(normalizedSQL, errors, warnings);

		// Check for potential SQL injection patterns
		this.checkSecurityIssues(normalizedSQL, warnings);

		// Check for parameter placeholders
		this.checkParameterPlaceholders(normalizedSQL, warnings);

		return {
			valid: errors.length === 0,
			errors,
			warnings,
			normalizedSQL,
		};
	}

	private static normalizeSQL(sql: string): string {
		return sql
			.replace(/--.*$/gm, "") // Remove single-line comments
			.replace(/\/\*[\s\S]*?\*\//g, "") // Remove multi-line comments
			.replace(/\s+/g, " ") // Normalize whitespace
			.trim();
	}

	private static hasValidStructure(sql: string): boolean {
		const upperSQL = sql.toUpperCase();
		return (
			upperSQL.includes("SELECT") &&
			(upperSQL.includes("FROM") || upperSQL.includes("WITH"))
		);
	}

	private static checkCommonErrors(
		sql: string,
		errors: string[],
		warnings: string[],
	): void {
		const upperSQL = sql.toUpperCase();

		// Check for unbalanced parentheses
		const openParens = (sql.match(/\(/g) || []).length;
		const closeParens = (sql.match(/\)/g) || []).length;
		if (openParens !== closeParens) {
			errors.push(`Unbalanced parentheses: ${openParens} opening, ${closeParens} closing`);
		}

		// Check for SELECT without FROM (except in subqueries)
		if (upperSQL.includes("SELECT") && !upperSQL.includes("FROM") && !upperSQL.includes("WITH")) {
			errors.push("SELECT statement without FROM clause");
		}

		// Check for common typos
		if (upperSQL.includes("FORM ")) {
			errors.push("Possible typo: 'FORM' instead of 'FROM'");
		}

		// Check for missing commas in SELECT lists
		const selectMatch = sql.match(/SELECT\s+(.+?)\s+FROM/i);
		if (selectMatch && selectMatch[1]) {
			const selectList = selectMatch[1];
			// Simple heuristic: check for column names without commas
			const columns = selectList.split(",").map((c) => c.trim());
			if (columns.length === 1 && selectList.includes(" ")) {
				warnings.push("SELECT list might be missing commas between columns");
			}
		}
	}

	private static checkSecurityIssues(sql: string, warnings: string[]): void {
		// Check for potentially dangerous patterns
		const dangerousPatterns = [
			/DROP\s+TABLE/i,
			/DELETE\s+FROM/i,
			/TRUNCATE/i,
			/ALTER\s+TABLE/i,
			/EXEC\s*\(/i,
			/EVAL\s*\(/i,
		];

		for (const pattern of dangerousPatterns) {
			if (pattern.test(sql)) {
				warnings.push(`Potentially dangerous SQL pattern detected: ${pattern}`);
			}
		}
	}

	private static checkParameterPlaceholders(sql: string, warnings: string[]): void {
		// Check for various parameter placeholder styles
		const placeholderPatterns = [
			/:\w+/g, // Named parameters (SQLite style)
			/\?\w+/g, // Named parameters (ODBC style)
			/\?/g, // Positional parameters
			/\$\d+/g, // PostgreSQL style
		];

		let hasPlaceholders = false;
		for (const pattern of placeholderPatterns) {
			const matches = sql.match(pattern);
			if (matches && matches.length > 0) {
				hasPlaceholders = true;
				break;
			}
		}

		if (!hasPlaceholders && sql.includes(":")) {
			warnings.push("SQL contains colons but no recognized parameter placeholders");
		}
	}
}

/**
 * KPI Configuration Loader class
 */
export class KPILoader {
	private config: KPIConfiguration | null = null;
	private configPath: string;
	private cacheEnabled: boolean;
	private cacheTTL: number;
	private lastLoadTime: number | null = null;

	constructor(configPath?: string) {
		this.configPath = configPath || this.getDefaultConfigPath();
		this.cacheEnabled = true;
		this.cacheTTL = 300; // 5 minutes default
	}

	private getDefaultConfigPath(): string {
		// Try multiple possible paths for the config file
		const possiblePaths = [
			join(process.cwd(), "config", "kpis", "kpi-config.yaml"),
			join(process.cwd(), "apps", "server", "config", "kpis", "kpi-config.yaml"),
			join(__dirname, "..", "..", "config", "kpis", "kpi-config.yaml"),
		];

		for (const path of possiblePaths) {
			if (existsSync(path)) {
				return path;
			}
		}

		// Default to first path if none found
		return possiblePaths[0]!;
	}

	/**
	 * Load configuration from YAML file
	 */
	async load(): Promise<KPIConfiguration> {
		// Check cache if enabled
		if (this.shouldUseCache()) {
			return this.config!;
		}

		try {
			const fileContent = readFileSync(this.configPath, "utf-8");
			const rawData = yaml.load(fileContent) as unknown;

			// Validate against schema
			const validationResult = this.validateSchema(rawData);
			if (!validationResult.valid) {
				throw new Error(
					`Configuration validation failed: ${validationResult.errors.join(", ")}`,
				);
			}

			// Type assertion after validation
			this.config = rawData as KPIConfiguration;

			// Validate SQL queries
			const sqlValidationResult = this.validateSQLQueries();
			if (!sqlValidationResult.valid) {
				throw new Error(
					`SQL validation failed: ${sqlValidationResult.errors.join(", ")}`,
				);
			}

			// Update cache settings from config
			if (this.config.options?.cache) {
				this.cacheEnabled = this.config.options.cache.enabled;
				this.cacheTTL = this.config.options.cache.ttl || 300;
			}

			this.lastLoadTime = Date.now();

			return this.config;
		} catch (error) {
			throw new Error(`Failed to load KPI configuration: ${error}`);
		}
	}

	/**
	 * Validate configuration against Zod schema
	 */
	private validateSchema(data: unknown): ValidationResult {
		try {
			KPIConfigurationSchema.parse(data);
			return { valid: true, errors: [], warnings: [] };
		} catch (error) {
			if (error instanceof z.ZodError) {
				const errors = error.issues.map((e) => `${e.path.join(".")}: ${e.message}`);
				return { valid: false, errors, warnings: [] };
			}
			return {
				valid: false,
				errors: [`Unknown validation error: ${error}`],
				warnings: [],
			};
		}
	}

	/**
	 * Validate all SQL queries in the configuration
	 */
	private validateSQLQueries(): ValidationResult {
		if (!this.config) {
			return { valid: false, errors: ["Configuration not loaded"], warnings: [] };
		}

		const errors: string[] = [];
		const warnings: string[] = [];

		for (const [subagentId, subagent] of Object.entries(this.config.subagents)) {
			for (const kpi of subagent.kpis) {
				const sqlResult = SQLValidator.validate(kpi.sqlQuery);
				if (!sqlResult.valid) {
					errors.push(
						`KPI ${kpi.id} in subagent ${subagentId}: ${sqlResult.errors.join(", ")}`,
					);
				}
				if (sqlResult.warnings.length > 0) {
					warnings.push(
						`KPI ${kpi.id} in subagent ${subagentId}: ${sqlResult.warnings.join(", ")}`,
					);
				}
			}
		}

		return { valid: errors.length === 0, errors, warnings };
	}

	/**
	 * Check if cache should be used
	 */
	private shouldUseCache(): boolean {
		if (!this.cacheEnabled || !this.config || !this.lastLoadTime) {
			return false;
		}

		const cacheAge = Date.now() - this.lastLoadTime;
		return cacheAge < this.cacheTTL * 1000;
	}

	/**
	 * Get the loaded configuration
	 */
	getConfiguration(): KPIConfiguration | null {
		return this.config;
	}

	/**
	 * Get all subagents
	 */
	getSubagents(): Record<string, SubagentDefinition> {
		if (!this.config) {
			throw new Error("Configuration not loaded");
		}
		return this.config.subagents;
	}

	/**
	 * Get a specific subagent by ID
	 */
	getSubagent(subagentId: string): SubagentDefinition | null {
		if (!this.config) {
			throw new Error("Configuration not loaded");
		}
		return this.config.subagents[subagentId] || null;
	}

	/**
	 * Get all KPIs
	 */
	getAllKPIs(): KPIDefinition[] {
		if (!this.config) {
			throw new Error("Configuration not loaded");
		}

		const allKPIs: KPIDefinition[] = [];
		for (const subagent of Object.values(this.config.subagents)) {
			allKPIs.push(...subagent.kpis);
		}
		return allKPIs;
	}

	/**
	 * Get a specific KPI by ID
	 */
	getKPIById(kpiId: string): KPIDefinition | null {
		if (!this.config) {
			throw new Error("Configuration not loaded");
		}

		for (const subagent of Object.values(this.config.subagents)) {
			const kpi = subagent.kpis.find((k) => k.id === kpiId);
			if (kpi) {
				return kpi;
			}
		}
		return null;
	}

	/**
	 * Get KPIs for a specific subagent
	 */
	getKPIsBySubagent(subagentId: string): KPIDefinition[] {
		const subagent = this.getSubagent(subagentId);
		return subagent ? subagent.kpis : [];
	}

	/**
	 * Get KPIs by tag
	 */
	getKPIsByTag(tag: string): KPIDefinition[] {
		const allKPIs = this.getAllKPIs();
		return allKPIs.filter((kpi) => kpi.tags && kpi.tags.includes(tag));
	}

	/**
	 * Get KPIs by visualization type
	 */
	getKPIsByVisualizationType(visualizationType: VisualizationType): KPIDefinition[] {
		const allKPIs = this.getAllKPIs();
		return allKPIs.filter((kpi) => kpi.visualizationType === visualizationType);
	}

	/**
	 * Get KPIs by output format
	 */
	getKPIsByOutputFormat(outputFormat: OutputFormat): KPIDefinition[] {
		const allKPIs = this.getAllKPIs();
		return allKPIs.filter((kpi) => kpi.outputFormat === outputFormat);
	}

	/**
	 * Reload configuration from file
	 */
	async reload(): Promise<KPIConfiguration> {
		this.config = null;
		this.lastLoadTime = null;
		return this.load();
	}

	/**
	 * Clear cache and force reload on next access
	 */
	clearCache(): void {
		this.lastLoadTime = null;
	}
}

// Singleton instance
let loaderInstance: KPILoader | null = null;

/**
 * Get the singleton KPILoader instance
 */
export function getKPILoader(configPath?: string): KPILoader {
	if (!loaderInstance) {
		loaderInstance = new KPILoader(configPath);
	}
	return loaderInstance;
}

/**
 * Reset the singleton instance (useful for testing)
 */
export function resetKPILoader(): void {
	loaderInstance = null;
}