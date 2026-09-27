/**
 * `config` — the metric layer's contract and the reader/writer of its layout.
 *
 * The whole public surface, deliberately: six values and nine types. Anything a
 * consumer needs beyond this — the per-file schemas, the SQL validator, the
 * read helpers — is internal, so the layer's shape cannot be depended on
 * piecemeal from outside it.
 */

export type { WriteResult } from "./config-loader";
export { ConfigLoader } from "./config-loader";
export type {
	Config,
	DomainDefinition,
	KPIDefinition,
	KPIParameter,
	KPIProvenance,
	OutputFormat,
	ParameterType,
	VisualizationType,
} from "./kpi.schema";
export {
	CONFIG_FORMAT_VERSION,
	KPIDefinitionSchema,
	OUTPUT_FORMATS,
	PARAMETER_TYPES,
	VISUALIZATION_TYPES,
} from "./kpi.schema";
