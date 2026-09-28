/**
 * `config` — the metric layer's contract and the reader/writer of its layout.
 *
 * The whole public surface, deliberately: six values and ten types. Anything a
 * consumer needs beyond this — the per-file schemas, the SQL validator, the
 * read helpers — is internal, so the layer's shape cannot be depended on
 * piecemeal from outside it.
 *
 * The six values are unchanged by `writeDomains`, which is a **method** on
 * `ConfigLoader` rather than a function, so it adds to the class's surface and
 * not to the module's. The tenth type is `ConfDefinition`, the shape of the
 * root's `conf.yaml`; the schema behind it stays private, like every other
 * per-file schema here.
 */

export type { WriteResult } from "./config-loader";
export { ConfigLoader } from "./config-loader";
export type {
	Config,
	ConfDefinition,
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
