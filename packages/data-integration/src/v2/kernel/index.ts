export * from "./types";
export * from "./errors";
export * from "./ports";
export * from "./parsers";
// The sanctioned surface extension (S2): the named→positional binder and the
// SELECT guard. Both are component-level operations the package's own probe
// path already exercises; exporting them gives the app one binder instead of a
// diverging copy, and gives the app's native-SQL seam its guard. The rest of
// sql.ts's internal helpers (quoteIdentifier, formatLiteral, inlineCount,
// inlineParameters) stay unexported.
export { assertSelectStatement, bindNamedParameters, type BoundNamedParameters } from "./sql";
export { DataIntegration, type DataIntegrationOptions } from "./facade";
