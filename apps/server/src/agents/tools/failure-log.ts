/**
 * The ONE operator-visible tool-failure line: structured, single-line, STDERR.
 *
 * The user cannot see WHEN/WHY a tool fails during a run — model-actionable
 * messages exist (errors.ts), but they only surface at the run's terminal, if
 * at all. This helper emits one `[tool-fail] …` line per failure so an SSE run
 * watched live shows the failing seam as it happens. It is observability run
 * backwards: STDOUT is load-bearing (channel discipline — boot's own log lines
 * also go to STDERR), so `console.error` is the only writer and the ONLY output
 * this module ever makes.
 *
 * Kept deep and small on purpose — NOT a logging framework: one exported
 * function, no level vocabulary, no transports. The `kind` names the seam
 * (`validation` input-parse rejects, `execution` a `status:"error"` tool
 * result, `spec` the plot's render-prop guard, `run` the terminal
 * `run.failed`); identity fields fall back to `-` when a seam cannot know
 * them. Extra hardening: the whole format side is wrapped in try/catch — the
 * log must be impossible to turn into a second failure lane — and details are
 * flattened to one line (control characters escaped) and capped, so a huge
 * payload can never flood the operator channel.
 */

/** The four seams this helper is wired to, and nothing else. */
export type ToolFailureKind = "validation" | "execution" | "spec" | "run";

/** The one line's inputs; every identity field is optional and defaults to `-`. */
export interface ToolFailureLine {
	kind: ToolFailureKind;
	tool?: string;
	callId?: string;
	emitter?: string;
	detail: string;
}

/** The detail cap: long enough to explain, short enough to stay one readable line. */
const DETAIL_CAP = 300;

/** Escape control characters to visible forms; the truncation comes after, so a cap never splits one. */
export function flattenDetail(raw: string, cap = DETAIL_CAP): string {
	const escaped = raw.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
	return escaped.length > cap ? `${escaped.slice(0, cap)}…` : escaped;
}

/**
 * Emit one `[tool-fail]` line to STDERR. Never throws: a logging failure is not
 * permitted to become a second failure lane through the run stream.
 */
export function logToolFailure(line: ToolFailureLine): void {
	try {
		console.error(
			`[tool-fail] ${new Date().toISOString()} kind=${line.kind} tool=${line.tool ?? "-"} ` +
				`call=${line.callId ?? "-"} emitter=${line.emitter ?? "-"} detail=${flattenDetail(line.detail)}`,
		);
	} catch {
		// The line is a courtesy to the operator, never a contract — swallow all.
	}
}
