/**
 * KPI Configuration Schema
 * 
 * Defines the TypeScript interfaces for KPI configuration loaded from YAML files.
 * This schema provides type safety and validation for KPI definitions.
 */

/**
 * Supported visualization types for KPIs
 */
export type VisualizationType =
	| "line"          // Time series data
	| "bar"           // Categorical comparisons
	| "grouped_bar"   // Grouped categorical comparisons
	| "stacked_bar"   // Stacked categorical data
	| "pie"           // Part-to-whole relationships
	| "donut"         // Part-to-whole with center focus
	| "histogram"     // Distribution of single variable
	| "heatmap"       // Matrix data visualization
	| "scatter"       // Correlation between two variables
	| "table"         // Tabular data display
	| "card"          // Single value display
	| "area"          // Filled time series
	| "gauge"         // Progress/range indicators
	| "treemap"       // Hierarchical data
	| "waterfall";    // Sequential changes

/**
 * Output format types for KPI results
 */
export type OutputFormat =
	| "value"         // Single numeric value
	| "timeSeries"    // Time-ordered sequence of values
	| "ranking"       // Ordered list of items
	| "distribution"  // Statistical distribution
	| "breakdown"     // Composition by category
	| "comparison"    // Comparison between periods/groups
	| "matrix"        // Multi-dimensional data
	| "table"         // Detailed tabular data;

/**
 * Supported SQL aggregation functions
 */
export type SQLFunction =
	| "SUM"
	| "AVG"
	| "COUNT"
	| "MIN"
	| "MAX"
	| "STDDEV"
	| "VARIANCE"
	| "MEDIAN"
	| "PERCENTILE";

/**
 * Parameter types for KPI queries
 */
export type ParameterType =
	| "string"
	| "number"
	| "date"
	| "dateRange"
	| "enum"
	| "boolean"
	| "array";

/**
 * KPI parameter definition
 */
export interface KPIParameter {
	/** Parameter identifier */
	name: string;
	/** Parameter type */
	type: ParameterType;
	/** Whether the parameter is required */
	required: boolean;
	/** Default value if not provided */
	default?: unknown;
	/** Description of the parameter */
	description?: string;
	/** For enum types, list of valid values */
	values?: string[];
	/** For date ranges, expected format */
	format?: string;
}

/**
 * KPI definition from configuration
 */
export interface KPIDefinition {
	/** Unique identifier for the KPI */
	id: string;
	/** Human-readable name */
	name: string;
	/** Detailed description of what the KPI represents */
	description: string;
	/** SQL query to calculate the KPI */
	sqlQuery: string;
	/** Parameters that can be substituted into the SQL query */
	parameters?: KPIParameter[];
	/** Expected output format of the KPI */
	outputFormat: OutputFormat;
	/** Recommended visualization type */
	visualizationType: VisualizationType;
	/** Unit of measurement (e.g., "$", "%", "units") */
	unit?: string;
	/** Whether higher values are better (for trend indicators) */
	higherIsBetter?: boolean;
	/** Target or benchmark values */
	targets?: {
		/** Minimum acceptable value */
		min?: number;
		/** Target value */
		target?: number;
		/** Maximum acceptable value */
		max?: number;
	};
	/** Related KPIs that can provide context */
	relatedKPIs?: string[];
	/** Tags for categorization and filtering */
	tags?: string[];
}

/**
 * Subagent domain definition
 */
export interface SubagentDefinition {
	/** Unique identifier for the subagent */
	id: string;
	/** Human-readable name */
	name: string;
	/** Description of the subagent's domain and responsibilities */
	description: string;
	/** Primary question this subagent answers */
	responsibility: string;
	/** KPIs that belong to this subagent */
	kpis: KPIDefinition[];
}

/**
 * Complete KPI configuration structure
 */
export interface KPIConfiguration {
	/** Version of the configuration schema */
	version: string;
	/** All subagents with their KPIs */
	subagents: Record<string, SubagentDefinition>;
	/** Global configuration options */
	options?: {
		/** Default date format for parameters */
		defaultDateFormat?: string;
		/** Default time zone for time-based KPIs */
		defaultTimeZone?: string;
		/** Cache configuration */
		cache?: {
			/** Whether to enable caching */
			enabled: boolean;
			/** TTL in seconds */
			ttl?: number;
		};
	};
}

/**
 * Validation result for KPI configuration
 */
export interface ValidationResult {
	/** Whether the configuration is valid */
	valid: boolean;
	/** Validation errors, if any */
	errors: string[];
	/** Validation warnings, if any */
	warnings: string[];
}

/**
 * SQL validation result
 */
export interface SQLValidationResult {
	/** Whether the SQL is syntactically valid */
	valid: boolean;
	/** SQL syntax errors, if any */
	errors: string[];
	/** Warnings about the SQL (e.g., potential performance issues) */
	warnings: string[];
	/** Parsed or normalized SQL */
	normalizedSQL?: string;
}