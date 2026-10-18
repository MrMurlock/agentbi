/**
 * The `write_report` tool: the first agent-reachable disk write, and the whole
 * S6 write surface in one factory.
 *
 * **A different responsibility, a separate factory** — the context-tools
 * precedent: not a member of `kpi-tools.ts`' registry, and the KPI registry
 * (`KPI_TOOL_NAMES`, `makeKpiTools`, the legacy-tool pins) stays byte-untouched.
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
 * (the directory is created at write time, never resolved pre-created).
 *
 * **The plot section is the tool's OWN trailing addition, present only when
 * `plots` is non-empty.** The `content` is written byte-for-byte — and that is
 * the whole verbatim contract: when the input carries plot ids, the tool
 * appends `## Gráficos` + one `![Gráfico](plot:<id>)` line per id, in the
 * order given, composed entirely tool-side — the LLM never writes a link
 * token or a file path. The ids are 16-hex (schema-enforced, so a path cannot
 * escape the plots root) and are validated to exist as `plotsDir/<id>.svg`
 * BEFORE anything is written: any missing id is a mapped error listing all of
 * them, and no report file is composed. Absent or empty `plots` writes the
 * content byte-for-byte exactly as always — no section, no trailing newline.
 *
 * **The tool prints nothing.** Its return is a STRUCTURED PAIR (`{path, web}`,
 * agent-output-01 T2): `path` is the absolute file (operator-side truth), and
 * `web` is the root-relative `/reports/<name>` reference composed tool-side
 * from the ALLOCATED name — the user-facing value, never an LLM-parsed
 * filesystem path. Driven through deepagents, ToolNode stringifies the pair;
 * the report-writer prompt tells the model which field is the answer. No
 * `console.*` anywhere in this module — channel use would bypass the runtime's
 * one-output contract (`ask()` → the orchestrator's plain text).
 */

/** What `write_report` resolves to: the operator path and the composed web reference. */
export interface ReportWriteResult {
	/** The absolute file path that was written — operator logs, not user prose. */
	path: string;
	/** The root-relative reference the web client opens — `/reports/<name>`, extension included. */
	web: string;
}

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { z } from "zod";
import { type KpiTool, parseToolInput } from "./kpi-tools";
import { plotFileName } from "./plot-tools";
import { mapToolError, ToolSurfaceError } from "./errors";

/** The report classes the skills tree procedures — the redactor's three SKILL.md bodies. */
export const REPORT_CLASSES = ["ejecutivo", "anomalias", "bajo-demanda"] as const;

/** The slug's hard cap; longer titles truncate (and any trailing separator is re-stripped). */
const SLUG_MAX = 64;
/** The title a slug cannot be built from (all non-ASCII, all separators) falls back to. */
const SLUG_FALLBACK = "reporte";

/**
 * The plot ids a report may embed: 16-hex (a path segment the regex owns, so
 * `plot:<id>` is also the greppable embedding contract), bounded at 4 per
 * report, and unique — a repeated id would render the same link twice.
 */
const PlotIdSchema = z
	.array(z.string().regex(/^[a-f0-9]{16}$/))
	.max(4)
	.refine((ids) => new Set(ids).size === ids.length, { message: "plots must not repeat ids" });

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
		// The plot ids to embed — absent/empty keeps the verbatim-only write.
		plots: PlotIdSchema.optional(),
	})
	.strict();
export type ReportInput = z.infer<typeof ReportInputSchema>;

export interface MakeReportToolsOptions {
	/**
	 * The resolved plots directory the `plots` ids are validated against
	 * (REQUIRED beside `reportsDir` — both dirs are always resolvable at
	 * composition time). An input without `plots` never touches it.
	 */
	plotsDir: string;
	/** The clock, injected for determinism; the default is the real instant. */
	now?: () => Date;
}

/**
 * The missing-plot row, authored here (the tool's own knowledge): every
 * missing id named, the remedy one read away.
 */
function missingPlotsError(missing: string[]): ToolSurfaceError {
	return new ToolSurfaceError(
		`No plot file exists for id(s): ${missing.join(", ")}. Plot ids come from create_plot's responses; ` +
			"re-render the missing plots and pass only ids whose files exist.",
	);
}

/**
 * Build the report surface over ONE fixed root: `reportsDir` is the only
 * directory this tool will ever write into, and the tool never observes the
 * skills tree or the metric layer's roots.
 */
export function makeReportTools(
	reportsDir: string,
	opts: MakeReportToolsOptions,
): { writeReport: KpiTool<ReportWriteResult> } {
	// Construction-time bug-catchers, per the card: both required dependencies
	// are TS-declared only, so a runtime-absent value is a composition bug —
	// caught HERE naming the missing key, not as a raw TypeError on first invoke.
	if (!reportsDir) {
		throw new Error("makeReportTools requires a reportsDir: write_report has nowhere to write reports");
	}
	if (!opts?.plotsDir) {
		throw new Error("makeReportTools requires a plotsDir: write_report validates the plot ids against it");
	}
	return {
		writeReport: {
			name: "write_report",
			description:
				"Escribe un reporte en Markdown como archivo .md dentro del directorio de reportes y devuelve la " +
				"referencia web del reporte (el campo `web`, formato `/reports/<nombre>`) junto a la ruta del archivo " +
				"(el campo `path`, solo para el operador). Úsalo UNA vez, con el markdown COMPLETO del reporte. Los ids " +
				"de gráficos (de create_plot) van SOLO en el campo `plots`; la sección de gráficos la compone la herramienta.",
			schema: ReportInputSchema,
			invoke: async (raw) => {
				const input = parseToolInput(ReportInputSchema, raw, "write_report");
				const resolvedDir = resolve(reportsDir);

				// Plot validation before ANY write: an id that resolves to no
				// `plotsDir/<id>.svg` is a tool-authored row listing every missing
				// id — the report file is never composed. (The 16-hex schema keeps
				// the resolved path inside the plots root by construction.)
				const plotIds = input.plots ?? [];
				// Same composition the plot tool wrote by (`plotFileName`), so the two
				// surfaces cannot desync on the filename contract.
				const missing = plotIds.filter((id) => !existsSync(resolve(opts.plotsDir, plotFileName(id))));
				if (missing.length > 0) {
					throw missingPlotsError(missing);
				}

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
					// Verbatim content; the plot section (only when `plots` is
					// non-empty) is the tool's own trailing addition — every link
					// composed here, one per id, in the order given.
					const section =
						plotIds.length > 0
							? `\n## Gráficos\n${plotIds.map((id) => `![Gráfico](plot:${id})`).join("\n")}\n`
							: "";
					writeFileSync(target, `${input.content}${section}`, "utf-8");
				} catch (error) {
					// Repairable disk failures (a file occupying the dir path, a
					// read-only fs) are environment text: relayed VERBATIM, no new row.
					throw mapToolError(error);
				}
				// The structured return (T2): the web reference is composed from the
				// ALLOCATED name (collision suffixes included), never from the input.
				return { path: target, web: `/reports/${basename(target)}` };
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
