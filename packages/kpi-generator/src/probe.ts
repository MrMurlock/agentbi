/**
 * Execution validation: the acceptance bar, and the feedback that goes with it.
 *
 * The bar is `SQL executes ∧ rowCount > 0`, and both halves matter.
 * `probeQuery` wraps the KPI's SQL in an outer `COUNT(*)`, so `rowCount` is the
 * number of rows the **KPI's own query** returns — which correctly rejects a
 * `GROUP BY` KPI over an empty window.
 *
 * What it cannot do is catch a filter that matches the wrong *subset*: DuckDB
 * does not validate enum membership on a VARCHAR column, so
 * `status IN ('COMPLETED','DELIVERED')` returns 5,952 rows where the real answer
 * is 5,972 — no error, a plausible number, a wrong KPI. That is a shipped-silently
 * limitation of execution-based validation, recorded rather than papered over. It
 * is the main reason the metric layer keeps value sets in the context: the model
 * can only draw an enum literal from what it was shown.
 */

import type { KPIDefinition } from "config";
import type { DataIntegration } from "data-integration";
import type { DataContext } from "./context";
import { verificationParameters } from "./parameters";

/**
 * Walk the `cause` chain for the engine's own message.
 *
 * `describeQuery` throws `Failed to describe query: <the model's own SQL>` and
 * buries DuckDB's complaint in `cause`. Feeding the wrapper back echoes the
 * model's own SQL at itself; the deepest message is the only part that names a
 * function or a column, and the only part worth spending a retry on.
 */
export function engineCause(error: unknown): string {
	const chain: string[] = [];
	let current: unknown = error;
	for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
		const message = current instanceof Error ? current.message : String(current);
		if (!chain.includes(message)) {
			chain.push(message);
		}
		current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : undefined;
	}
	const deepest = chain[chain.length - 1] ?? "unknown engine error";
	const chosen = deepest.startsWith("Failed to describe query:") ? (chain[0] ?? deepest) : deepest;
	return chosen.replace(/\s+/g, " ").slice(0, 300);
}

export type ProbeVerdict = "accepted" | "sql-error" | "no-rows";

export interface ProbeOutcome {
	verdict: ProbeVerdict;
	/** The engine's message, deepest cause first. Empty for `no-rows`. */
	detail: string;
	rowCount: number;
	bound: Record<string, unknown>;
}

export async function probeCandidate(
	data: DataIntegration,
	kpi: Pick<KPIDefinition, "sqlQuery">,
	context: Pick<DataContext, "statistics">,
): Promise<ProbeOutcome> {
	const bound = verificationParameters(kpi, context);
	try {
		const result = await data.probeQuery(kpi.sqlQuery, bound);
		if (result.rowCount > 0) {
			return { verdict: "accepted", detail: `rowCount=${result.rowCount}`, rowCount: result.rowCount, bound };
		}
		return {
			verdict: "no-rows",
			detail: `returns no rows for ${JSON.stringify(bound)}`,
			rowCount: 0,
			bound,
		};
	} catch (error) {
		return { verdict: "sql-error", detail: engineCause(error), rowCount: 0, bound };
	}
}
