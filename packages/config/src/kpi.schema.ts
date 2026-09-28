/**
 * Metric Layer Contract
 *
 * The single source of truth for the data the metric layer holds: the fixed
 * vocabularies, the TypeScript types derived from them, and the zod schema that
 * every KPI file — hand-written or generated — is validated against.
 *
 * The zod enums are derived from the const arrays below rather than restated
 * inline, so the vocabulary a file is checked against and the union a consumer
 * compiles against are the same list by construction.
 */

import { z } from "zod";

/**
 * Version of the on-disk layout this package reads and writes.
 *
 * It describes the *format*, not any particular configuration's content, which
 * is why it is a package constant rather than a field on `Config`.
 */
export const CONFIG_FORMAT_VERSION = "1.0.0";

/**
 * Supported visualization types for KPIs
 */
export const VISUALIZATION_TYPES = [
	"line", // Time series data
	"bar", // Categorical comparisons
	"grouped_bar", // Grouped categorical comparisons
	"stacked_bar", // Stacked categorical data
	"pie", // Part-to-whole relationships
	"donut", // Part-to-whole with center focus
	"histogram", // Distribution of single variable
	"heatmap", // Matrix data visualization
	"scatter", // Correlation between two variables
	"table", // Tabular data display
	"card", // Single value display
	"area", // Filled time series
	"gauge", // Progress/range indicators
	"treemap", // Hierarchical data
	"waterfall", // Sequential changes
] as const;
export type VisualizationType = (typeof VISUALIZATION_TYPES)[number];

/**
 * Output format types for KPI results
 */
export const OUTPUT_FORMATS = [
	"value", // Single numeric value
	"timeSeries", // Time-ordered sequence of values
	"ranking", // Ordered list of items
	"distribution", // Statistical distribution
	"breakdown", // Composition by category
	"comparison", // Comparison between periods/groups
	"matrix", // Multi-dimensional data
	"table", // Detailed tabular data
] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/**
 * Parameter types for KPI queries
 */
export const PARAMETER_TYPES = ["string", "number", "date", "dateRange", "enum", "boolean", "array"] as const;
export type ParameterType = (typeof PARAMETER_TYPES)[number];

/**
 * How a KPI came to exist.
 *
 * Hand-written KPIs carry `hand_written`; discovered KPIs carry `discovered`
 * plus discovery/certification timestamps, the source tables the SQL derives
 * from, and an advisory confidence score.
 */
const KPI_PROVENANCE_SOURCES = ["hand_written", "discovered"] as const;
type KPIProvenanceSource = (typeof KPI_PROVENANCE_SOURCES)[number];

/**
 * Ids are readable slugs, and nothing else.
 *
 * An id is the name a user sees and the key a file is written under, so it is
 * rejected rather than normalized when it is not one: a clash between two slugs
 * is evidence that they are the same KPI, which is a decision the writer may
 * make but a mangled string is not evidence of anything.
 */
const SLUG_PATTERN = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const SLUG_MAX_LENGTH = 64;

const slug = z
	.string()
	.min(1)
	.max(SLUG_MAX_LENGTH)
	.regex(SLUG_PATTERN, "must be a readable snake_case slug: lowercase words joined by single underscores");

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
 * KPI provenance metadata
 */
export interface KPIProvenance {
	/** How this KPI came to exist */
	source: KPIProvenanceSource;
	/** ISO timestamp when the KPI was discovered */
	discoveredAt?: string | null;
	/** ISO timestamp when the KPI was certified */
	certifiedAt?: string | null;
	/** Tables the KPI SQL derives from */
	sourceTables?: string[];
	/** Advisory confidence score */
	confidence?: number | null;
}

/**
 * KPI definition (one `kpis/<id>.yaml` file)
 */
export interface KPIDefinition {
	/** Unique slug identifying the KPI */
	id: string;
	/** Owning domain id; must reference a domain file */
	domain: string;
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
	/** Provenance metadata (origin, timestamps, source tables, confidence) */
	provenance?: KPIProvenance;
}

/**
 * Domain definition (one `domains/<id>.yaml` file)
 *
 * Domains are the fixed catalogue the metric layer is partitioned by. Grouping
 * KPIs under a domain is the caller's business: the layer holds two flat arrays
 * and never builds a domain-with-its-KPIs structure of its own.
 */
export interface DomainDefinition {
	/** Unique slug identifying the domain */
	id: string;
	/** Human-readable name */
	name: string;
	/** Description of the domain and its responsibilities */
	description: string;
	/** Primary question this domain answers */
	responsibility: string;
}

/**
 * The whole metric layer: the root's global config, every domain file and every
 * KPI file.
 *
 * Two flat arrays, grouped by the caller — an id clash means the same KPI, and
 * the domain catalogue is a fixed partition, neither of which this shape can
 * express as anything but a list. `conf` is one optional value rather than an
 * array because the root holds at most one of it, and absent is a normal state
 * rather than a zero-length one.
 */
export interface Config {
	/** The root's global config from `conf.yaml`, or `null` when that file is absent */
	conf: ConfDefinition | null;
	/** Declared domains, in deterministic file order */
	domains: DomainDefinition[];
	/** Declared KPIs, in deterministic file order */
	kpis: KPIDefinition[];
}

const VisualizationTypeSchema = z.enum(VISUALIZATION_TYPES);
const OutputFormatSchema = z.enum(OUTPUT_FORMATS);
const ParameterTypeSchema = z.enum(PARAMETER_TYPES);

const KPIParameterSchema = z
	.object({
		name: z.string(),
		type: ParameterTypeSchema,
		required: z.boolean(),
		default: z.any().optional(),
		description: z.string().optional(),
		values: z.array(z.string()).optional(),
		format: z.string().optional(),
	})
	// An `enum` with no values to choose from is not a parameter, it is a hole:
	// every input fails validation and none can be told apart. The values are
	// what makes the membership checkable, so they are part of declaring it.
	.refine((parameter) => parameter.type !== "enum" || (parameter.values?.length ?? 0) > 0, {
		message: "an enum parameter must declare a non-empty `values` list",
		path: ["values"],
	});

const KPIProvenanceSchema = z.object({
	source: z.enum(KPI_PROVENANCE_SOURCES),
	discoveredAt: z.string().nullable().optional(),
	certifiedAt: z.string().nullable().optional(),
	sourceTables: z.array(z.string()).optional(),
	confidence: z.number().nullable().optional(),
});

/**
 * The canonical KPI schema: one shape for every KPI file on disk and for every
 * candidate a generator proposes, so the two can never disagree.
 */
export const KPIDefinitionSchema = z.object({
	id: slug,
	domain: slug,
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
	provenance: KPIProvenanceSchema.optional(),
});

/**
 * One domain's identity and responsibility.
 *
 * Public because the domain catalogue is now **generated**, and a generator has to
 * decide whether a proposed entry is a valid domain on every retry round — long
 * before anything is committed. A generator that restated this shape locally would
 * be a second authority on it, which is the one thing this package exists to
 * prevent. Exported for *validation*; nothing outside here writes a domain file,
 * which stays `ConfigLoader.writeDomains`' alone.
 */
export const DomainDefinitionSchema = z.object({
	id: slug,
	name: z.string(),
	description: z.string(),
	responsibility: z.string(),
});

/**
 * The root's global configuration, from `conf.yaml` — the seed the generator is
 * pointed at, not part of the generated layer.
 *
 * Exactly two knobs, and that is a boundary rather than an omission. **The LLM
 * model and the chat language stay in the environment**: `.env` already owns
 * them, so a key here would be a second source of truth for one setting, and two
 * sources of truth for a model is a bill paid twice. There is also no format
 * version, because `CONFIG_FORMAT_VERSION` describes the *layer* and this file is
 * a seed — a version here would be a second format version.
 *
 * `count` is bounded at both ends. The upper bound is not a style choice: one
 * proposal cannot satisfy a hundred domains, and a catalogue shorter than the
 * count leaves fixed subagents with no metrics while still reading as success.
 * The ceiling's cost is stated by the caller, which knows the call budget.
 *
 * The **type** is exported (`ConfDefinition`) because a caller needs to name the seed; the **schema**
 * is exported too, so that a generator can validate a *proposed* seed on every retry round against the
 * same authority `readConf` uses. A locally restated copy of this shape would be a second authority on
 * the root's configuration, which is the one thing this package exists to prevent.
 */
export const ConfDefinitionSchema = z.object({
	domains: z.object({
		count: z.number().int().min(1).max(9),
		names: z.array(z.string().min(1)).optional(),
	}),
});
export type ConfDefinition = z.infer<typeof ConfDefinitionSchema>;
