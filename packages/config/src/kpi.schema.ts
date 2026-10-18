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
export const CONFIG_FORMAT_VERSION = "1.1.0";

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
 * The LLM providers a role may be routed to. The metric layer's own generator
 * reads only the first of them; the other two exist so a future agent slice can
 * re-route a role with one conf edit rather than a schema change.
 */
export const LLM_PROVIDERS = ["zen", "google", "ollama"] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

/**
 * The embedding providers an embeddings section may name.
 *
 * Deliberately **not** `LLM_PROVIDERS`: provider that can route a chat role is
 * not yet a provider this app can build an embedding transport for, so the
 * allowed set is smaller, and a conf naming an unhere-capable provider rejects
 * at read time — a typo cannot dress up as "unconfigured" and slip into the
 * 86 MB default the chroma client would otherwise serve. When a second
 * transport lands, one entry here and one builder branch is the whole change.
 */
export const EMBEDDING_PROVIDERS = ["ollama"] as const;
export type EmbeddingProvider = (typeof EMBEDDING_PROVIDERS)[number];

/**
 * One role's model identity: where the model lives and what it is called.
 *
 * Model identity is deliberately **the only thing that name carries**. The API
 * key stays in the environment — a key inside a tracked-or-seeded config file
 * would be a secret in a place configuration management looks at — so a valid
 * role names a provider this package never contacts.
 */
export const LlmRoleSchema = z.object({
	provider: z.enum(LLM_PROVIDERS),
	model: z.string().min(1),
	/**
	 * OPTIONAL: an upper bound (integer > 0) on the model's completion tokens —
	 * a generation-bounding knob, not a behavior switch. Absent means the
	 * provider's own default applies, exactly like today; present, the agent
	 * layer threads it into the provider options (per-transport spelling:
	 * `maxTokens` on ChatOpenAI/zen, `maxOutputTokens` on ChatGoogle,
	 * `numPredict` on ChatOllama).
	 */
	maxTokens: z.number().int().gt(0).optional(),
});
export type LlmRole = z.infer<typeof LlmRoleSchema>;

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
 * The root's global configuration, from `conf.yaml` — what boot and the roles
 * the process serves are pointed at, not part of the generated layer.
 *
 * The seed knob is `domains.count`, bounded at both ends. The upper bound is not
 * a style choice: one proposal cannot satisfy a hundred domains, and a catalogue
 * shorter than the count leaves fixed subagents with no metrics while still
 * reading as success. The ceiling's cost is stated by the caller, which knows
 * the call budget.
 *
 * **`llm` is REQUIRED, and it is fail-loud at read time rather than defaulted.**
 * Every role the process may speak with is declared here — orchestrator,
 * subagents, kpiGenerator, reportWriter — and a conf naming three roles is a
 * typo wearing a fourth's clothes, so a missing role is rejected exactly like a
 * missing section. **The file itself stays optional**: `getConf()` on a root
 * without `conf.yaml` returns `null`, and the *caller* reads that as a missing
 * configuration; the schema is never reached for a file that does not exist. The
 * keys stay in the environment, as before — this section names models, not
 * credentials.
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
	llm: z
		.object({
			orchestrator: LlmRoleSchema,
			subagents: LlmRoleSchema,
			/** zen only: the generator has one transport (packages/kpi-generator/src/llm.ts). */
			kpiGenerator: LlmRoleSchema,
			/** Consumed by the redactor subagent's spec (src/agents/redactor.ts) — S6 built it and its eager model read. */
			reportWriter: LlmRoleSchema,
		})
		.refine((llm) => llm.kpiGenerator.provider === "zen", {
			message:
				'llm.kpiGenerator.provider must be "zen": the generator has one transport (packages/kpi-generator/src/llm.ts)',
		}),
	/**
	 * OPTIONAL, whole key optional: an embeddings section is an **opt-in** to
	 * ollama-serving the RAG primitives. Absent means the chroma client's own
	 * default embedding function applies — that fallback is a fact of the data
	 * layer, not a default this schema fills in, and a required section here
	 * would force the ~86 MB ONNX download on every fresh clone that omitted it
	 * for good reason. Identity only, exactly like `llm:` above: the host is
	 * infrastructure, not configuration.
	 */
	embeddings: z
		.object({
			provider: z.enum(EMBEDDING_PROVIDERS),
			model: z.string().min(1),
		})
		.optional(),
	/**
	 * OPTIONAL whole key — where the agent layer's `write_report` tool delivers
	 * the `.md` reports it writes. Absent means the resolver's derived default
	 * applies (`<base>/reports`, `apps/server/src/resolve-paths.ts` — the app's
	 * one statement of where things are); present, the `path` REPLACES it: an
	 * absolute value verbatim, a relative one against the process cwd — the
	 * taken-verbatim contract every operator-given path keeps (the composition
	 * lives in the app, `src/reports-dir.ts`, which is also the only reader).
	 * Identity only, like `llm:` above: this names a location, never a permission.
	 */
	reports: z
		.object({
			path: z.string().min(1),
		})
		.optional(),
	/**
	 * OPTIONAL whole key — where the `create_plot` tool writes the SVG
	 * renders it composes (the frontend's future integration point). Absent
	 * means the resolver's derived default applies (`<base>/plots`,
	 * `apps/server/src/resolve-paths.ts` — the app's one statement of where
	 * things are); present, the `path` REPLACES it: an absolute value
	 * verbatim, a relative one against the process cwd — the taken-verbatim
	 * contract every operator-given path keeps (the composition lives in the
	 * app, `src/plots-dir.ts`, mirroring `src/reports-dir.ts`). Identity
	 * only, like `reports:` above: this names a location, never a permission.
	 */
	plots: z
		.object({
			path: z.string().min(1),
		})
		.optional(),
	/**
	 * OPTIONAL whole key — the run-visibility card's runtime knobs. `slowTimeoutSec`
	 * is the stall window the server's run watchdog scans against (60 s cadence,
	 * default 300 s composed by the server's caller when the section is absent):
	 * progress silent longer than this flips the run's status to the NON-terminal
	 * `slow`. Identity/config only — the timers, statuses and frames live in the
	 * server's `run-registry.ts` / `run-watchdog.ts`.
	 */
	run: z
		.object({
			slowTimeoutSec: z.number().int().min(1),
		})
		.optional(),
});
export type ConfDefinition = z.infer<typeof ConfDefinitionSchema>;
