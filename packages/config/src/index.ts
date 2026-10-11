/**
 * `config` — the metric layer's contract and the reader/writer of its layout.
 *
 * The whole public surface, deliberate and **closed**: the values and types below are all a
 * consumer gets — anything beyond this (the per-KPI read helpers, the SQL validator) is
 * internal, so the layer's shape cannot be depended on piecemeal from outside it.
 *
 * `writeDomains` is a **method** on `ConfigLoader` rather than a function, so it adds to
 * the class's surface and not to the module's. The seventh value is
 * `DomainDefinitionSchema`, which became public when catalogue *generation* arrived: Stage A
 * has to decide whether a proposed entry is a valid domain on every retry round, long before
 * anything is committed, and a locally restated copy of this schema would be a second
 * authority on the domain shape — the exact thing the package exists to prevent. It is
 * exported **read-only in intent**: nothing outside the package writes a domain file.
 *
 * The most recent value is `readConf`: the loader's own module-level reader, exported so an
 * aux process (a CLI spawned separate from the server) reads `conf.yaml` with the SAME
 * authority `getConf()` delegates to — one implementation, one message — without spending a
 * `ConfigLoader` construction, whose per-process count the consumer app owns. The embeddings
 * section's schema, and the `EMBEDDING_PROVIDERS` enum behind it, stay module-local to
 * `kpi.schema.ts`: nothing outside the package enumerates embedding providers or validates a
 * *proposed* conf, so the barrel widens by the read verb only.
 */

export type { WriteResult } from "./config-loader";
export { ConfigLoader, readConf } from "./config-loader";
export type {
	Config,
	ConfDefinition,
	DomainDefinition,
	KPIDefinition,
	KPIParameter,
	KPIProvenance,
	LlmProvider,
	LlmRole,
	OutputFormat,
	ParameterType,
	VisualizationType,
} from "./kpi.schema";
export {
	CONFIG_FORMAT_VERSION,
	DomainDefinitionSchema,
	KPIDefinitionSchema,
	LLM_PROVIDERS,
	LlmRoleSchema,
	OUTPUT_FORMATS,
	PARAMETER_TYPES,
	VISUALIZATION_TYPES,
} from "./kpi.schema";
