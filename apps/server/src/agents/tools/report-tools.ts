/**
 * The `write_report` tool: the first agent-reachable disk write, and the whole
 * S6 write surface in one factory.
 *
 * **A different responsibility, a separate factory** — the context-tools
 * precedent: not an eighth tool inside `kpi-tools.ts`, and the KPI registry
 * (`KPI_TOOL_NAMES`, `makeKpiTools`, the seven-tool pins) stays byte-untouched.
 * The record borrows the surface's machinery: the `KpiTool` shape, the shared
 * `parseToolInput`, and the `errors.ts` relay (`mapToolError` verbatim) — NO
 * new error row: a conf-shaped error is a conf-shaped row already, and a
 * repairable disk failure is environment text the table must not paraphrase.
 *
 * **Traversal is impossible BY CONSTRUCTION, not rejected.** No parameter
 * carries a path: the filename is composed entirely tool-side from
 * `reportClass` + a slug of `title` (NFD-diacritic-stripped, lowercased,
 * `[a-z0-9-]` only, ≤ 64, fallback `reporte`) + a UTC timestamp. A title like
 * `../../.env` therefore flattens into one segment of one flat file inside
 * `reportsDir`. The composition's one defense-in-depth guard asserts the
 * resolved file's parent equals `path.resolve(reportsDir)` before the write.
 *
 * **Never overwrite, never anything but `.md`.** A name the instant already
 * produced is not clobbered — the slug gains `-2`, `-3`, … before the
 * extension until the name is free (timestamped names make collisions
 * reachable only under deliberate repetition; the injected `now` seam is what
 * makes them reachable deterministically in a test). `mkdir -p` on demand
 * (the directory is created at write time, never resolved pre-created); the
 * `content` is written VERBATIM — byte for byte, no rewrite, no trailing
 * addition.
 *
 * **The tool prints nothing.** Its return value IS the absolute path; the
 * orchestrator relays it as its answer. No `console.*` anywhere in this
 * module — channel use would bypass the runtime's one-output contract
 * (`ask()` → the orchestrator's plain text).
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { type KpiTool, parseToolInput } from "./kpi-tools";
import { mapToolError } from "./errors";

/** The report classes the skills tree procedures — the redactor's three SKILL.md bodies. */
export const REPORT_CLASSES = ["ejecutivo", "anomalias", "bajo-demanda"] as const;

/** The slug's hard cap; longer titles truncate (and any trailing separator is re-stripped). */
const SLUG_MAX = 64;
/** The title a slug cannot be built from (all non-ASCII, all separators) falls back to. */
const SLUG_FALLBACK = "reporte";

/**
 * The tool's model-visible input: `.strict()` like every sibling, so an extra
 * key fails rather than dropping silently (S2's tripwire).
 */
export const ReportInputSchema = z
	.object({
		title: z.string().trim().min(1).max(120),
		reportClass: z.enum(REPORT_CLASSES),
		// A whitespace-only "report" is an empty file wearing a name.
		content: z.string().min(1).refine((input) => input.trim().length > 0, {
			message: "content must not be whitespace-only",
		}),
	})
	.strict();
export type ReportInput = z.infer<typeof ReportInputSchema>;

export interface MakeReportToolsOptions {
	/** The clock, injected for determinism; the default is the real instant. */
	now?: () => Date;
}

/**
 * Build the report surface over ONE fixed root: `reportsDir` is the only
 * directory this tool will ever write into, and the tool never observes the
 * skills tree or the metric layer's roots.
 */
export function makeReportTools(
	reportsDir: string,
	opts: MakeReportToolsOptions = {},
): { writeReport: KpiTool<string> } {
	return {
		writeReport: {
			name: "write_report",
			description:
				"Escribe un reporte en Markdown como archivo .md dentro del directorio de reportes y devuelve su " +
				"ruta absoluta. Úsalo UNA vez, con el markdown COMPLETO del reporte.",
			schema: ReportInputSchema,
			invoke: async (raw) => {
				const input = parseToolInput(ReportInputSchema, raw);
				const resolvedDir = resolve(reportsDir);
				// The whole name is tool-composed: no input reaches the path as a segment.
				const name = `${input.reportClass}-${slugify(input.title)}-${stampOf(opts.now?.() ?? new Date())}.md`;
				const target = allocateUnique(resolve(resolvedDir, name));
				if (dirname(target) !== resolvedDir) {
					// Unreachable when the composition above is intact — that is the
					// point of the assert: a composition regression must refuse to
					// write, never write somewhere else.
					throw mapToolError(`composed report name escaped the reports directory: ${target}`);
				}
				try {
					// On demand, exactly here: the resolver "touches nothing".
					mkdirSync(resolvedDir, { recursive: true });
					// Verbatim content: the file IS the markdown the model composed.
					writeFileSync(target, input.content, "utf-8");
				} catch (error) {
					// Repairable disk failures (a file occupying the dir path, a
					// read-only fs) are environment text: relayed VERBATIM, no new row.
					throw mapToolError(error);
				}
				return target;
			},
		},
	};
}

/**
 * The slug half of the filename: NFD-decomposed, diacritic marks stripped,
 * lowercased, everything outside `[a-z0-9]` collapsed into one `-`, ends
 * trimmed, capped at 64 (re-tripping the end-trim the cap may re-create), and
 * a fallback when nothing legal survived — `../`, separators and unicode can
 * never reach a segment boundary, let alone a parent directory.
 */
function slugify(title: string): string {
	const ascii = title.normalize("NFD").replace(/\p{M}/gu, "");
	const slug = ascii
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, SLUG_MAX)
		.replace(/-+$/g, "");
	return slug === "" ? SLUG_FALLBACK : slug;
}

/** `YYYYMMDD'T'HHMMSS'Z'` — UTC, zero-padded, sortable by name. */
function stampOf(now: Date): string {
	return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

/**
 * The never-overwrite policy: an occupied name gains `-2`, `-3`, … before the
 * extension until the name is free. Per-call, not transactional — one process,
 * one agent loop at a time (the card's accepted posture).
 */
function allocateUnique(target: string): string {
	if (!existsSync(target)) {
		return target;
	}
	for (let suffix = 2; ; suffix += 1) {
		const candidate = target.replace(/\.md$/, `-${suffix}.md`);
		if (!existsSync(candidate)) {
			return candidate;
		}
	}
}
