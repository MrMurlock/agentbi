/**
 * The phase-1 look/feel data: every honest shape the views will render while
 * the real API is absent. Zero network, zero server imports — byte-shaped to
 * what the phase-2 client will fetch, so the swap exercises nothing new.
 *
 * Blatently synthetic, freely deterministic: fixed UUID-shaped session ids
 * (they stand for past client mints), a hand-drawn fixture SVG per plot id,
 * and report names composed strictly over the server's filename grammar
 * (`ejecutivo|anomalias|bajo-demanda`-`<slug>`-`<stamp>[-N]`.md) so the
 * phase-3 name parse will be observable against something real.
 */

import type { ReportSummary, SessionSummary, ThreadMessage } from "../types.js";
import { MOCK_ANSWER_PLOT_TOKEN, MOCK_SUCCESS_PLOT_ID } from "./run-scripts.js";

/** A second fixture plot id — the reports fixture embeds it alongside the chat one. */
export const MOCK_REPORT_PLOT_ID = "0123456789abcdef";

/** The ids `getPlotAsset` serves, each with its baked-in SVG text. */
export const MOCK_PLOT_IDS = [MOCK_SUCCESS_PLOT_ID, MOCK_REPORT_PLOT_ID];

/** A minimal but honest SVG body: the kind of text `GET /api/plots/:id.svg` returns (`image/svg+xml`). */
function fixturePlotSvg(id: string, label: string, barValues: number[]): string {
	const total = barValues.reduce((sum, value) => sum + value, 0);
	const bars = barValues
		.map((value, index) => {
			const height = Math.max(4, Math.round((value / total) * 120));
			const x = 24 + index * 72;
			const y = 140 - height;
			return (
				`<rect x="${x}" y="${y}" width="48" height="${height}" rx="4" fill="currentColor" opacity="${0.55 + 0.45 * (index + 1) / barValues.length}"/>` +
				`<text x="${x + 24}" y="158" font-size="9" text-anchor="middle" fill="currentColor">${String.fromCharCode(65 + index)}</text>`
			);
		})
		.join("");
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 220 170" width="100%" role="img" aria-label="${label}" ` +
		`style="color: var(--foreground, #333);">` +
		`<title>${label} (plot:${id})</title>` +
		`<text x="110" y="14" font-size="10" text-anchor="middle" fill="currentColor">${label}</text>` +
		`<line x1="16" y1="140" x2="204" y2="140" stroke="currentColor" stroke-opacity="0.25"/>` +
		bars +
		`</svg>`
	);
}

/** The plot assets behind both fixtures: id → SVG text, exactly what the seam's `getPlotAsset` resolves. */
export const MOCK_PLOT_ASSETS: Record<string, string> = {
	[MOCK_SUCCESS_PLOT_ID]: fixturePlotSvg(MOCK_SUCCESS_PLOT_ID, "Ventas por región", [64, 48, 88, 40]),
	[MOCK_REPORT_PLOT_ID]: fixturePlotSvg(MOCK_REPORT_PLOT_ID, "Itinerancia del plan", [40, 70, 24, 92]),
};

/**
 * The two seeded threads, defined BEFORE the summary rows: the server sets
 * `lastMessage` to the run's `run.done` answer — the LAST AI turn
 * (apps/server/src/server/routes/runs.ts touches `target.lastMessage =
 * event.answer` after the frame) — so each summary row's `lastMessage` is
 * DERIVED from its thread's last AI content and cannot drift (fold-in 2).
 * The AI turn embeds the same `plot:<id>` token the run scripts answer with,
 * so a selected thread and a scripted run exercise the same rendering path.
 */
const CARTERA_SESSION_ID = "3f0d1e6a-2b54-4c8e-9f21-7a55d3c41b02";
const VENTAS_SESSION_ID = "b2a7c4d9-1e30-4f5a-8b62-c09f615a7e44";

const CARTERA_THREAD: ThreadMessage[] = [
	{ role: "user", content: "arma el reporte de cartera al día" },
	{ role: "ai", content: `El consolidado de cartera está listo; la franja 0-30 días concentra 46% del saldo: ${MOCK_ANSWER_PLOT_TOKEN}\n\nEl análisis completo quedó archivado por clase ejecutivo, con el detalle de vencimientos por zona.` },
];

const VENTAS_THREAD: ThreadMessage[] = [
	{ role: "user", content: "¿Cómo se movieron las ventas por región este trimestre?" },
	{
		role: "ai",
		content: "Consulto los KPI de ventas…",
		toolCalls: [
			{ id: "mock-hist-call-1", name: "get_kpi", args: { kpiId: "ventas-total", params: {} } },
			{ id: "mock-hist-call-2", name: "task", args: { description: "analiza ventas por región" } },
		],
	},
	// The result row paired with the FIRST call; the second call stays
	// unpaired on purpose — a plain-used row, the honest reopened view.
	{ role: "tool", toolCallId: "mock-hist-call-1", toolName: "get_kpi", status: "ok", content: '{"rows":4}' },
	{
		role: "ai",
		content: `El comparativo por región muestra el metropolitano a la cabeza y nórdica al alza: ${MOCK_ANSWER_PLOT_TOKEN}\n\nEl incremento del trimestre es 12% contra el anterior, con el interior plan orientando el desvío.`,
	},
];

/** The content a summary row's `lastMessage` carries: the thread's last AI turn — the `run.done` answer the server set there. */
function lastAiContent(thread: ThreadMessage[]): string {
	const last = thread[thread.length - 1];
	return last?.role === "ai" ? last.content : "";
}

/**
 * Seeded sessions, newest first (the list order the server answers by creation
 * desc). Both rows are POST-RUN state — titled rows stand for past runs, per
 * the card's honesty invariant; the untitled init state is the empty composer
 * before any run, never a fabricated untitled row. `lastMessage` agrees with
 * the thread's own last AI turn by construction, not by transcription.
 */
export const MOCK_SEED_SESSIONS: SessionSummary[] = [
	{
		id: CARTERA_SESSION_ID,
		title: "Seguimiento de cartera Q3",
		lastMessage: lastAiContent(CARTERA_THREAD),
	},
	{
		id: VENTAS_SESSION_ID,
		title: "Ventas por región",
		lastMessage: lastAiContent(VENTAS_THREAD),
	},
];

/** The mock's thread read-back per seeded session, keyed by id — the two threads the summary rows above are derived from. */
export const MOCK_SEED_THREADS: Record<string, ThreadMessage[]> = {
	[VENTAS_SESSION_ID]: VENTAS_THREAD,
	[CARTERA_SESSION_ID]: CARTERA_THREAD,
};

/**
 * The report filenames, spelled strictly over the server's grammar; mtime is
 * ISO, size is the UTF-8 byte length of the real markdown below. The two
 * `-N` collision names follow `allocateUnique`'s placement exactly (the
 * suffix rides AFTER the stamp, before `.md`) — the phase-3 grammar parse
 * must bisect them as class/slug/stamp/suffix, not as slug content.
 */
export const MOCK_REPORT_NAMES = [
	"ejecutivo-cartera-vencimientos-semana-20260928T102411Z.md",
	"bajo-demanda-categoria-licor-mezcal-por-region-20260925T182054Z.md",
	"anomalias-inventario-tiendas-metropolitana-20260920T033156Z-3.md",
	"ejecutivo-caja-dia-20260918T083031Z-2.md",
];

/** The reports' read-back content. `## Gráficos` embeds tokens the phase-3 drawer must render, never raw HTML. */
export const MOCK_REPORT_MARKDOWNS: Record<string, string> = {
	"ejecutivo-cartera-vencimientos-semana-20260928T102411Z.md": `# Resumen ejecutivo Cartera Vencimientos Semana

## Totales

El saldo de cartera del periodo cierra en **S/ 154.3 mil**, con 34% más
antelación que la semana previa. La franja 0-30 días concentra 46% del saldo
siguiente al cierre del día 12, y el riesgo de doble titularidad baja 3
puntos.

## Gráficos

![Gráfico](plot:${MOCK_REPORT_PLOT_ID})
`,
	"bajo-demanda-categoria-licor-mezcal-por-region-20260925T182054Z.md": `# Bajo demanda de licor por región

## Proyección

El gráfico compara la proyección de licor contra la demanda real del
periodo, con el noroeste (-12%) como la región donde la brecha es más ancha.

## Gráficos

![Gráfico](plot:${MOCK_SUCCESS_PLOT_ID})
`,
	"anomalias-inventario-tiendas-metropolitana-20260920T033156Z-3.md": `# Anomalías de inventario en tiendas metropolitanas

Este es el tercer intento de nombre para la misma clase de corte: dos
colisiones previas dejaron el sufijo -3 sobre la marca de tiempo.

El corte detecta dos desviaciones sobre inventario: las ejecutorias de la
zona 3 acumulan 17 unidades de rezago en cinta alimenticia, y la reasignación
de planograma dejó el stock del índice 3214 en negativo.


`,
	"ejecutivo-caja-dia-20260918T083031Z-2.md": `# Caja del día

Reporte generado tras un conflicto de nombre: la primera caja del día ya
existe (sin sufijo), así que la herramienta añadió el sufijo de colisión
-2 sobre la marca de tiempo.

La segunda caja reporta 302 tickets en efectivo y 118 con datáfono.
`,
};

/** Summary rows computed over the real fixture markdown, so `size` and `mtime` tell the truth about the bytes. */
export const MOCK_REPORTS: ReportSummary[] = MOCK_REPORT_NAMES.map((name, index) => ({
	name,
	size: new TextEncoder().encode(MOCK_REPORT_MARKDOWNS[name] ?? "").length,
	// Fixed instants: hour-stamped, oldest-last — the list shows the newest first by sorting.
	mtime: `2026-09-2${8 - index * 2}T10:24:11.000Z`,
}));
