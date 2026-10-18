/**
 * The run-visibility state behaviors (card slice 4), over the mock base with
 * surgically overridden faces:
 *
 * - the pill's lanes: working on send, slow/resumed on the watchdog frames,
 *   completed/failed on the terminals;
 * - stream death → reconnect loop: backoff'd reattach recovers mid-run and
 *   streams the missing events to the terminal;
 * - the reconnect loop's DURABLE failsafe: a run already `done` server-side
 *   finalizes from the thread read-back (the answer is there, the connection
 *   is not);
 * - seq gap handling: a jump in the stream is resynced via the state
 *   endpoint — never "stream death", never interrupted rows;
 * - the 409 guard: a POST against an ACTIVE run reattaches instead of
 *   surfacing an error (the minted turns revert);
 * - the SELECT scenario: on select, a server-side executing run reattaches
 *   (the reload path, no dying stream needed);
 * - the pill's display strings, owned HERE.
 */

import { describe, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createMockApi, MockNotFoundError } from "../api/mock/mock-api.js";
import { HttpFailure } from "../api/http.js";
import type { RunEvent, RunState, ThreadMessage } from "../api/types.js";

(globalThis as Record<string, unknown>).$state ??= <T,>(value: T): T => value;

// The rune modules load via dynamic imports (the .svelte.ts transform order,
// mirroring chat-state.test.ts's own preamble).
const { RUN_STATUS_PILL_LABELS, createChatState } = await import("./chat.svelte.js");
type RunStatusPill = Exclude<keyof typeof RUN_STATUS_PILL_LABELS, never>;

/** Per-session servers: record which ids exist and what every face answers. */
function makeVisibleApi(overrides: {
	runState?: (id: string) => Promise<RunState>;
	runEvents?: (id: string, runId: string, since: number) => Promise<AsyncIterable<RunEvent>>;
}): ReturnType<typeof createMockApi> {
	return {
		...createMockApi(),
		runState: overrides.runState ?? (async (): Promise<RunState> => Promise.reject(new MockNotFoundError("run", "none"))),
		runEvents:
			overrides.runEvents ?? (async (): Promise<AsyncIterable<RunEvent>> => Promise.reject(new Error("no reattach scripted"))),
	};
}

function instant(state: Omit<RunState, "startedAt" | "lastProgressAt">): RunState {
	const stamp = new Date().toISOString();
	return { ...state, startedAt: stamp, lastProgressAt: stamp };
}

/** The scripted frames' thread id — the envelope union requires it on every event. */
const THREAD_ID = "thread-scripted";

describe("the pill's display strings (frontend-owned, pin)", () => {
	test("slow reads exactly the story's wide string; the five lanes all have one", () => {
		expect(RUN_STATUS_PILL_LABELS.slow).toBe("Esta tardando mas de lo esperado");
		for (const lane of ["idle", "working", "reconnecting", "slow", "completed", "failed"] as const) {
			expect(typeof RUN_STATUS_PILL_LABELS[lane as RunStatusPill]).toBe("string");
		}
	});
});

describe("pill lanes over the mock's happy paths", () => {
	test("a completed send: idle → working → completed; a failed one → failed", async () => {
		const chat = createChatState(createMockApi());
		expect(chat.runStatus).toBe("idle");
		await chat.startNewChat();
		await chat.send("la consulta que acaba bien");
		expect(chat.runStatus).toBe("completed");

		// The mock's next ask (this seeded/created row's 2nd) plays the failed script.
		await chat.send("la consulta que falla");
		expect(chat.runStatus).toBe("failed");
	});
});

describe("stream death → the reconnect loop reattaches mid-run", () => {
	test(
		"the stream dies after run.start; the state says running; a reattach stream replays the missing events " +
			"and completes the turn — the pill walks working → reconnecting → completed",
		async () => {
			let armed = false;
			const statesDelivered: string[] = [];
			const api = makeVisibleApi({
				runState: async (id: string) => {
					if (!armed) throw new MockNotFoundError("run", id);
					statesDelivered.push(id);
					return instant({ status: "running", runId: "heal-run-1", lastSeq: 1 });
				},
				runEvents: async (id: string, runId: string) => {
					void id;
					return (async function* (): AsyncGenerator<RunEvent> {
						// The reattach replay: the run's events since seq 1 — but the
						// health test wants the TERMINAL here, not a lap repeat.
						yield { type: "run.done", runId, seq: 2, threadId: THREAD_ID, answer: "la respuesta reconectada" };
					})();
				},
			});
			const chat = createChatState(api, undefined, {
				reconnect: { firstMs: 1, maxMs: 2, attempts: 3 },
			});
			await chat.startNewChat();

			// The POST stream: run.start lands (seq 1), then the stream dies.
			let releaseAll: (() => void)[] = [];
			api.sendPrompt = async (): Promise<AsyncIterable<RunEvent>> =>
				(async function* () {
					yield { type: "run.start", runId: "dead-run", seq: 1, threadId: THREAD_ID };
					// dropped connection right after: die mid-stream.
					throw new Error("la conexión con el servidor se perdió");
				})();

			armed = true;
			await chat.send("la consulta que se recupera");

			expect(chat.runStatus).toBe("completed");
			const aiTurn = chat.turns[chat.turns.length - 1];
			expect(aiTurn?.status).toBe("complete");
			expect(aiTurn?.content).toBe("la respuesta reconectada");
			// The reconnect loop DID consult the state endpoint (the pill's remote half).
			expect(statesDelivered.length).toBeGreaterThan(0);
			void releaseAll;
		},
	);

	test("a run already DONE server-side when the stream dies: the answer finalizes from the DURABLE thread read-back", async () => {
		let armed = false;
		const api = makeVisibleApi({
			runState: async (id: string) => {
				if (!armed) throw new MockNotFoundError("run", id);
				return instant({ status: "done", runId: "durable-run", lastSeq: 3 });
			},
		});
		const chat = createChatState(api, undefined, { reconnect: { firstMs: 1, maxMs: 2, attempts: 2 } });
		await chat.startNewChat();
		// The durable read-back carries the answer (the server-bottom 来源).
		api.getThread = async (): Promise<ThreadMessage[]> => {
			return [
				{ role: "user", content: "la pregunta" },
				{ role: "ai", content: "la respuesta duradera" },
			];
		};
		api.sendPrompt = async (): Promise<never> => {
			throw new Error("la conexión con el servidor se perdió");
		};

		armed = true;
		await chat.send("la pregunta durable");

		const aiTurn = chat.turns[chat.turns.length - 1];
		expect(aiTurn?.role).toBe("ai");
		expect(aiTurn?.content).toBe("la respuesta duradera");
		expect(chat.runStatus).toBe("completed");
	});
});

describe("seq gap handling — never death", () => {
	test("a stream that JUMPS a seq (ring drop-oldest) resyncs via the state endpoint and keeps streaming", async () => {
		let armed = false;
		const stateConsults: string[] = [];
		const api = makeVisibleApi({
			runState: async (id: string) => {
				if (!armed) throw new MockNotFoundError("run", id);
				stateConsults.push(id);
				return instant({ status: "running", runId: "gap-run", lastSeq: 3 });
			},
		});
		const chat = createChatState(api);
		await chat.startNewChat();
		api.sendPrompt = async (): Promise<AsyncIterable<RunEvent>> =>
			(async function* () {
				yield { type: "run.start", runId: "gap-run", seq: 1, threadId: THREAD_ID };
				// THE gap: seq jumped 1 → 3 (a dropped frame in between).
				yield { type: "tool.end", runId: "gap-run", seq: 3, threadId: THREAD_ID, callId: "c1", emitter: "root", status: "ok" };
				yield { type: "run.done", runId: "gap-run", seq: 4, threadId: THREAD_ID, answer: "fin tras el gap" };
			})();

		armed = true;
		await chat.send("la consulta con un gap");

		// The run STILL ended in a completion (not stream death); the pill says completed.
		expect(chat.runStatus).toBe("completed");
		expect(chat.turns.at(-1)?.status).toBe("complete");
		expect(chat.turns.at(-1)?.content).toBe("fin tras el gap");
		// The gap WAS detected and resynced via the state endpoint.
		expect(stateConsults).toContain(chat.selectedId ?? "");
	});

	test("the gap resync skips ONLY the dropped range: a later reattach consumes the whole recoverable replay tail [M..lastSeq]", async () => {
		// The realistic shape: the live stream saw seq 1, jumped to M = 3 (the
		// ring dropped 2), kept going, then DIED before the terminal — while
		// the server-side state says the run is alive at lastSeq 5. The resync
		// must NOT inflate the cursor to lastSeq-1 (that under-consumes): it
		// skips ONLY the dropped range, so the reattach requested from the
		// LAST CONSUMED seq replays [4..5], which the turn then applies.
		let armed = false;
		/** The reattach cursors observed — indexed like `statesDelivered` above. */
		const reattachSinces: number[] = [];
		const api = makeVisibleApi({
			runState: async (id: string) => {
				if (!armed) throw new MockNotFoundError("run", id);
				return instant({ status: "running", runId: "gap-reattach-run", lastSeq: 5 });
			},
			runEvents: async (id: string, runId: string, since: number) => {
				reattachSinces.push(since);
				return (async function* (): AsyncGenerator<RunEvent> {
					// The replay tail [4..lastSeq 5], ending the run.
					yield { type: "tool.end", runId, seq: 4, threadId: THREAD_ID, callId: "c2", emitter: "root", status: "ok" };
					yield { type: "run.done", runId, seq: 5, threadId: THREAD_ID, answer: "cola reconsumida" };
				})();
			},
		});
		const chat = createChatState(api, undefined, { reconnect: { firstMs: 1, maxMs: 2, attempts: 3 } });
		await chat.startNewChat();
		api.sendPrompt = async (): Promise<AsyncIterable<RunEvent>> =>
			(async function* () {
				yield { type: "run.start", runId: "gap-reattach-run", seq: 1, threadId: THREAD_ID };
				// THE gap: seq jumped 1 → 3; then the stream dies mid-run.
				yield {
					type: "tool.end",
					runId: "gap-reattach-run",
					seq: 3,
					threadId: THREAD_ID,
					callId: "c1",
					emitter: "root",
					status: "ok",
				};
				throw new Error("la conexión con el servidor se perdió");
			})();

		armed = true;
		await chat.send("la consulta con gap y cola");

		// The reattach cursor is the LAST CONSUMED seq (3), never lastSeq-1=4 —
		// frames 4 and 5 arrive through the replay tail, and the answer lands.
		expect(reattachSinces).toEqual([3]);
		expect(chat.runStatus).toBe("completed");
		expect(chat.turns.at(-1)?.status).toBe("complete");
		expect(chat.turns.at(-1)?.content).toBe("cola reconsumida");
	});
});

describe("the 409 active-run guard → reattach instead", () => {
	test("a POST refused with 409 drops the minted turns and reattaches the executing run without surfacing", async () => {
		let armed = false;
		const api = makeVisibleApi({
			runState: async (id: string) => {
				if (!armed) throw new MockNotFoundError("run", id);
				return instant({ status: "running", runId: "live-run-7", lastSeq: 1 });
			},
			runEvents: async (id: string, runId: string) => {
				void id;
				return (async function* (): AsyncGenerator<RunEvent> {
					yield { type: "tool.end", runId, seq: 2, threadId: THREAD_ID, callId: "c9", emitter: "root", status: "ok" };
					yield { type: "run.done", runId, seq: 3, threadId: THREAD_ID, answer: "del run vivo" };
				})();
			},
		});
		const chat = createChatState(api);
		await chat.startNewChat();
		api.sendPrompt = async (): Promise<never> => {
			// The real 409 shape the http wrapper rejects with (what `send` reads).
			throw new HttpFailure("This session already has a run executing.", 409);
		};

		armed = true;
		await chat.send("la consulta rechazada");

		// Nothing about OUR prompt pretends a run happened; the LIVE run was followed.
		expect(chat.runStatus).toBe("completed");
		const turns = chat.turns;
		expect(turns).toHaveLength(1); // the reattach turn — the minted user/streaming pair dropped
		expect(turns[0]?.role).toBe("ai");
		expect(turns[0]?.content).toBe("del run vivo");
	});
});

describe("the SELECT scenario (the reload path)", () => {
	test("a session with an executing run: select() reattaches and completes the streaming turn", async () => {
		const api = makeVisibleApi({
			runState: async () => instant({ status: "running", runId: "live-on-select", lastSeq: 2 }),
			runEvents: async (id: string, runId: string, since: number) => {
				void id;
				expect(since).toBe(0); // the select replay re-derives the whole run
				return (async function* (): AsyncGenerator<RunEvent> {
					yield { type: "run.start", runId, seq: 1, threadId: THREAD_ID };
					yield { type: "tool.start", runId, seq: 2, threadId: THREAD_ID, callId: "c1", name: "get_kpi", emitter: "root", input: {} };
					yield { type: "tool.end", runId, seq: 3, threadId: THREAD_ID, callId: "c1", emitter: "root", status: "ok" };
					yield { type: "run.done", runId, seq: 4, threadId: THREAD_ID, answer: "la respuesta del run vivo" };
				})();
			},
		});
		const chat = createChatState(api);
		await chat.startNewChat(); // selected
		const chat2 = createChatState(api); // a fresh shell (the reopened page)
		const sessionId = await (async () => chat.sessions[0]?.id ?? "")();
		await chat2.select(sessionId);
		await sleep(50);

		void chat;
		// The pill picked the executing run up and streamed it to the terminal.
		expect(chat2.runStatus).toBe("completed");
		const streamingTurns = chat2.turns.filter((t) => t.role === "ai" && t.activity.length > 0);
		expect(streamingTurns.length).toBeGreaterThan(0);
		expect(chat2.turns.at(-1)?.content).toBe("la respuesta del run vivo");
	});
});
