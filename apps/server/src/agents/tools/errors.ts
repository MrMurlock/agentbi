/**
 * The canonical repairable-string table for the KPI tool surface.
 *
 * Every tool failure is a message an agent can act on without reading source:
 * this module owns those strings, and nothing outside it composes one. Two
 * shapes exist:
 *
 * - **Tool-authored rows** — the tool's own knowledge (KPI ids, declared
 *   parameter bags, catalog ids) fills them in before anything is relayed.
 * - **Relayed rows** — the facade already produced a repairable message
 *   (unknown column in a filter, sample size, order-by outside aggregate); the
 *   mapper passes it VERBATIM, with no enrichment the kernel would then have to
 *   keep in sync with.
 *
 * The `only` rule for engine-layer facts: a message never claims a column type
 * the kernel never computed (`requireFields` checks column *existence* only),
 * and a DuckDB binder message is relayed exactly as the engine wrote it — with,
 * at most, a minimal pre-hint the tool itself is entitled to (it saw the input).
 */

import { UnknownReferenceError } from "data-integration";

/** A tool failure the surface itself authored or classified. The message is the contract. */
export class ToolSurfaceError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "ToolSurfaceError";
	}
}

/** A ToolInput that failed the KPI's declared parameter bag (or a tool input schema). */
export class ToolInputParsingError extends ToolSurfaceError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = "ToolInputParsingError";
	}
}

/** `No KPI '<id>'. Available: call list_kpis.` */
export function unknownKpiError(id: string): ToolSurfaceError {
	return new ToolSurfaceError(`No KPI '${id}'. Available: call list_kpis.`);
}

/** One entry of a KPI's declared parameter bag, as the expectation message reads them. */
function parameterBagEntry(parameters: {
	name: string;
	type: string;
	required?: boolean;
	default?: unknown;
}): string {
	const qualifier = parameters.required === true ? "required" : "optional";
	const defaultValue = parameters.default === undefined ? "" : `, default: ${JSON.stringify(parameters.default)}`;
	return `${parameters.name}: ${parameters.type} (${qualifier}${defaultValue})`;
}

/**
 * `KPI '<id>' expects: <name: type (required|optional[, default]) …>. Supplied keys: <…>.`
 *
 * The table's missing/typo row: the whole expected bag and whatever was supplied,
 * so one read repairs either error mode. Nothing supplied means no Supplied-keys
 * clause — the expectation is already everything the caller needs.
 */
export function kpiExpectationError(
	id: string,
	declared: { name: string; type: string; required?: boolean; default?: unknown }[] | undefined,
	suppliedKeys: string[],
): ToolInputParsingError {
	if (declared === undefined || declared.length === 0) {
		const keys = suppliedKeys.length > 0 ? ` Supplied keys: ${suppliedKeys.join(", ")}.` : "";
		return new ToolInputParsingError(`KPI '${id}' declares no parameters.${keys}`);
	}
	const bag = declared.map(parameterBagEntry).join(", ");
	const keys = suppliedKeys.length > 0 ? ` Supplied keys: ${suppliedKeys.join(", ")}.` : "";
	return new ToolInputParsingError(`KPI '${id}' expects: ${bag}.${keys}`);
}

/** `Parameter '<p>' must be one of: <declared values>.` */
export function enumParameterError(parameter: string, values: readonly string[]): ToolInputParsingError {
	return new ToolInputParsingError(`Parameter '${parameter}' must be one of: ${values.join(", ")}.`);
}

/** `Reference '<id>' is gone. Re-run get_kpi (deterministic id when the DB is unchanged).` */
export function unknownReferenceError(id: string): ToolSurfaceError {
	return new ToolSurfaceError(
		`Reference '${id}' is gone. Re-run get_kpi (deterministic id when the DB is unchanged).`,
	);
}

/** `No base reference(s) '<ids>' in the catalog. Available tables: <…>.` */
export function unknownTablesError(requested: string[], available: string[]): ToolSurfaceError {
	return new ToolSurfaceError(
		`No base reference(s) '${requested.join("', '")}' in the catalog. Available tables: ` +
			`${available.length > 0 ? available.join(", ") : "(none ingested)."}`,
	);
}

/**
 * The company-context search tool's not-imported row — the keyed mapping of BOTH
 * engines' `Unknown collection "<collection>"` facade rejection. The wording is
 * the table's canonical string: it names the operator command and the sequencing
 * caveat, and nothing about the vector engine behind it. The parameter is the
 * collection the caller keyed on; the row stays collection-agnostic because the
 * app has exactly one document collection, and naming the internal name to a
 * subagent is not repairable information.
 */
export function contextUnavailableError(collection: string): ToolSurfaceError {
	return new ToolSurfaceError(
		"Company context is not imported. Ask the operator to run: bun run db:docs:import " +
			"(stop the server first — DuckDB is single-writer).",
	);
}

/** The aggregate pre-hint — the one thing the tool adds to a star aggregate failure, with NO type claim. */
const STAR_AGGREGATION_HINT =
	"count('*') counts every row of the input; sum/avg/min/max/stddev over '*' are not defined — " +
	"name a concrete column for them.";

/**
 * The deepest message inside an error's cause chain, or the error's own.
 *
 * The facade wraps engine failures with its own context (…), and the package's
 * contract is that the *engine's* binder message is what an operator reads. So a
 * wrapping error whose cause carries a different message relays the cause
 * verbatim; a self-repairable facade message (no cause, or a cause whose text it
 * already includes) relays as written.
 */
function relayMessage(error: unknown): string {
	let current: unknown = error;
	let deepest = error instanceof Error ? error.message : String(error);
	for (let depth = 0; depth < 8; depth += 1) {
		const cause = (current as { cause?: unknown }).cause;
		if (!(cause instanceof Error)) {
			break;
		}
		current = cause;
		if (cause.message !== undefined && cause.message.length > 0) {
			deepest = cause.message;
		}
	}
	return deepest;
}

/**
 * The `.catch`-shaped mapper: one place that turns anything a tool call can
 * throw into the tool surface's own error with the table's message in it.
 *
 * Tool-authored errors pass through untouched. A facade `UnknownReferenceError`
 * becomes the gone-reference row. Everything else is relayed — wrapper-stripped
 * for engine failures, verbatim for self-repairable facade messages — because
 * the kernel already wrote repairable text for its own validation failures and
 * the tool must not paraphrase what it did not compute.
 */
export function mapToolError(error: unknown): ToolSurfaceError {
	if (error instanceof ToolSurfaceError) {
		return error;
	}
	if (error instanceof UnknownReferenceError) {
		return unknownReferenceError(extractUnknownReferenceId(error.message));
	}
	return new ToolSurfaceError(relayMessage(error), { cause: error });
}

/** The id inside the facade's `Unknown reference "<id>"` message, or the raw id spelling. */
function extractUnknownReferenceId(message: string): string {
	const match = /Unknown reference "(.+)"/.exec(message);
	return match === null ? message : (match[1] as string);
}

/** A star-aggregation failure, relayed verbatim plus the tool's minimal pre-hint. */
export function starAggregationError(error: unknown): ToolSurfaceError {
	return new ToolSurfaceError(`${STAR_AGGREGATION_HINT} ${relayMessage(error)}`, { cause: error });
}

/**
 * Run one tool call under the error table: every rejection leaves through
 * `mapToolError`, so tests and agents see the canonical rows and nothing else.
 */
export async function withToolError<T>(call: () => Promise<T>): Promise<T> {
	return call().catch((reason: unknown) => {
		throw mapToolError(reason);
	});
}
