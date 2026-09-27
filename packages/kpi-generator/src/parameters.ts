/**
 * Verification parameters: what to bind to a KPI's placeholders when probing it.
 *
 * **This is most of the acceptance bar, not a detail of it.** An early pilot run
 * bound every date parameter to `2024-01-01` while the operational data spans
 * 2025-01-01 to 2026-08-19, so every date-filtered KPI received a zero-width
 * window before the data and was rejected for a reason that had nothing to do
 * with the model: round-1 survival read **19%** where the same prompt and model
 * with data-driven binding read 70-97%. A gate that binds guessed values
 * measures its own stub, and the number still looks real.
 *
 * So every placeholder is bound from the **referenced column's own observed
 * statistics**, and a date is bound by the **operator it is compared with** rather
 * than by its position in the `parameters` array — the same rule twice, because
 * both mistakes produce the same artefact: a binding that reads as a model failure.
 */

import type { FieldStatistics } from "data-integration";
import type { KPIDefinition } from "config";
import type { DataContext } from "./context";

type ContextStatistics = Pick<DataContext, "statistics">;

/**
 * Which end of the data's window a date placeholder should be bound to.
 *
 * The operator decides it, because `>= :a AND <= :b` and `<= :a AND >= :b` are
 * the same window written in a different order, and the binder used to decide by
 * declaration position instead — so the reversed form received `from` = the
 * window's end and `to` = its start, an empty interval that the engine accepts
 * and returns nothing for. That KPI was then rejected `no-rows` with a reason
 * naming the *model's* SQL, which is precisely the signature of a binding
 * artefact reading as model failure.
 *
 * `point` is a comparison with no range in it (`=`, `LIKE`): one value the data
 * actually holds. `undefined` is a placeholder this cannot read a comparison
 * for, and it is bound like a `point` — a guess that is executable, rather than
 * a position in an invented pair.
 */
type Role = "start" | "end" | "point" | "between-start" | "between-end" | "in-member";

interface PlaceholderUse {
	/** The column the placeholder is compared against, when one is readable. */
	column: string | undefined;
	role: Role | undefined;
	/**
	 * Which element of an `IN` list this placeholder is, 0-based. Present only for
	 * that role, and it is what makes N placeholders receive N *different* observed
	 * values rather than N copies of the first.
	 */
	memberIndex?: number;
}

function roleOf(operator: string | undefined): Role | undefined {
	switch (operator?.toUpperCase()) {
		case ">":
		case ">=":
			return "start";
		case "<":
		case "<=":
			return "end";
		case "=":
		case "<>":
		case "!=":
		case "LIKE":
			return "point";
		default:
			// `IN` is deliberately absent, and the comment says why: it used to sit
			// here as a branch that looked handled and was not. The comparison it needs
			// is `col IN (:a, :b)`, whose parenthesised list no operator-adjacent
			// expression can match, so every element fell through to the `"x"`
			// fallback. It is read whole in `inList` now, which is the only place that
			// handles it — one place, and it works.
			return undefined;
	}
}

/**
 * Reduce a cast to the expression it wraps, before any comparison is read.
 *
 * Without this the matcher reads the *type name* as the column: the dialect note
 * tells the model to write `CAST(col AS TIMESTAMP) >= :start`, and the identifier
 * immediately left of the operator is `TIMESTAMP`. Making that form match by
 * allowing a closing parenthesis before the operator is the right instinct and the
 * wrong lever — it made the note's own SQL resolve to a column called `TIMESTAMP`.
 * A date hid the fault, because `dateBinding` uses the global window and never
 * reads the column, so the note's date form passed for a different reason than it
 * appeared to. Every non-date form behind a cast was wrong.
 *
 * Stripping first is what makes the column identifiable. `TRY_CAST`/`SAFE_CAST`
 * and the `::` form are included because DuckDB accepts all three and a model that
 * has read one will use another. Repeated to a fixed depth, since a nested cast
 * resolves from the inside out.
 */
function stripCasts(sqlQuery: string): string {
	let out = sqlQuery;
	for (let pass = 0; pass < 4; pass += 1) {
		const next = out
			.replace(
				/\b(?:TRY_|SAFE_)?CAST\s*\(\s*([A-Za-z_][A-Za-z0-9_.]*)\s+AS\s+[A-Za-z_][A-Za-z0-9_]*(?:\s*\([^)]*\))?\s*\)/gi,
				"$1",
			)
			.replace(/([A-Za-z_][A-Za-z0-9_.]*)\s*::\s*[A-Za-z_][A-Za-z0-9_]*(?:\s*\([^)]*\))?/g, "$1");
		if (next === out) {
			return out;
		}
		out = next;
	}
	return out;
}

/** Maps each declared parameter to the column *and the comparison* it appears in. */
function bindPlaceholders(sqlQuery: string): Map<string, PlaceholderUse> {
	const bindings = new Map<string, PlaceholderUse>();
	// Casts are reduced first, so a comparison's left operand is a bare identifier
	// and the column is read from the data rather than from the cast's type name.
	// What is still unmatched — a parenthesised expression, an arithmetic operand —
	// falls through to the honest "no readable comparison" path rather than
	// matching something that is not a column. `IN` is not in this expression: its
	// parenthesised list is read whole, below.
	const castless = stripCasts(sqlQuery);
	const comparison =
		/([A-Za-z_][A-Za-z0-9_.]*)\s*(<>|!=|>=|<=|=|>|<|\bLIKE\b)\s*:([A-Za-z_][A-Za-z0-9_]*)/gi;
	for (const match of castless.matchAll(comparison)) {
		const [, column, operator, parameter] = match;
		if (column !== undefined && parameter !== undefined && !bindings.has(parameter)) {
			bindings.set(parameter, { column, role: roleOf(operator) });
		}
	}
	// `BETWEEN :from AND :to` has no operator beside either placeholder, so it is
	// read as SQL defines it: the first operand is the lower bound. Reading the
	// order here rather than by declaration position is what makes the pair immune
	// to the order the model declared it in.
	//
	// The compared column sits to the *left* of `BETWEEN`, so it is captured here
	// rather than left undefined. Leaving it undefined was correct only for dates,
	// which `dateBinding` maps onto the window regardless; every other type fell
	// through to a constant, and a numeric `BETWEEN` became `BETWEEN 1 AND 1` — a
	// degenerate range that can return a row by accident and a `no-rows` rejection
	// that blames the model's SQL for the binder's constant.
	const between = /([A-Za-z_][A-Za-z0-9_]*)\s*\)*\s*\bBETWEEN\s+:([A-Za-z_][A-Za-z0-9_]*)\s+AND\s+:([A-Za-z_][A-Za-z0-9_]*)/gi;
	for (const match of castless.matchAll(between)) {
		const [, column, lower, upper] = match;
		if (lower !== undefined && !bindings.has(lower)) {
			bindings.set(lower, { column, role: "between-start" });
		}
		if (upper !== undefined && !bindings.has(upper)) {
			bindings.set(upper, { column, role: "between-end" });
		}
	}
	// `col IN (:a, :b)` — the parenthesised list. The comparison above requires the
	// placeholder to follow its operator directly, so without this the form matched
	// nothing at all, every element fell through to the `"x"` fallback, and the
	// engine returned no rows for a value that is not in the column. Each element is
	// given its own index, because they are distinct placeholders that must receive
	// *distinct* observed values: N copies of one literal is a set with one member,
	// which is a different query from the one the model wrote.
	const inList = /([A-Za-z_][A-Za-z0-9_]*)\s*\)*\s*\bIN\s*\(([^)]*)\)/gi;
	for (const match of castless.matchAll(inList)) {
		const [, column, list] = match;
		if (column === undefined || list === undefined) {
			continue;
		}
		const placeholders = [...list.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((found) => found[1]);
		placeholders.forEach((parameter, index) => {
			if (parameter !== undefined && !bindings.has(parameter)) {
				bindings.set(parameter, { column, role: "in-member", memberIndex: index });
			}
		});
	}
	return bindings;
}

function allColumns(context: ContextStatistics): Map<string, FieldStatistics> {
	const columns = new Map<string, FieldStatistics>();
	for (const stats of Object.values(context.statistics)) {
		for (const [name, entry] of Object.entries(stats)) {
			columns.set(name.toLowerCase(), entry);
		}
	}
	return columns;
}

function lookup(column: string | undefined, columns: Map<string, FieldStatistics>): FieldStatistics | undefined {
	return column === undefined ? undefined : columns.get(column.toLowerCase());
}

function scalarText(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function dateText(value: unknown): string | undefined {
	if (value instanceof Date) {
		return value.toISOString().slice(0, 10);
	}
	if (typeof value !== "string") {
		return undefined;
	}
	return /^(\d{4}-\d{2}-\d{2})/.exec(value)?.[1];
}

/** The widest date window the described data actually contains. */
export function dateWindow(context: ContextStatistics): [string, string] {
	let min: string | undefined;
	let max: string | undefined;
	for (const stats of Object.values(context.statistics)) {
		for (const entry of Object.values(stats)) {
			const low = dateText(entry.min);
			const high = dateText(entry.max);
			if (low !== undefined && (min === undefined || low < min)) {
				min = low;
			}
			if (high !== undefined && (max === undefined || high > max)) {
				max = high;
			}
		}
	}
	return [min ?? "1970-01-01", max ?? "2999-12-31"];
}

/**
 * Bind a date placeholder to one end of the data's own window, chosen by the
 * comparison it appears in — never by where it sits in the `parameters` array.
 */
function dateBinding(
	use: PlaceholderUse | undefined,
	window: readonly [string, string],
	stats: FieldStatistics | undefined,
): string {
	switch (use?.role) {
		case "start":
		case "between-start":
			return window[0];
		case "end":
		case "between-end":
			return window[1];
		default:
			// A `point`, or a placeholder in no readable comparison. A single value
			// the referenced column is observed to hold is executable where an
			// invented pair is not: the old alternation could hand the *second* of
			// two such placeholders the window's end, which is a window that ends
			// before it begins, and a `no-rows` rejection blaming the model's SQL.
			return dateText(stats?.min) ?? window[0];
	}
}

/**
 * A value the binder will not invent.
 *
 * A range or a set is a *claim about which values matter*. Binding a range's two
 * ends to one constant, or a set's N elements to N copies of a single value, keeps
 * the query executable while quietly answering a different question — and a query
 * that returns rows is *accepted*, so the wrong answer ships silently. The
 * alternatives were both worse: a degenerate `BETWEEN 1 AND 1` returns a row by
 * accident on a small fixture and blames the model's SQL on a large one, and an
 * `IN` bound to the column's observed extremes is a broad filter standing in for a
 * narrow one.
 *
 * So the binder says it could not read what it needed. The value is a string, so
 * it cannot collide with a number, and the `no-rows` reason prints it verbatim, so
 * the rejection is visibly the binder's rather than the model's.
 */
function unreadable(column: string | undefined): string {
	return `<unreadable: ${column ?? "no column"}>`;
}

/** One `IN` element, from the column's own observed value set. */
function inMemberBinding(
	use: PlaceholderUse,
	stats: FieldStatistics | undefined,
): string {
	const index = use.memberIndex ?? 0;
	const values = stats?.values;
	// A value set is the column's whole observed vocabulary for a low-cardinality
	// column, which is exactly the kind `IN` is written against. Distinct elements
	// get distinct values: N copies of one value is a set of one member, and a
	// different query from the one the model wrote.
	if (values !== undefined && values.length > index) {
		return values[index] ?? unreadable(use.column);
	}
	return unreadable(use.column);
}

/**
 * Bind a value to every declared parameter, from the data.
 *
 * A `values` list is the model's own declaration of what the column holds, so its
 * first entry is used as-is — that is what has kept `enum-values` rejections at
 * zero across every pilot run. A date becomes one end of the data's own window, a
 * number the referenced column's own statistic, and any other type a value the
 * column actually holds.
 */
export function verificationParameters(
	kpi: Pick<KPIDefinition, "sqlQuery" | "parameters">,
	context: ContextStatistics,
): Record<string, unknown> {
	const columns = allColumns(context);
	const window = dateWindow(context);
	const bindings = bindPlaceholders(kpi.sqlQuery);

	const parameters: Record<string, unknown> = {};
	for (const parameter of kpi.parameters ?? []) {
		const use = bindings.get(parameter.name);
		const stats = lookup(use?.column, columns);
		if (parameter.values !== undefined && parameter.values.length > 0) {
			parameters[parameter.name] = parameter.values[0];
			continue;
		}
		// A range and a set are answered before the declared type, because what they
		// need is a *span* or a *set* of values and a single statistic cannot supply
		// either: the declared type says how the model will use the parameter, not
		// what the column holds.
		if (use?.role === "in-member") {
			parameters[parameter.name] = inMemberBinding(use, stats);
			continue;
		}
		if (use?.role === "between-start" || use?.role === "between-end") {
			// The column's own observed endpoints, in the order SQL defines. A date
			// still resolves to the window (see `dateBinding`); every other type takes
			// the column's min or max, which is a range the data actually contains.
			if (parameter.type === "date" || parameter.type === "dateRange") {
				parameters[parameter.name] = dateBinding(use, window, stats);
				continue;
			}
			const endpoint = use.role === "between-start" ? stats?.min : stats?.max;
			parameters[parameter.name] =
				endpoint === undefined || endpoint === null ? unreadable(use.column) : endpoint;
			continue;
		}
		switch (parameter.type) {
			case "date":
			case "dateRange": {
				parameters[parameter.name] = dateBinding(use, window, stats);
				break;
			}
			case "number": {
				parameters[parameter.name] = stats?.mean === undefined ? 1 : Math.round(stats.mean);
				break;
			}
			case "boolean": {
				parameters[parameter.name] = true;
				break;
			}
			default: {
				const observed = stats?.values?.[0] ?? scalarText(stats?.min);
				parameters[parameter.name] = observed ?? "x";
			}
		}
	}
	return parameters;
}
