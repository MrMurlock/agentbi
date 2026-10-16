/**
 * The two scripted series the phase-1 mock api plays on `sendPrompt`, authored
 * ONCE here as pure data: the success script walks the whole pinned run
 * vocabulary (NO actual llm/tool/network — every event is authored prose), the
 * failed script is the run.failed terminal. Exactly ONE terminal ends each
 * series; the vocabulary test in `run-scripts.test.ts` pins that per the card.
 *
 * Events are drafted WITHOUT the per-run envelope fields (`runId` / `seq` /
 * `threadId`) — `stampRunScript` applies them at play time, the same way the
 * server's translator assigns `seq` in emit order, so 1-based strictly
 * increasing numbering is true by construction rather than by transcription.
 */

import type { RunEvent, RunEventFields } from "../types.js";

/** The plan tag every subagent round carries: the session's domain agent. */
export const MOCK_DOMAIN = "ventas";

/** The plot id the success script's `run.done` answer embeds — 16 hex, the create_plot contract shape. */
export const MOCK_SUCCESS_PLOT_ID = "9f8e7d6c5b4a3210";

/** The `plot:<id>` token the mocking answer carries; the phase-2 pipeline renders it inline. */
export const MOCK_ANSWER_PLOT_TOKEN = `plot:${MOCK_SUCCESS_PLOT_ID}`;

/** The subagent round's name in both scripts: the domain agent spelled `domain-<id>`. */
const MOCK_SUBAGENT_NAME = `domain-${MOCK_DOMAIN}`;

/**
 * The discriminating payload of each `RunEvent` member minus the per-run
 * envelope (`runId`/`seq`/`threadId`), so the scripts below author only what
 * varies and the stamps stay in one place.
 */
type RunEventDecors = {
	[K in RunEvent["type"]]: Omit<Extract<RunEvent, { type: K }>, "runId" | "seq" | "threadId">;
};

type RunEventDecor = RunEventDecors[RunEvent["type"]];

/** The per-run envelope the stamp applies verbatim to every drafted event. */
export interface RunScriptContext {
	runId: string;
	threadId: string;
}

/**
 * One scripted assistant turn: the mock streams its deltas one call at a time
 * (each `message.delta` submits a fragment), grouped under a single
 * `messageId` — reasoning first, as the card's interleaved requirement reads.
 */
const DELTA_MESSAGE_ID = "mock-message-1";

const SUCCESS_SCRIPT_DECORS: readonly RunEventDecor[] = [
	{ type: "run.start" },
	{ type: "reasoning.delta", messageId: DELTA_MESSAGE_ID, text: "La consulta pide ventas por región; necesito el KPI y su desglose regional." },
	{ type: "message.delta", messageId: DELTA_MESSAGE_ID, text: "Te armo el análisis de ventas por región. Primero leo el KPI y las regiones disponibles." },
	{ type: "tool.start", callId: "mock-call-1", name: "get_kpi", emitter: "root", input: { kpiId: "ventas-total", params: {} } },
	{ type: "tool.end", callId: "mock-call-1", emitter: "root", status: "ok", output: { rows: 4 } },
	{ type: "subagent.start", name: MOCK_SUBAGENT_NAME },
	{ type: "tool.start", callId: "mock-call-2", name: "read_reference", emitter: MOCK_SUBAGENT_NAME, input: { reference: "ventas", limit: 5 } },
	{ type: "tool.end", callId: "mock-call-2", emitter: MOCK_SUBAGENT_NAME, status: "ok", output: { rows: 5 } },
	{ type: "subagent.end", name: MOCK_SUBAGENT_NAME, status: "ok" },
	{ type: "message.delta", messageId: DELTA_MESSAGE_ID, text: "Con los datos en mano, genero el gráfico comparativo y quiero el detalle por sucursal." },
	// The SECOND delegation to the SAME subagent name — the repeat-dispatch
	// dedup case the card pins end-to-end: two rows, each resolved by its own
	// end, in one strictly-increasing series.
	{ type: "subagent.start", name: MOCK_SUBAGENT_NAME },
	{ type: "tool.start", callId: "mock-call-4", name: "read_reference", emitter: MOCK_SUBAGENT_NAME, input: { reference: "ventas", limit: 3 } },
	{ type: "tool.end", callId: "mock-call-4", emitter: MOCK_SUBAGENT_NAME, status: "ok", output: { rows: 3 } },
	{ type: "subagent.end", name: MOCK_SUBAGENT_NAME, status: "ok" },
	{ type: "message.delta", messageId: DELTA_MESSAGE_ID, text: "Con esto cierro: genero el gráfico comparativo y el resumen." },
	{ type: "tool.start", callId: "mock-call-3", name: "create_plot", emitter: "root", input: { title: "Ventas por región" } },
	{ type: "tool.end", callId: "mock-call-3", emitter: "root", status: "ok", output: { plotId: MOCK_SUCCESS_PLOT_ID } },
	{ type: "run.done", answer: `Aquí está el análisis de ventas por región:\n\nEl gráfico siguiente compara los totales por región: ${MOCK_ANSWER_PLOT_TOKEN}.\n\nEl total del periodo crece 12% contra el trimestre anterior, y la Región Metropolitana explica más de la mitad del crecimiento.` },
];

/**
 * The failed script: one terminal, `run.failed`, after a short preamble — the
 * mock plays it on the session's second (and any even) ask.
 */
const FAILED_SCRIPT_DECORS: readonly RunEventDecor[] = [
	{ type: "run.start" },
	{ type: "reasoning.delta", messageId: DELTA_MESSAGE_ID, text: "Antes de responder necesito consultar la base; armo la llamada." },
	{ type: "message.delta", messageId: DELTA_MESSAGE_ID, text: "Buscando los datos en la referencia…" },
	{ type: "tool.start", callId: "mock-call-1", name: "get_kpi", emitter: "root", input: { kpiId: "ventas-total", params: {} } },
	{ type: "tool.end", callId: "mock-call-1", emitter: "root", status: "error", output: { error: "referencia no disponible" } },
	{ type: "run.failed", error: "La consulta a la referencia de ventas falló; reintentá la consulta en unos minutos." },
];

/** The script the mock plays on an ask; the api picks per session (first ask → success, second → failed). */
export type MockRunScript = "success" | "failed";

/** The drafted payloads of one script, keyed by its plan name. */
const SCRIPT_DECORS: Record<MockRunScript, readonly RunEventDecor[]> = {
	success: SUCCESS_SCRIPT_DECORS,
	failed: FAILED_SCRIPT_DECORS,
};

/**
 * Expose the drafted play to the mock api WITHOUT the envelope: the caller
 * provides `runId`/`threadId` and the sequence is stamped here — index order
 * IS emit order, so `seq` is strictly 1-based and increasing by construction.
 */
export function stampRunScript(script: MockRunScript, ctx: RunScriptContext): RunEvent[] {
	return SCRIPT_DECORS[script].map((decor, index) => stampDecor(decor, index, ctx));
}

/** One exhaustive construction site: the picky spelling run-events.ts's `RunEventDraft` exists for. */
function stampDecor(decor: RunEventDecor, index: number, ctx: RunScriptContext): RunEvent {
	const envelope: RunEventFields = { runId: ctx.runId, seq: index + 1, threadId: ctx.threadId };
	switch (decor.type) {
		case "run.start":
			return { ...envelope, ...decor };
		case "message.delta":
			return { ...envelope, ...decor };
		case "reasoning.delta":
			return { ...envelope, ...decor };
		case "tool.start":
			return { ...envelope, ...decor };
		case "tool.end":
			return { ...envelope, ...decor };
		case "subagent.start":
			return { ...envelope, ...decor };
		case "subagent.end":
			return { ...envelope, ...decor };
		case "run.done":
			return { ...envelope, ...decor };
		case "run.failed":
			return { ...envelope, ...decor };
		default: {
			const unreachable: never = decor;
			throw unreachable;
		}
	}
}
