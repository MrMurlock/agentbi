/**
 * The chat state module's stream tests, exactly what the card pins the state
 * composition through: event-collapse of a run — tool and subagent rounds
 * surface as per-event ActivityRows in strict arrival order (tools resolved
 * in place by `callId`, subagents FIFO-resolving the oldest unresolved
 * same-name row), `run.done` lands the FULL answer in one frame (the delta
 * frames are gone from the envelope), `run.failed` shows its visible error
 * state, and the terminal-less stream-death path resolves every
 * still-running claim to `interrupted`.
 *
 * Fold-ins (slice 5): the init-state rejection path rides here too — the
 * state level handles composition, and the composer (a component) handles the
 * draft restore off this same rejection; a state test of `send` in the init
 * state IS the honest seam, at the boundary the two layers already share.
 *
 * Harness notes:
 * - bun runs this suite without the svelte compiler — the `$state` stub below
 *   turns the rune into a plain value holder, installed BEFORE the rune
 *   module loads; reactivity compiles in only under vite, the LOGIC is pinned
 *   here.
 * - the deep per-event asserts ride a gate-driven fake whose stream is the
 *   REAL stamped vocabulary (`stampRunScript` — the same objects the mock
 *   emits and a phase-2 client will receive), with the titling happening
 *   BEFORE the stream exists — the server's awaited order (runs.ts:151-158);
 * - consumption offline against the ACTUAL mock api closes the loop
 *   end-to-end (the mock's honest pacing costs those two suites a few
 *   seconds).
 * - Two hand-written fakes (never `lib/api/mock` imports) hold the cases the
 *   happy-path mock refuses to fake BY DESIGN: the terminal-less stream
 *   death, and the OVERLAPPING same-name dispatches — the mock's rounds are
 *   strictly sequential (round 1's end precedes round 2's start), so no
 *   mock-script ordering can distinguish FIFO from LIFO end-resolution.
 */

import { describe, expect, test } from "bun:test";
import { createMockApi, MockNotFoundError } from "../api/mock/mock-api.js";
import {
	MOCK_ANSWER_PLOT_TOKEN,
	MOCK_DOMAIN,
	MOCK_SUCCESS_PLOT_ID,
	stampRunScript,
	type MockRunScript,
} from "../api/mock/run-scripts.js";
import type { RunEvent, AgentBIApi } from "../api/types.js";
import type { ActivityRow, ChatTurn, SubagentActivityRow, ToolActivityRow } from "./chat.svelte.js";
import type { TokenStorage } from "./auth.svelte.js";

(globalThis as Record<string, unknown>).$state ??= <T,>(value: T): T => value;

const { createChatState } = await import("./chat.svelte.js");
const { createAuthState, TOKEN_STORAGE_KEY } = await import("./auth.svelte.js");

/* ————— the gate-driven fake: the stamped vocabulary, stepped by the test ————— */

interface Steps {
	/** Releases the stream's next event (the generator awaits one gate before each yield). */
	next(): void;
	/** True once every event of the script has been released. */
	drained(): boolean;
}

function fakeApi(script: MockRunScript): { api: AgentBIApi; steps: Steps } {
	const rows: { id: string; title: string | null; lastMessage: string | null }[] = [];
	const gates: Array<() => void> = [];

	const api: AgentBIApi = {
		async listSessions() {
			return rows.map((row) => ({ ...row }));
		},
		async createSession(id) {
			if (rows.some((row) => row.id === id)) throw new Error(`Session '${id}' already exists.`);
			const row = { id, title: null, lastMessage: null };
			rows.unshift(row);
			return { ...row };
		},
		async getThread() {
			return [];
		},
		async getReports() {
			return [];
		},
		async getReport() {
			return "";
		},
		async getPlotAsset() {
			return "<svg/>";
		},
		async runState() {
			throw new MockNotFoundError("run", "none");
		},
		async runEvents() {
			throw new Error("no reattach scripted");
		},
		async sendPrompt(id, prompt) {
			const row = rows.find((candidate) => candidate.id === id);
			if (!row) throw new Error(`No session '${id}'.`);
			// The titling BEFORE the stream exists — the server's awaited order (runs.ts:151-158).
			row.title ??= prompt.slice(0, 24) || "Consulta";
			const play = stampRunScript(script, { runId: `fake-run-${script}`, threadId: id });
			// One gate per event: the test rehydrates the state module's view
			// step by step, before each next event is released.
			const gate = (): Promise<void> => new Promise((resolve) => gates.push(resolve));
			const iterator = (async function* () {
				for (const event of play) {
					await gate();
					yield event;
				}
			})();
			return iterator;
		},
	};

	return {
		api,
		steps: {
			next(): void {
				gates.shift()?.();
			},
			drained(): boolean {
				return gates.length === 0;
			},
		},
	};
}

/** Drain the microtask chain (the send flow's promises all resolve immediately; the generator hops run within one macrotask). */
function settle(ms = 8): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Per-event rows assertions over the in-flight turn. */
function rowsOf(turn: ChatTurn): ActivityRow[] {
	return turn.activity;
}

function toolRow(turn: ChatTurn, callId: string): ToolActivityRow | undefined {
	return rowsOf(turn).find(
		(candidate): candidate is ToolActivityRow => candidate.kind === "tool" && candidate.key === callId,
	);
}

function subagentRows(turn: ChatTurn): SubagentActivityRow[] {
	return rowsOf(turn).filter(
		(candidate): candidate is SubagentActivityRow => candidate.kind === "subagent",
	);
}

describe("chat state · event collapse of the success vocabulary, gate by gate", () => {
	test("4 tool rounds resolved by callId, output snapshots ride the rows, BOTH same-name subagent rows resolved FIFO, arrival order intact", async () => {
		const fake = fakeApi("success");
		const chat = createChatState(fake.api);
		const pending = chat.send("primer run");
		await settle();

		const inFlight = (): ChatTurn => chat.turns[1]!;

		// Before ANY event: the in-flight turn exists, the title side effect is
		// already in the list (titling precedes the stream), no rows yet and NO
		// prose (the answer only lands at run.done — no delta frames exist).
		expect(chat.turns.length).toBe(2);
		expect(chat.turns[0]?.role).toBe("user");
		expect(inFlight().status).toBe("streaming");
		expect(inFlight().content).toBe("");
		expect(inFlight().activity).toEqual([]);
		expect(chat.streaming).toBe(true);
		expect(chat.sessions[0]?.title).toBe("primer run");

		fake.steps.next(); // run.start
		await settle();
		expect(inFlight().status).toBe("streaming");
		expect(inFlight().activity).toEqual([]);
		expect(inFlight().content).toBe("");

		fake.steps.next(); // tool.start get_kpi (root)
		await settle();
		expect(inFlight().activity).toHaveLength(1);
		const getKpi = toolRow(inFlight(), "mock-call-1");
		expect(getKpi?.kind).toBe("tool");
		expect(getKpi?.name).toBe("get_kpi");
		expect(getKpi?.emitter).toBe("root");
		expect(getKpi?.status).toBe("running");
		// The input rides as the compacted one-liner straight from the envelope.
		expect(getKpi?.input).toBe(JSON.stringify({ kpiId: "ventas-total", params: {} }));

		fake.steps.next(); // tool.end ok → tool.end carries NO name; the callId resolves the row IN PLACE
		await settle();
		expect(inFlight().activity).toHaveLength(1); // no duplicate row
		expect(toolRow(inFlight(), "mock-call-1")?.status).toBe("ok");
		// The output rides as the pretty-printed preview straight from the envelope.
		expect(toolRow(inFlight(), "mock-call-1")?.output).toBe(JSON.stringify({ rows: 4 }, null, 2));

		fake.steps.next(); // subagent.start domain-ventas (round 1)
		await settle();
		expect(inFlight().activity).toHaveLength(2);
		const [subagentOne] = subagentRows(inFlight());
		expect(subagentOne?.name).toBe(`domain-${MOCK_DOMAIN}`);
		expect(subagentOne?.status).toBe("running");
		expect(subagentOne?.key).toBe(1); // client-minted arrival identity, monotonic from 1

		fake.steps.next(); // tool.start read_reference (domain emitter)
		await settle();
		expect(inFlight().activity).toHaveLength(3);
		const readRef = toolRow(inFlight(), "mock-call-2");
		expect(readRef?.name).toBe("read_reference");
		expect(readRef?.emitter).toBe(`domain-${MOCK_DOMAIN}`);
		expect(readRef?.status).toBe("running");

		fake.steps.next(); // tool.end ok
		await settle();
		expect(toolRow(inFlight(), "mock-call-2")?.status).toBe("ok");

		fake.steps.next(); // subagent.end → FIFO resolves the OLDEST unresolved same-name row (round 1's)
		await settle();
		expect(inFlight().activity).toHaveLength(3);
		expect(subagentRows(inFlight())[0]?.status).toBe("ok");
		expect(subagentRows(inFlight())[1]?.name).toBeUndefined();

		fake.steps.next(); // subagent.start domain-ventas (round 2 — the SAME name again, before the plot round)
		await settle();
		expect(inFlight().activity).toHaveLength(4);
		const [firstSub, secondSub] = subagentRows(inFlight());
		expect(firstSub?.name).toBe(`domain-${MOCK_DOMAIN}`);
		expect(secondSub?.name).toBe(`domain-${MOCK_DOMAIN}`);
		expect(secondSub?.status).toBe("running");
		expect(secondSub?.key).toBe(2); // a DISTINCT arrival identity — name-keyed rows would collide

		fake.steps.next(); // tool.start read_reference (domain emitter, mock-call-4)
		await settle();
		expect(inFlight().activity).toHaveLength(5);
		expect(toolRow(inFlight(), "mock-call-4")?.status).toBe("running");

		fake.steps.next(); // tool.end ok
		await settle();
		expect(toolRow(inFlight(), "mock-call-4")?.status).toBe("ok");

		fake.steps.next(); // subagent.end (round 2) → FIFO skips round 1's resolved row, resolves round 2's OWN row
		await settle();
		expect(inFlight().activity).toHaveLength(5);
		const [firstSubAfter, secondSubAfter] = subagentRows(inFlight());
		expect(firstSubAfter?.status).toBe("ok");
		expect(secondSubAfter?.status).toBe("ok"); // each delegation resolved its OWN row

		fake.steps.next(); // tool.start create_plot (root)
		await settle();
		expect(inFlight().activity).toHaveLength(6);
		expect(toolRow(inFlight(), "mock-call-3")?.status).toBe("running");

		fake.steps.next(); // tool.end ok
		await settle();
		expect(toolRow(inFlight(), "mock-call-3")?.status).toBe("ok");

		fake.steps.next(); // run.done → the ANSWER lands whole in one frame, rows PERSIST
		await settle();
		expect(inFlight().content).toContain("Aquí está el análisis");
		expect(inFlight().content).toContain(MOCK_ANSWER_PLOT_TOKEN);
		expect(inFlight().content).toContain(`plot:${MOCK_SUCCESS_PLOT_ID}`);
		expect(inFlight().status).toBe("complete");
		// Strict arrival order, never regrouped: the DOM order IS event order.
		expect(inFlight().activity.map((row) => (row.kind === "tool" ? row.key : `subagent-${row.key}`))).toEqual([
			"mock-call-1",
			"subagent-1",
			"mock-call-2",
			"subagent-2",
			"mock-call-4",
			"mock-call-3",
		]);
		// Every row resolved; no running claim survives the terminal.
		expect(inFlight().activity.every((row) => row.status === "ok")).toBe(true);
		expect(chat.streaming).toBe(false);
		expect(fake.steps.drained()).toBe(true);

		await pending;
	});
});

describe("chat state · the run.failed terminal shows the visible error state", () => {
	test("tool error round then run.failed: the error row resolves in place and the turn settles failed", async () => {
		const fake = fakeApi("failed");
		const chat = createChatState(fake.api);
		const pending = chat.send("segunda consulta");
		await settle();

		// Walk to the tool.error round: run.start, tool.start, tool.end(error).
		const inFlight = (): ChatTurn => chat.turns[1]!;
		fake.steps.next(); // run.start
		await settle();
		expect(inFlight().content).toBe(""); // no prose lands before the terminal — no delta frames exist

		fake.steps.next(); // tool.start get_kpi (root)
		await settle();
		expect(inFlight().activity).toHaveLength(1);
		expect(toolRow(inFlight(), "mock-call-1")?.status).toBe("running");

		fake.steps.next(); // tool.end error → the running row flips to error IN PLACE, no interrupted
		await settle();
		expect(inFlight().activity).toHaveLength(1);
		expect(toolRow(inFlight(), "mock-call-1")?.status).toBe("error");
		expect(inFlight().status).toBe("streaming");

		fake.steps.next(); // run.failed → a terminal resolves rows NEITHER interrupted nor hidden
		await settle();
		expect(inFlight().status).toBe("failed");
		expect(inFlight().error).toContain("referencia de ventas");
		expect(inFlight().activity).toHaveLength(1); // the error row persists into the visible failed turn
		expect(toolRow(inFlight(), "mock-call-1")?.status).toBe("error");
		expect(inFlight().activity.every((row) => row.status !== "interrupted")).toBe(true); // terminals never mint interrupted
		expect(inFlight().content).not.toContain(MOCK_ANSWER_PLOT_TOKEN); // no answer ever lands
		expect(chat.streaming).toBe(false);
		expect(chat.turns[0]?.role).toBe("user"); // the prompt stays, honestly
		await pending;
	});
});

describe("chat state · offline consumption of the ACTUAL mock api", () => {
	test("send in the init state mints a fresh UUID, plays the success run, and titles the row", async () => {
		const chat = createChatState(createMockApi());
		await chat.ensureSessions();
		const before = chat.sessions.length;

		await chat.send("¿Cómo van las ventas por región?");

		// A client-minted session now leads the list, titled exactly as the
		// server titles before its stream starts — the card scenario.
		expect(chat.sessions.length).toBe(before + 1);
		expect(chat.selectedId).toBe(chat.sessions[0]?.id);
		expect(chat.sessions[0]?.title).toBe("¿Cómo van las ventas por región?");

		const [first, second] = chat.turns;
		expect(first?.role).toBe("user");
		expect(first?.content).toBe("¿Cómo van las ventas por región?");
		expect(second?.role).toBe("ai");
		expect(second?.status).toBe("complete");
		// The completed turn keeps its streamed activity: 4 tool rows + both
		// same-name subagent rows, every one resolved, arrival order intact.
		expect(second?.activity).toHaveLength(6);
		expect(second?.activity.every((row) => row.status === "ok")).toBe(true);
		expect(second?.error).toBeUndefined();
		expect(second?.content).toContain(MOCK_ANSWER_PLOT_TOKEN);
		expect(chat.streaming).toBe(false);
	});

	test("the mock's second ask is the failed terminal: a visible error state with the error-resolved tool row", async () => {
		const chat = createChatState(createMockApi());
		await chat.send("primera");
		await chat.send("segunda"); // ask #2 → run.failed, by the mock's script alternation

		const last = chat.turns[chat.turns.length - 1];
		expect(last?.role).toBe("ai");
		expect(last?.status).toBe("failed");
		expect(last?.error).toContain("referencia de ventas");
		expect(last?.activity).toHaveLength(1);
		expect(last?.activity[0]?.kind).toBe("tool");
		expect(last?.activity[0]?.status).toBe("error"); // the failed tool resolved to error, not interrupted
		expect(chat.streaming).toBe(false);
	});
});

describe("chat state · stream death: the terminal-less path resolves every running claim", () => {
	/**
	 * The card's ONE sanctioned synthetic: a fake `AgentBIApi` hand-written
	 * here (NOT a lib/api/mock import — a terminal-less dead stream is exactly
	 * what the happy-path mock refuses to fake). The stream yields real
	 * activity, then dies mid-round with no terminal event.
	 */
	function deadStreamApi(): AgentBIApi {
		const rows: { id: string; title: string | null; lastMessage: string | null }[] = [];
		const envelope = { runId: "dead-run-1", threadId: "dead-thread-1" };
		return {
			async listSessions() {
				return rows.map((row) => ({ ...row }));
			},
			async createSession(id) {
				rows.unshift({ id, title: null, lastMessage: null });
				return { ...rows[0]! };
			},
			async getThread() {
				return [];
			},
			async getReports() {
				return [];
			},
			async getReport() {
				return "";
			},
			async getPlotAsset() {
				return "<svg/>";
			},
			async runState() {
				throw new MockNotFoundError("run", "none");
			},
			async runEvents() {
				throw new Error("no reattach scripted");
			},
			async sendPrompt(): Promise<AsyncIterable<RunEvent>> {
				const alive = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 4));
				return (async function* (): AsyncGenerator<RunEvent> {
					yield { type: "run.start", ...envelope, seq: 1 };
					await alive();
					yield {
						type: "tool.start",
						...envelope,
						seq: 2,
						callId: "dead-call-1",
						name: "get_kpi",
						emitter: "root",
						input: { kpiId: "ventas-total" },
					};
					await alive();
					yield { type: "subagent.start", ...envelope, seq: 3, name: "domain-ventas" };
					await alive();
					// Dropped connection mid-tool-round: NO tool.end, NO subagent.end,
					// NO run.done / run.failed — the catch path in `send` is all a
					// dead stream ever gets.
					throw new Error("la conexión con el servidor se perdió");
				})();
			},
		};
	}

	test("a stream that dies mid-tool-round: no row keeps claiming running, every row reads interrupted", async () => {
		const chat = createChatState(deadStreamApi(), undefined, { reconnect: { attempts: 0 } });
		await chat.send("la consulta que muere a mitad del run");

		const aiTurn = chat.turns[chat.turns.length - 1];
		expect(aiTurn?.role).toBe("ai");
		expect(aiTurn?.status).toBe("failed");
		expect(aiTurn?.error).toContain("la conexión con el servidor se perdió");

		// One tool row (running at death) + one subagent row (running at death).
		expect(aiTurn?.activity).toHaveLength(2);
		expect(aiTurn?.activity[0]?.kind).toBe("tool");
		expect(aiTurn?.activity[0]?.status).toBe("interrupted");
		expect(aiTurn?.activity[1]?.kind).toBe("subagent");
		expect(aiTurn?.activity[1]?.status).toBe("interrupted");
		// The stream-death honesty pin, stated positively AND negatively: no
		// row claims running, and NO row claims the tool failed — the result
		// is unknown, and the view's copy for this status never says "falló".
		expect(aiTurn?.activity.every((row) => row.status === "interrupted")).toBe(true);
		expect(aiTurn?.activity.some((row) => row.status === "running" || row.status === "error")).toBe(false);
		expect(chat.streaming).toBe(false);
	});
});

describe("chat state · overlapping same-name subagent rounds: the FIFO discriminator", () => {
	/**
	 * The card's second sanctioned synthetic: two OVERLAPPING delegations to
	 * the SAME name — the second `subagent.start` arrives before ANY end, so
	 * both rows claim `running` at once. The mock script cannot express this
	 * (its rounds resolve sequentially by design), and hand-stamped events are
	 * the only honest authoring path; nothing grows in `run-scripts.ts`.
	 * The DISCRIMINATOR is the ends' distinct statuses: end #1 (`ok`) and
	 * end #2 (`error`) land on DIFFERENT rows depending on resolution order —
	 * FIFO resolves end #1 against the OLDEST row, LIFO against the newest.
	 */
	function overlappingDispatchApi(): { api: AgentBIApi; steps: Steps } {
		const rows: { id: string; title: string | null; lastMessage: string | null }[] = [];
		const gates: Array<() => void> = [];
		const envelope = { runId: "fifo-run-1", threadId: "fifo-thread-1" };
		const events: RunEvent[] = [
			{ type: "run.start", ...envelope, seq: 1 },
			// One interleaved tool round: end-correlation by callId must stay
			// independent of the subagent FIFO scan.
			{ type: "tool.start", ...envelope, seq: 2, callId: "fifo-call-1", name: "get_kpi", emitter: "root" },
			{ type: "subagent.start", ...envelope, seq: 3, name: "domain-ventas" }, // arrival key 1
			{ type: "subagent.start", ...envelope, seq: 4, name: "domain-ventas" }, // AGAIN, before any end — arrival key 2
			{ type: "subagent.end", ...envelope, seq: 5, name: "domain-ventas", status: "ok" }, // resolves the OLDEST unresolved
			{ type: "tool.end", ...envelope, seq: 6, callId: "fifo-call-1", emitter: "root", status: "ok" },
			{ type: "subagent.end", ...envelope, seq: 7, name: "domain-ventas", status: "error" }, // resolves the second row
			{ type: "run.done", ...envelope, seq: 8, answer: "cerrado con ambas delegaciones resueltas" },
		];
		const api: AgentBIApi = {
			async listSessions() {
				return rows.map((row) => ({ ...row }));
			},
			async createSession(id) {
				rows.unshift({ id, title: null, lastMessage: null });
				return { ...rows[0]! };
			},
			async getThread() {
				return [];
			},
			async getReports() {
				return [];
			},
			async getReport() {
				return "";
			},
			async getPlotAsset() {
				return "<svg/>";
			},
			async runState() {
				throw new MockNotFoundError("run", "none");
			},
			async runEvents() {
				throw new Error("no reattach scripted");
			},
			async sendPrompt(): Promise<AsyncIterable<RunEvent>> {
				// One gate per event, the same stepping contract the stamped fake
				// above holds — the sequence here is hand-stamped, not scripted.
				const gate = (): Promise<void> => new Promise((resolve) => gates.push(resolve));
				return (async function* (): AsyncGenerator<RunEvent> {
					for (const event of events) {
						await gate();
						yield event;
					}
				})();
			},
		};
		return {
			api,
			steps: {
				next(): void {
					gates.shift()?.();
				},
				drained(): boolean {
					return gates.length === 0;
				},
			},
		};
	}

	test("start, start again before any end, then two ends: the first end resolves the OLDEST unresolved row, each end resolves its OWN row", async () => {
		const { api, steps } = overlappingDispatchApi();
		const chat = createChatState(api);
		const pending = chat.send("la consulta con despachos solapados");
		await settle();

		const inFlight = (): ChatTurn => chat.turns[1]!;

		steps.next(); // run.start
		await settle();
		expect(inFlight().activity).toHaveLength(0);

		steps.next(); // tool.start → the interleaved tool row
		await settle();
		expect(inFlight().activity).toHaveLength(1);
		expect(toolRow(inFlight(), "fifo-call-1")?.status).toBe("running");

		steps.next(); // subagent.start #1
		await settle();
		steps.next(); // subagent.start #2 — the SAME name, before any end
		await settle();
		expect(inFlight().activity).toHaveLength(3);
		const [first, second] = subagentRows(inFlight());
		expect(first?.key).toBe(1); // client-minted arrival identity, monotonic from 1
		expect(second?.key).toBe(2); // DISTINCT identity — name-keyed rows would have collapsed into one
		expect(first?.name).toBe("domain-ventas");
		expect(second?.name).toBe("domain-ventas");
		expect(first?.status).toBe("running");
		expect(second?.status).toBe("running");

		steps.next(); // subagent.end #1 (ok) → FIFO: the OLDEST unresolved row of the name
		await settle();
		const [afterFirst, behindIt] = subagentRows(inFlight());
		expect(afterFirst?.key).toBe(1);
		expect(afterFirst?.status).toBe("ok");
		expect(behindIt?.key).toBe(2);
		expect(behindIt?.status).toBe("running"); // LIFO would have resolved THIS one — the discriminating moment

		steps.next(); // interleaved tool.end → correlates by callId, untouched by the subagent FIFO
		await settle();
		expect(toolRow(inFlight(), "fifo-call-1")?.status).toBe("ok");
		expect(subagentRows(inFlight()).map((row) => row.status)).toEqual(["ok", "running"]);

		steps.next(); // subagent.end #2 (error) → the only remaining unresolved row of the name
		await settle();
		const [stillOk, nowError] = subagentRows(inFlight());
		expect(stillOk?.key).toBe(1);
		expect(stillOk?.status).toBe("ok");
		expect(nowError?.key).toBe(2); // each end resolved its OWN row
		expect(nowError?.status).toBe("error");

		steps.next(); // run.done → a terminal mints no extra state, rows persist as resolved
		await settle();
		expect(inFlight().status).toBe("complete");
		expect(inFlight().content).toBe("cerrado con ambas delegaciones resueltas");
		expect(inFlight().activity).toHaveLength(3);
		// No row left running; the resolved statuses survive the terminal intact.
		expect(inFlight().activity.every((row) => row.status !== "running")).toBe(true);
		expect(subagentRows(inFlight()).map((row) => row.status)).toEqual(["ok", "error"]);
		expect(chat.streaming).toBe(false);
		expect(steps.drained()).toBe(true);

		await pending;
	});
});

/**
 * The new-chat flow's failure, at the state level the tests drive: a seam
 * whose `createSession` rejects (the honest realistic case — a
 * secure-context `crypto.randomUUID()` mint rejected by the server, e.g. the
 * LAN-hosted dev page). The fix-slice-5 pins: `startNewChat` surfaces
 * `selectError` and RETHROWS (the id is only meaningful on success), the
 * NO-TURN ruling — the failure never renders a failed thread turn: `send`'s
 * catch takes the no-turn branch and rethrows to the composer (draft restore
 * + inline failure; `turns` stays empty) — and `sendPrompt` is never called
 * with a stale/never-created id (no phantom 404 telling a false story).
 * `hook` optionally fires the 401 branch BEFORE the throw (the real
 * wrapper's ordering) for the dialog-owns-it cases.
 */
function failingCreateSessionApi(
	message = "createSession rechazó el id minteado",
	hook: (() => void) | null = null,
): { api: AgentBIApi; sendPromptCalls: () => number } {
	let sendPromptCalls = 0;
	const api: AgentBIApi = {
		async listSessions() {
			return [];
		},
		async createSession() {
			if (hook !== null) hook(); // fires BEFORE the throw — the real wrapper's ordering
			throw new Error(message);
		},
		async getThread() {
			throw new Error("no debe llegar: nunca hubo sesión");
		},
		async getReports() {
			return [];
		},
		async getReport() {
			return "";
		},
		async getPlotAsset() {
			return "<svg/>";
		},
		async runState() {
			throw new MockNotFoundError("run", "none");
		},
		async runEvents() {
			throw new Error("no reattach scripted");
		},
		async sendPrompt() {
			sendPromptCalls += 1;
			throw new Error("no debe llegar: nunca hubo sesión");
		},
	};
	return { api, sendPromptCalls: () => sendPromptCalls };
}

describe("chat state · the init-state rejection path (composer draft safety's seam)", () => {
	test("a failed init send rethrows to the caller, grows NO turn, and frees the streaming guard", async () => {
		const { api, sendPromptCalls } = failingCreateSessionApi();
		const chat = createChatState(api);

		// The rejection is the caller's to handle — send does not swallow it.
		await expect(chat.send("la consulta que no pudo empezar")).rejects.toThrow(
			"createSession rechazó el id minteado",
		);

		// Nothing landed anywhere: no user turn, no in-flight turn, no session
		// row, and the streaming guard is released for the next attempt. The
		// failure renders at the COMPOSER (its own catch), never as a turn.
		expect(chat.turns).toEqual([]);
		expect(chat.sessions).toEqual([]);
		expect(chat.selectedId).toBeNull();
		expect(chat.streaming).toBe(false);

		// Fix-slice-5 pins: the SAME message the composer catches is already
		// `selectError` (one true story, single copy co-occurrence), and NO
		// stale id ever reached `sendPrompt` — no phantom 404 for a
		// never-created session.
		expect(chat.selectError).toBe("createSession rechazó el id minteado");
		expect(sendPromptCalls()).toBe(0);

		// The guard freed by the failed attempt: a retry is a full attempt again.
		await expect(chat.send("reintento")).rejects.toThrow("createSession rechazó el id minteado");
		expect(chat.turns).toEqual([]);
		expect(chat.streaming).toBe(false);
	});
});

describe("chat state · startNewChat: surface + RETHROW (fix-slice-5)", () => {
	test("a createSession failure through the SIDEBAR path: selectError carries the story, the ONE enumerated catch keeps the void site clean, no row lands", async () => {
		const chat = createChatState(failingCreateSessionApi().api);

		// THE enumerated script-level catch (app-sidebar's `void
		// startNewChat().catch(() => {})`) — the rejection is real (asserted
		// next) and THIS suppresses it without touching the story:
		await chat.startNewChat().catch(() => {});

		// The state surface already owns the failure, set BEFORE the rethrow.
		expect(chat.selectError).toBe("createSession rechazó el id minteado");
		expect(chat.selectedId).toBeNull();
		expect(chat.sessions).toEqual([]); // createSession failed → no row, ever
		expect(chat.turns).toEqual([]);

		// The unsuppressed shape the SAME failure produces (the state contract:
		// surface + RETHROW — never swallowed, never a stable id minted):
		await expect(chat.startNewChat()).rejects.toThrow("createSession rechazó el id minteado");
		expect(chat.selectError).toBe("createSession rechazó el id minteado");
	});

	test("a 401-owned createSession failure: the dialog claims it, selectError stays null, the rethrow still travels", async () => {
		const auth = createAuthState(authStorage({ [TOKEN_STORAGE_KEY]: "tok-guardado" }));
		const hook = (): void => auth.onUnauthorized();
		const chat = createChatState(
			failingCreateSessionApi("el servidor rechazó la sesión", hook).api,
			auth,
		);

		await expect(chat.startNewChat()).rejects.toThrow("el servidor rechazó la sesión");

		// The hook fired before the catch could read anything — the dialog owns
		// the 401; NO second surface on the list:
		expect(auth.status).toBe("invalid");
		expect(auth.dialogOwnsFailure()).toBe(true);
		expect(chat.selectError).toBeNull();
	});
});

describe("chat state · select + the honest history", () => {
	test("selecting a seeded session loads its read-back and SYNTHESIZES the toolCalls activity — pairing by toolCallId, unpaired calls render as plain used", async () => {
		const chat = createChatState(createMockApi());
		await chat.ensureSessions();
		const seeded = chat.sessions.find((session) => session.title === "Ventas por región");
		expect(seeded).toBeDefined();
		await chat.select(seeded!.id);
		// user, the toolCalls turn (rows synthesized), the final answer turn.
		expect(chat.turns.length).toBe(3);
		expect(chat.turns[0]?.role).toBe("user");

		const activityTurn = chat.turns[1];
		expect(activityTurn?.role).toBe("ai");
		expect(activityTurn?.status).toBe("complete");
		const rows = activityTurn?.activity ?? [];
		expect(rows).toHaveLength(2); // both toolCalls entries synthesized, in call order
		expect(rows.every((row) => row.kind === "tool" && row.emitter === "root")).toBe(true); // ONE root group, the live path's spelling

		const paired = rows[0] as ToolActivityRow;
		expect(paired.key).toBe("mock-hist-call-1");
		expect(paired.name).toBe("get_kpi");
		expect(paired.status).toBe("ok"); // paired with the read-back's tool result
		expect(paired.input).toBe(JSON.stringify({ kpiId: "ventas-total", params: {} }));
		expect(paired.output).toBe(JSON.stringify({ rows: 4 }, null, 2)); // pretty-printed object output
		expect(paired.outputJson).toBe(true);

		const unpaired = rows[1] as ToolActivityRow;
		expect(unpaired.key).toBe("mock-hist-call-2");
		expect(unpaired.name).toBe("task"); // the delegation renders as a regular row with its args
		expect(unpaired.status).toBe("ok"); // unpaired → plain used
		expect(unpaired.input).toBe(JSON.stringify({ description: "analiza ventas por región" }));
		expect(unpaired.output).toBeNull();

		const final = chat.turns[2];
		expect(final?.role).toBe("ai");
		expect(final?.activity).toEqual([]); // the answer turn carries no toolCalls
		expect(final?.content).toContain(`plot:${MOCK_SUCCESS_PLOT_ID}`);
	});

	test("deselecting (null) returns to the init state and clears the thread", async () => {
		const chat = createChatState(createMockApi());
		await chat.ensureSessions();
		await chat.select(chat.sessions[0]!.id);
		await chat.select(null);
		expect(chat.selectedId).toBeNull();
		expect(chat.turns).toEqual([]);
	});

	test("a selection race: the earlier getThread must not land after the later one", async () => {
		const chat = createChatState(createMockApi());
		await chat.ensureSessions();
		const [firstSession, secondSession] = chat.sessions;
		// Both selects in the same tick — the second's read-back wins.
		const [firstSelect, secondSelect] = [
			chat.select(firstSession!.id),
			chat.select(secondSession!.id),
		];
		await Promise.all([firstSelect, secondSelect]);
		await settle(16);
		expect(chat.selectedId).toBe(secondSession?.id);
		expect(chat.turns.length).toBe(3); // the ventas seed: user + toolCalls turn + answer turn
	});

	test("selecting an unknown session is surfaced by the state's OWN catch (fix-slice-5), no rejection escapes", async () => {
		const chat = createChatState(createMockApi());
		await chat.ensureSessions();
		await chat.select("no-tal-id"); // RESOLVES now — nothing rejects into a void site
		// The 404's server message landed in `selectError`; the init state
		// dropped (no highlighted row survives its own failure) and the
		// thread view stays honestly empty.
		expect(chat.selectError).toBe("No session 'no-tal-id'.");
		expect(chat.selectedId).toBeNull();
		expect(chat.turns).toEqual([]);
	});
});

/* ————— fix slice 5: the select/new-chat failure surface (review amendments) ————— */

/**
 * A configurable seam for the failure story: `threadError` fails the
 * select's `getThread`, `listError` fails the list (so the catch's tolerant
 * refresh fails too — the void-site case). Everything else rides the real
 * mock vocabulary.
 */
function storyApi(opts: { threadError?: string; listError?: string }): { api: AgentBIApi; listCalls: () => number } {
	const base = createMockApi();
	let listCalls = 0;
	const api: AgentBIApi = {
		...base,
		async listSessions() {
			listCalls += 1;
			if (opts.listError === undefined) return base.listSessions();
			throw new Error(opts.listError);
		},
		async getThread(id) {
			if (opts.threadError === undefined) return base.getThread(id);
			throw new Error(opts.threadError);
		},
	};
	return { api, listCalls: () => listCalls };
}

describe("chat state · select's failure shape: surface FIRST, then the tolerant refresh (fix-slice-5)", () => {
	test("select fails and the tolerant refresh succeeds: selectError holds the FIRST failure, the row drops, the list still refreshes", async () => {
		const { api, listCalls } = storyApi({ threadError: "la sesión ya no es esta" });
		const chat = createChatState(api);
		await chat.ensureSessions();
		const seedId = chat.sessions[0]!.id;

		await chat.select(seedId); // RESOLVES — the old shape rejected into the sidebar's void site

		// The ordered pin: (a) the state's OWN catch set `selectError` with the
		// server's message before anything moved; (b) `selectedId` dropped — no
		// highlighted row survives its own failure; (c) the tolerant refresh
		// RAN — and its SUCCESS did not erase the story it follows (its failure
		// is the tolerated one; the surface belongs to the select, not the
		// refresh, so a successful refresh clears `listError` — never
		// `selectError`).
		expect(chat.selectError).toBe("la sesión ya no es esta");
		expect(chat.selectedId).toBeNull();
		expect(chat.turns).toEqual([]);
		expect(listCalls()).toBe(2); // the hydrate + the tolerant refresh — the refresh was real, not a skip
	});

	test("select fails AND refresh fails: NO rejection escapes to the void site, selectError holds the FIRST failure, no second surface is minted", async () => {
		const { api } = storyApi({ threadError: "primera caída", listError: "el servidor no responde" });
		const auth = createAuthState(authStorage());
		const chat = createChatState(api, auth);

		// The boot shape first (server down everywhere): the honest inline line.
		await bootLikeEnsureSessions(chat, auth);
		expect(chat.listError).toBe("No se pudo cargar la lista de conversaciones: el servidor no responde");

		// THE assert the void-site safety rides: `select` RESOLVES even though
		// both of its seam calls failed — the tolerant refresh's rejection is
		// swallowed HERE, never surfaced again (the sidebars' `void openSession`)
		await chat.select("sesion-rota");

		// The ordering pin made visible: the FIRST failure (the thread read) is
		// the story; the refresh's SECOND failure minted nothing.
		expect(chat.selectError).toBe("primera caída");
		expect(chat.selectedId).toBeNull();
		expect(chat.listError).toBe("No se pudo cargar la lista de conversaciones: el servidor no responde");
	});

	test("the clear lifecycle: NO reject escapes, a successful real select clears it, the init state keeps the story, a failing select re-sets it", async () => {
		let threadFails = true;
		const base = createMockApi();
		const api: AgentBIApi = {
			...base,
			getThread: (id: string) => (threadFails ? Promise.reject(new Error("caída en el hilo")) : base.getThread(id)),
		};
		const chat = createChatState(api);
		await chat.ensureSessions();
		const seedId = chat.sessions[0]!.id;

		await chat.select(seedId);
		expect(chat.selectError).toBe("caída en el hilo");

		// The init state does NOT clear it: the failed-open line is the last
		// truth about the list until a real open lands — nothing about the
		// list changed, so the story stays (and a `select(null)` cannot even
		// re-arm a deselect in production: nothing in the shell calls it).
		await chat.select(null);
		expect(chat.selectError).toBe("caída en el hilo");

		// Re-picking the same session while it still fails re-sets the line
		// (selectedId was already dropped by the first failure).
		await chat.select(seedId);
		expect(chat.selectError).toBe("caída en el hilo");

		// The server returns: the next successful select clears it and loads
		// the read-back honestly.
		threadFails = false;
		await chat.select(seedId);
		expect(chat.selectError).toBeNull();
		expect(chat.selectedId).toBe(seedId);
		expect(chat.turns.length).toBe(2);
	});
});

/* ————— slice-2 wiring pins: the auth seam at the chat boundary ————— */

/**
 * The offline Map storage the auth fakes run over (browser `localStorage`
 * belongs to the app's real world, not bun's).
 */
function authStorage(initial?: Record<string, string>): TokenStorage {
	const map = new Map<string, string>(Object.entries(initial ?? {}));
	return {
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => void map.set(key, value),
		removeItem: (key) => void map.delete(key),
	};
}

/**
 * The card-pinned 401 shape, mirrored at the state level: the hook fires
 * BEFORE the rejection settles (the REAL ordering is pinned in http.test.ts
 * over the wrapper itself — this fake only has to reproduce what the chat
 * state receives from it). `which` names the one failing seam call; the rest
 * behaves like the mock. When `hook` is null the seam fails WITHOUT the 401
 * branch: the server-down shape.
 */
function failingApi(which: "list" | "thread" | "prompt", message: string, hook: (() => void) | null): AgentBIApi {
	const base = createMockApi();
	const fail = (): never => {
		if (hook !== null) hook();
		throw new Error(message);
	};
	return {
		...base,
		listSessions: which === "list" ? fail : base.listSessions.bind(base),
		getThread: which === "thread" ? fail : base.getThread.bind(base),
		sendPrompt: which === "prompt" ? fail : base.sendPrompt.bind(base),
	};
}

/**
 * THE layout decision, at the state level the suites run: reads ONLY the
 * dialog state (`auth.dialogOwnsFailure()` takes no error argument, so
 * message parsing is impossible by construction) and either leaves the
 * failure to the already-open dialog or relays the honest inline line.
 */
async function bootLikeEnsureSessions(chat: ReturnType<typeof createChatState>, auth: ReturnType<typeof createAuthState>): Promise<void> {
	try {
		await chat.ensureSessions();
	} catch (error) {
		if (auth.dialogOwnsFailure()) return; // the 401 branch opened the dialog first — it owns the failure
		const detail = error instanceof Error ? error.message : String(error);
		chat.listError = `No se pudo cargar la lista de conversaciones: ${detail}`;
	}
}

describe("chat state · the boot catch's 401-vs-other discrimination via the dialog state", () => {
	test("boot 401 with NO token: the dialog claims the failure from its state — the rejection never needs parsing", async () => {
		// The rejection's text deliberately carries no 401/unauthorized spelling:
		// only the dialog being open may decide this arm.
		const auth = createAuthState(authStorage());
		const chat = createChatState(failingApi("list", "el server no quiso", () => auth.onUnauthorized()));

		await bootLikeEnsureSessions(chat, auth);

		expect(auth.status).toBe("required"); // no token at call time → the required dialog, opened BEFORE the catch ran
		expect(chat.listError).toBeNull(); // the dialog owns it; no duplicate line, no fake empty shell
	});

	test("boot 401 with a token stored: 'invalid' claims it the same way", async () => {
		const auth = createAuthState(authStorage({ [TOKEN_STORAGE_KEY]: "tok-rechazado" }));
		const chat = createChatState(failingApi("list", "tampoco-se-parsea", () => auth.onUnauthorized()));

		await bootLikeEnsureSessions(chat, auth);

		expect(auth.status).toBe("invalid");
		expect(chat.listError).toBeNull();
	});

	test("a NON-401 boot failure (server down): dialogOwnsFailure stays false → the honest inline list line", async () => {
		const auth = createAuthState(authStorage());
		const chat = createChatState(failingApi("list", "No se pudo contactar el servidor.", null));

		await bootLikeEnsureSessions(chat, auth);

		expect(auth.status).toBe("hidden"); // no 401 branch ever fired
		expect(chat.listError).toBe("No se pudo cargar la lista de conversaciones: No se pudo contactar el servidor.");
	});

	test("the lifecycle: set by the honest catch, left by a failing refresh, cleared by a successful one", async () => {
		// A flappable server so one chat instance walks set → fail → recover.
		let healthy = false;
		const base = createMockApi();
		const api: AgentBIApi = {
			...base,
			listSessions() {
				if (!healthy) throw new Error("caída");
				return base.listSessions();
			},
		};
		const chat = createChatState(api);

		// The honest catch (server down) composes the line.
		await bootLikeEnsureSessions(chat, createAuthState(authStorage()));
		expect(chat.listError).toBe("No se pudo cargar la lista de conversaciones: caída");

		// A refresh that STILL fails leaves the line alone — silence isn't the fix.
		await expect(chat.refreshSessions()).rejects.toThrow("caída");
		expect(chat.listError).toBe("No se pudo cargar la lista de conversaciones: caída");

		// The server is back: the fresh hydrate (the rehydrate shape) lands the
		// list and the stale line is the truth no longer.
		healthy = true;
		await bootLikeEnsureSessions(chat, createAuthState(authStorage()));
		expect(chat.listError).toBeNull();
	});
});

describe("chat state · a mid-select 401 opens the dialog and is NOT double-surfaced", () => {
	test("the hook fired before the catch could read anything: the dialog owns the failure, selectError stays null", async () => {
		const auth = createAuthState(authStorage({ [TOKEN_STORAGE_KEY]: "tok-expirado" }));
		const chat = createChatState(failingApi("thread", "la sesión ya no es esta", () => auth.onUnauthorized()), auth);

		await chat.select("sesion-viva"); // RESOLVES (fix-slice-5): the rethrow shape belongs to startNewChat only

		// The dialog is ALREADY open at the moment any view catch runs…
		expect(auth.status).toBe("invalid");
		expect(auth.dialogOwnsFailure()).toBe(true);
		// …and it OWNS the failure: no second surface on the list (the same
		// `dialogOwnsFailure` gate the boot catch reads), though the selection
		// itself still drops honestly.
		expect(chat.selectError).toBeNull();
		expect(chat.selectedId).toBeNull();
	});
});

describe("chat state · failed turns survive a rehydrate", () => {
	test("the staleness sweep and a failing refresh leave the visible failed turn in place", async () => {
		// The run-visibility reconnect loop now governs a POST transport death;
		// the tiny budget keeps the repin instant (nothing recovers — no run
		// record exists — so the budget exhausts into the same failed turn).
		const chat = createChatState(
			failingApi("prompt", "la conexión con el servidor se perdió", null),
			undefined,
			{ reconnect: { firstMs: 1, maxMs: 2, attempts: 1 } },
		);
		await chat.send("la consulta que muere al enviar");
		const before = chat.turns.map((turn) => ({ role: turn.role, status: turn.status }));
		expect(before).toEqual([
			{ role: "user", status: "complete" },
			{ role: "ai", status: "failed" },
		]);

		// The rehydrate shape touches lists and sweeps — never the thread view:
		chat.listError = "reintante";
		await bootLikeEnsureSessions(chat, createAuthState(authStorage()));
		expect(chat.turns.map((turn) => ({ role: turn.role, status: turn.status }))).toEqual(before);
		expect(chat.turns[1]?.error).toBe("la conexión con el servidor se perdió");
	});
});

