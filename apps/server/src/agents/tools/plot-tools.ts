/**
 * The `create_plot` tool: the render seam (Vega-Lite spec → SVG) as a KpiTool
 * record, NOT a member of `kpi-tools.ts`' registry — the report-tools
 * precedent: a different responsibility, a separate factory, the KPI registry
 * byte-untouched. The record borrows the surface's machinery (the `KpiTool`
 * shape, `parseToolInput`, `withToolError`) and the errors.ts relay; a Vega
 * rejection relays verbatim (the compiler's own message names the failing
 * spec property — the table must not paraphrase what it did not compute).
 *
 * **Numbers never leave the data layer into the LLM, and the render never
 * uses the LLM.** The tool reads the reference's rows through the injected
 * getter and INJECTS them into `spec.data` — so the subagent authors only the
 * visual grammar (mark + encoding; the `/analysis/plotting/` skill teaches
 * it). A spec that arrives carrying its own data anywhere is the transcription
 * hazard the tool exists to prevent: the final spec must carry EXACTLY ONE
 * data source — the top-level `spec.data = { values: rows }` the tool wrote.
 * The tool's own top-level data block is overwritten (the tool owns data) and
 * its subtree is therefore never examined; every OTHER `data`/`datasets` key at
 * any depth (a layer, a unit, a facet child, an array element — a fabricated
 * dataset by name, an inline value array, or a URL) and any `url` string
 * anywhere is REJECTED before the render ever runs — no file, no partial render,
 * one mapped error naming the offending path. The scan runs on the INPUT spec
 * only: the injected rows are the tool's own values and may legitimately carry
 * any column name, `url` included.
 *
 * **The cap contract**: the getter is called with `limit = cap + 1` and the
 * returned TOTAL `rowCount` is checked — above 5,000 is a mapped error naming
 * the cap and the remedy (aggregate/filter via `filter_reference` / `aggregate_reference` into a
 * derived reference and plot that), never a silent truncation. An empty
 * reference is its own row: there is nothing to plot.
 *
 * **Content-addressed ids, no sidecar.** The id is sha256 over the final
 * (data-injected) spec + rows, first 16 hex — the same input maps to the same
 * file, so re-rendering dedupes by construction and `plot:<id>` tokens (slice
 * 3) resolve without any index. The optional `title` joins the spec AFTER the
 * id is derived, so a title choice never moves the id across renders of the
 * same chart. One `.svg` per plot; `mkdir -p` on demand and a report-tools-style
 * dirname assert are the only filesystem ceremony.
 *
 * **The tool prints nothing** — channel use would bypass the runtime's
 * one-output contract. No `console.*` anywhere in this module besides the
 * sanctioned `[tool-fail]` STDERR line (failure-log.ts) on the render-prop
 * guard: STDERR is the narration channel, never the run's answer.
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import * as vega from "vega";
import * as vegaLite from "vega-lite";
import { z } from "zod";
import { type KpiTool, parseToolInput } from "./kpi-tools";
import { ToolSurfaceError, withToolError } from "./errors";
import { logToolFailure } from "./failure-log";

/**
 * Engine note: `vega-lite@6.5.0` declares `engines: { node: ">=22" }`. This
 * render path is verified working under Bun 1.3 in this repo — Bun ignores the
 * engines field — so the gate is a documented fact, not a blocker.
 */

/** The plot row cap, per the card: charts need the full series; above it, aggregate first. */
const PLOT_ROW_CAP = 5000;

/**
 * The tool's model-visible input: `.strict()` on the outer bag like every
 * sibling — and `spec` a LOOSE two-arg `z.record(z.string(), z.unknown())`,
 * never `.strict()` and never an enumerated chart shape: the converted
 * (OpenAPI-3.0) schema must stay permissive or the conversion would fail at
 * boot for every domain subagent at once, and Vega-Lite's own compiler is the
 * real spec validator at call time.
 */
export const CreatePlotInputSchema = z
	.object({
		referenceId: z.string().min(1),
		title: z.string().max(120).optional(),
		spec: z.record(z.string(), z.unknown()),
	})
	.strict();
export type CreatePlotInput = z.infer<typeof CreatePlotInputSchema>;

/** `create_plot`'s payload: the content-addressed id and the absolute file path. */
export interface PlotResult {
	id: string;
	path: string;
}

/**
 * The ONE `<id>.svg` composition, exported so `report-tools`' plots-dir lookups
 * compose the same name the plot tool wrote — the filename contract has a
 * single author, and a desync here would name plots no report can find.
 */
export function plotFileName(id: string): string {
	return `${id}.svg`;
}

/** The data-layer read the tool consumes: rows and the reference's TOTAL row count. */
export type PlotRowsGetter = (
	referenceId: string,
	limit: number,
) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>;

/** The render seam, injected so the offline suites render nothing; defaults to the real Vega pipeline. */
export type PlotRenderer = (spec: Record<string, unknown>) => Promise<string>;

/**
 * The top-level properties that make a Vega-Lite spec render at all (the first
 * compile-time failure production observed: `{data, encoding, title}` with no
 * `mark` — the compiler answered with a giant dump for something the model
 * could fix in one line). A spec carrying NONE of these is refused HERE, before
 * the render, and the model must fix its spec — a default `mark` is never
 * auto-injected, because the tool would then publish a chart the model never
 * chose.
 */
const RENDER_PROPS = ["mark", "layer", "facet", "hconcat", "vconcat", "concat", "repeat"] as const;

/**
 * The missing-render-property row: what is required, the per-clause alternatives,
 * and what the spec actually carried — everything the model needs, nothing else.
 */
function specWithoutRenderPropError(spec: Record<string, unknown>): ToolSurfaceError {
	const keys = Object.keys(spec);
	const rendered = keys.length > 0 ? keys.join(", ") : "(none)";
	return new ToolSurfaceError(
		`The plot spec has no render property: add a top-level "mark" (or one of ` +
			`layer, facet, concat, hconcat, vconcat, repeat) so Vega-Lite has something to draw. ` +
			`Received top-level keys: ${rendered}.`,
	);
}

/** Does the spec carry at least one first-class render property? */
function hasRenderProp(spec: Record<string, unknown>): boolean {
	return RENDER_PROPS.some((prop) => prop in spec);
}

/**
 * The real render: Vega-Lite compile → vega parse → View (`renderer: "none"`,
 * the server-side SVG path — no canvas, no native deps) → `toSVG()`. Vega-Lite's
 * compiler is the spec validator: its own rejection is the invalid-spec row.
 */
export async function compileSpecToSvg(spec: Record<string, unknown>): Promise<string> {
	const compiled = vegaLite.compile(spec as unknown as vegaLite.TopLevelSpec).spec;
	const view = new vega.View(vega.parse(compiled), { renderer: "none" });
	try {
		return await view.toSVG();
	} finally {
		view.finalize();
	}
}

/**
 * The cap row, authored here (the tool's own knowledge): the cap, the
 * why-in-one-clause, and the actionable remedy.
 */
function overCapError(referenceId: string, rowCount: number): ToolSurfaceError {
	return new ToolSurfaceError(
		`Reference '${referenceId}' has ${rowCount} rows, above the plot cap of ${PLOT_ROW_CAP}. ` +
			"Do not plot the raw series: aggregate or filter it via filter_reference / aggregate_reference into a " +
			"smaller derived reference and plot that.",
	);
}

/**
 * The data-ownership walk, run on the input spec BEFORE the render: after
 * injection the final spec must carry exactly ONE data source — the top-level
 * `data = { values: rows }` the tool wrote. Any `data` or `datasets` key at any
 * OTHER depth (a layer, a unit, a facet child, an array element) is a smuggled
 * source — a fabricated dataset referenced by name, an inline value array, or a
 * URL the render would fetch (local or remote: SSRF) — and any `url` string
 * anywhere is a fetch-by-construction. Each is rejected here, before Vega ever
 * compiles, as one mapped ToolSurfaceError naming the offending path.
 *
 * Arrays (Vega-Lite's `layer`/`concat`/`facet.spec` children) and nested objects
 * are walked fully; the walk is read-only and terminates (specs arrive from one
 * JSON parse, so they are acyclic).
 */
function assertNoSmuggledEntry(key: string, value: unknown, at: string): void {
	if (key === "data" || key === "datasets") {
		throw new ToolSurfaceError(
			`El spec no puede llevar su propia fuente de datos ('${at}.${key}'): create_plot inyecta los datos ` +
				"de la referencia. Quita ese bloque y deja que la herramienta los aporte — no definas " +
				"bloques 'data' ni 'datasets' en ninguna parte del spec.",
		);
	}
	if (key === "url" && typeof value === "string") {
		throw new ToolSurfaceError(
			`El spec no puede declarar 'url' ('${at}.${key}'): create_plot solo grafica los datos inyectados de ` +
				"la referencia, nunca una URL externa o un archivo local.",
		);
	}
	assertNoSmuggledDataSource(value, `${at}.${key}`);
}

/** The value-walker: recursion into arrays and objects (entry by entry); scalars and nulls are inert. */
function assertNoSmuggledDataSource(spec: unknown, at: string): void {
	if (Array.isArray(spec)) {
		for (let i = 0; i < spec.length; i += 1) {
			assertNoSmuggledDataSource(spec[i], `${at}[${i}]`);
		}
		return;
	}
	if (spec === null || typeof spec !== "object") {
		return;
	}
	for (const [key, value] of Object.entries(spec)) {
		assertNoSmuggledEntry(key, value, at);
	}
}

/**
 * Build the plot surface over ONE fixed root and ONE injected row source —
 * the S2 injection shape mirrored (the caller adapts `dataLayer.read` here,
 * not inside the tool). `render` is the test seam; production threads the
 * default.
 */
export function makePlotTools(deps: {
	plotsDir: string;
	getRows: PlotRowsGetter;
	render?: PlotRenderer;
}): { createPlot: KpiTool<PlotResult> } {
	// Construction-time bug-catchers, per the card: both keys are TS-required,
	// so a runtime-absent value is a composition bug — caught HERE naming the
	// key, not as a raw TypeError on first invoke.
	if (!deps.plotsDir) {
		throw new Error("makePlotTools requires a plotsDir: create_plot has nowhere to write its SVGs");
	}
	if (!deps.getRows) {
		throw new Error("makePlotTools requires a getRows row getter: the render reads the reference's rows through it");
	}
	const render: PlotRenderer = deps.render ?? compileSpecToSvg;
	return {
		createPlot: {
			name: "create_plot",
			description:
				"Grafica una referencia de datos existente como diagrama SVG (gráfico de barras, líneas, " +
				"dispersión, etc.) y devuelve su id y ruta; el eje de datos lo inyecta la herramienta, " +
				"tu solo defines la gramática visual. Usa la habilidad /analysis/plotting/ para construir el spec.",
			schema: CreatePlotInputSchema,
			invoke: async (raw) =>
				withToolError(async () => {
					const input: CreatePlotInput = parseToolInput(CreatePlotInputSchema, raw, "create_plot");

					// The render-prop guard runs FIRST, before any engine read: a spec
					// Vega-Lite cannot compile needs the crisp row above and a spec log,
					// never the compiler's giant dump.
					if (!hasRenderProp(input.spec)) {
						const error = specWithoutRenderPropError(input.spec);
						logToolFailure({
							kind: "spec",
							tool: "create_plot",
							detail: `${error.message} spec preview: ${JSON.stringify(input.spec).slice(0, 300)}`,
						});
						throw error;
					}

					// cap + 1, checked against the returned TOTAL rowCount — read-limit
					// and cap answer different questions (rows-in vs rows-there-are).
					const read = await deps.getRows(input.referenceId, PLOT_ROW_CAP + 1);
					if (read.rowCount > PLOT_ROW_CAP) {
						throw overCapError(input.referenceId, read.rowCount);
					}
					if (read.rows.length === 0) {
						throw new ToolSurfaceError(
							`Reference '${input.referenceId}' has no rows; nothing to plot.`,
						);
					}

					const spec = input.spec;
					if ("data" in spec) {
						const data = spec.data;
						// The tool owns data: the top-level object form is overwritten
						// with the injected rows (its subtree is discarded, never
						// rendered); anything self-describing that data — a URL string
						// or an inline value array — is a rejection, because it is
						// exactly the rows-into-the-LLM transcription the tool prevents.
						if (data === null || typeof data !== "object" || Array.isArray(data)) {
							throw new ToolSurfaceError(
								"spec.data must not carry its own rows or URL: pass NO data property and let " +
									"create_plot inject the reference's rows inline.",
							);
						}
					}

					// One data source, everywhere else: walk the spec (the ONLY key the
					// walk skips is `data` at the top level — the tool overwrites it
					// wholesale, so its subtree is never examined) and reject every
					// smuggled `data`/`datasets`/`url` BEFORE the render.
					for (const [key, value] of Object.entries(spec)) {
						if (key === "data") {
							continue;
						}
						assertNoSmuggledEntry(key, value, "spec");
					}

					// The tool owns data AND the hash: the id is derived from the
					// data-injected spec BEFORE the optional title joins it, so a
					// title choice never moves the id (same chart → same id → same file).
					const dataSpec: Record<string, unknown> = { ...spec, data: { values: read.rows } };
					const id = createHash("sha256")
						.update(JSON.stringify({ spec: dataSpec, rows: read.rows }))
						.digest("hex")
						.slice(0, 16);

					// The spec the renderer sees: the tool's data plus, when given, the
					// title as the chart's rendered title — the value the skill promises.
					const finalSpec: Record<string, unknown> =
						input.title === undefined ? dataSpec : { ...dataSpec, title: input.title };
					const svg = await render(finalSpec);

					const resolvedDir = resolve(deps.plotsDir);
					const target = resolve(resolvedDir, plotFileName(id));
					if (dirname(target) !== resolvedDir) {
						// Unreachable while the composition above is intact — the
						// assert's point: a regression must refuse to write, never
						// write somewhere else.
						throw new ToolSurfaceError(`composed plot path escaped the plots directory: ${target}`);
					}
					mkdirSync(resolvedDir, { recursive: true });
					writeFileSync(target, svg, "utf-8");
					return { id, path: target };
				}),
		},
	};
}
