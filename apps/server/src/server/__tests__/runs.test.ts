/**
 * The SSE run route: framing, ordering, the terminal, the close — and the pump
 * mechanics (heartbeats on the RAW write, abort cleanup, touch ownership) at
 * the `pumpRunEvents` seam, offline, fake-runtime and fake-target.
 *
 * Route-level tests drive `buildApp` through `app.request()`; hono's stream
 * machinery is real (the response body IS hono's `responseReadable`), so a
 * `reader.cancel()` drives the SAME abort path Bun emits on a client drop.
 * The pump-unit tests use a small fake target with a recorded write log, which
 * is what makes "the heartbeat interval is cleared" OBSERVABLE: a ping that
 * stopped arriving is a cleared interval.
 */

import { describe, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Hono } from "hono";
import type { RunEvent } from "../../agents/run-events";
import type { RunEventSource, ServerDeps } from "../app";
import { buildApp } from "../app";
import { pumpRunEvents, type SseTarget } from "../routes/runs";
import type { RunBufferEntry } from "../run-registry";
import { memorySessionStore } from "./memory-session-store";

const TOKEN = "test-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };

/** `[type, rest]` legs, stamped with ONE runId + ordered seq + threadId — the envelope's own fields. */
function stampedEvents(
	runId: string,
	threadId: string,
	/**
	 * Leg names stay PLAIN strings, not `RunEvent["type"]`: the pump's frame
	 * mechanics are proven against ANY shape a consumer can script — the
	 * delta-named legs (a removed feature's shape) ride exercises of the
	 * serialization surface only, exactly like any other payload word.
	 */
	legs: [string, Record<string, unknown>][],
): RunEvent[] {
	return legs.map(([type, rest], index) => ({ type, runId, threadId, seq: index + 1, ...rest }) as RunEvent);
}

/** A runtime whose every call is recorded, scripted by a prompt/thread → iterable plan. */
interface RuntimeMeter {
	runtime: RunEventSource;
	calls: { prompt: string; threadId: string }[];
}

function scriptedRuntime(plan: (prompt: string, threadId: string) => AsyncIterable<RunEvent>): RuntimeMeter {
	const calls: { prompt: string; threadId: string }[] = [];
	return {
		calls,
		runtime: {
			streamRun(prompt: string, threadId: string): AsyncIterable<RunEvent> {
				calls.push({ prompt, threadId });
				return plan(prompt, threadId);
			},
		},
	};
}

/** A scripted in-order async GENERATOR, Mockito-free: the plan function decides every event. */
function scriptedGenerator(plan: () => Promise<RunEvent[]>): AsyncIterable<RunEvent> {
	return async function* () {
		for (const event of await plan()) {
			yield event;
		}
	}();
}

/** The offline app: the scripted runtime + memory store + a silent title model. */
function makeRunApp(
	runtime: RunEventSource,
	sessions = memorySessionStore(),
): Hono {
	return buildApp({
		runtime,
		sessions,
		readThreadMessages: async () => [],
		reportsDir: "/tmp/agentbi-no-reports",
		plotsDir: "/tmp/agentbi-no-plots",
		token: TOKEN,
		titleModel: { invoke: async () => ({ content: "" }) },
	} satisfies ServerDeps);
}

interface Frame {
	event: string;
	data: string;
}

/** Parse a finished SSE body into frames (a heartbeat comment chunk falls out as `event: "*comment*"`). */
async function sseFrames(res: Response): Promise<Frame[]> {
	const text = await res.text();
	return text
		.split("\n\n")
		.map((chunk) => chunk.trim())
		.filter((chunk) => chunk.length > 0)
		.map((chunk) => {
			const eventLine = chunk.split("\n").find((line) => line.startsWith("event: "));
			const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
			return {
				event: eventLine === undefined ? "*comment*" : eventLine.slice("event: ".length),
				data: dataLine === undefined ? "" : dataLine.slice("data: ".length),
			};
		});
}

/** The POST the story states: `{"prompt": "..."}` over the authed run route. */
function runRequest(prompt: string): RequestInit {
	return { method: "POST", headers: { "content-type": "application/json", ...AUTH }, body: JSON.stringify({ prompt }) };
}

// ---------------------------------------------------------------- pump unit —

/** A fake target recording everything the hono stream would carry, plus the abort trigger. */
function fakeTarget(): SseTarget & { pings(): number; frames: { event: string; data: string }[]; abort(): void } {
	const lines: string[] = [];
	const frames: { event: string; data: string }[] = [];
	const listeners: (() => unknown)[] = [];
	const target: SseTarget = {
		write: async (input: string | Uint8Array): Promise<unknown> => {
			lines.push(typeof input === "string" ? input : new TextDecoder().decode(input));
			return target;
		},
		writeSSE: async (message: { event: string; data: string }): Promise<unknown> => {
			frames.push(message);
			return target;
		},
		onAbort: (listener: () => void | Promise<void>): void => {
			listeners.push(listener);
		},
	};
	return {
		...target,
		frames,
		pings: (): number => lines.filter((line) => line === ": ping\n\n").length,
		abort: (): void => {
			for (const listener of [...listeners]) {
				listener();
			}
		},
	};
}

/**
 * An idle run: run.start emitted now, then a NEVER-resolving fetch (the fake's
 * provider never comes back) — exactly the shape the heartbeat protects.
 */
function idleRun(): { events: AsyncIterable<RunEvent> } {
	const events = stampedEvents("run-1", "t", [
		["run.start", {}],
		["run.done", { answer: "siempre por venir" }],
	]);
	const source = { start: events[0] as RunEvent };
	return {
		events: {
			[Symbol.asyncIterator]: () => {
				let index = 0;
				return {
					next: async (): Promise<IteratorResult<RunEvent>> => {
						if (index === 0) {
							index = 1;
							return { value: source.start, done: false };
						}
						// The idle: a provider that never delivers within this test.
						return new Promise<IteratorResult<RunEvent>>(() => undefined);
					},
				};
			},
		},
	};
}

function runOf(legs: [RunEvent["type"], Record<string, unknown>][]): AsyncIterable<RunEvent> {
	return scriptedGenerator(async () => stampedEvents("run-1", "t", legs));
}

describe("pumpRunEvents — the stream mechanics over a fake target", () => {
	test("heartbeats ride the RAW write while the run idles (scenario 3, offline)", async () => {
		const target = fakeTarget();
		const { events } = idleRun();
		void pumpRunEvents({ target, attachment: { replay: [], live: events }, heartbeatMs: 10 });
		await sleep(45);
		expect(target.pings()).toBeGreaterThanOrEqual(3);
	});

	test("the abort clears the heartbeat (no ping ever arrives afterward) and nothing is written post-drop", async () => {
		const target = fakeTarget();
		const { events } = idleRun();
		void pumpRunEvents({ target, attachment: { replay: [], live: events }, heartbeatMs: 10 });
		await sleep(45); // ⏳ at least one heartbeat gap has fully elapsed
		const pingsAtDrop = target.pings();
		expect(pingsAtDrop).toBeGreaterThanOrEqual(2);
		target.abort();
		await sleep(60);
		// The cleared interval: not one further ping, not one further frame.
		expect(target.pings()).toBe(pingsAtDrop);
		expect(target.frames).toHaveLength(1); // only the run.start frame before the drop
	});

	test("a normal terminal clears the heartbeat too (the finally, not just the abort path)", async () => {
		const target = fakeTarget();
		await pumpRunEvents({
			target,
			attachment: { replay: [], live: runOf([
				["run.start", {}],
				["run.done", { answer: "listo" }],
			]) },
			heartbeatMs: 10,
		});
		// The loop is over — frames in order, terminal last.
		expect(target.frames.map((frame) => frame.event)).toEqual(["run.start", "run.done"]);
		// No lingering interval: the ping count is frozen after the pump returned.
		const pingsAtEnd = target.pings();
		await sleep(40);
		expect(target.pings()).toBe(pingsAtEnd);
	});

	test("run.failed → one terminal frame, no touch, then close", async () => {
		const target = fakeTarget();
		await pumpRunEvents({
			target,
			attachment: { replay: [], live: runOf([
				["run.start", {}],
				["run.failed", { error: "boom" }],
			]) },
			heartbeatMs: 1000,
		});
		expect(target.frames.map((frame) => frame.event)).toEqual(["run.start", "run.failed"]);
	});

	test("the heartbeat is REINSTALLED across the replay→live handoff: pings span the SLOW replay phase AND the SLOW live phase at ONE interval's rate", async () => {
		const target = fakeTarget();
		// A SLOW replay: each writeSSE takes ~25 ms — the replay phase itself
		// outlasts several heartbeat gaps, exactly the wedge window the card
		// names (a missed or double interval across the handoff).
		const slowWriteTarget: SseTarget = {
			...target,
			writeSSE: async (message: { event: string; data: string; id?: string }): Promise<unknown> => {
				await sleep(25);
				return target.writeSSE(message);
			},
		};
		const replayEntry = (type: string, seq: number, rest: Record<string, unknown>): RunBufferEntry => {
			const [event] = stampedEvents("run-1", "t", [[type, rest]]);
			return { seq, type, serialized: JSON.stringify(event) };
		};
		const replay: RunBufferEntry[] = [
			replayEntry("run.start", 1, {}),
			replayEntry("tool.start", 2, { callId: "c1", name: "get_kpi", emitter: "root" }),
			replayEntry("tool.end", 3, { callId: "c1", emitter: "root", status: "ok" }),
		];
		// The live phase then IDLES forever (the protected shape).
		const { events } = idleRun();
		void pumpRunEvents({ target: slowWriteTarget, attachment: { replay, live: events }, heartbeatMs: 5 });
		await sleep(40); // ⏳ mid-replay (3 × 25 ms)
		// Phase 1: the interval was alive THROUGH the whole replay phase.
		const duringReplay = target.pings();
		expect(duringReplay).toBeGreaterThanOrEqual(4);
		await sleep(110); // ⏳ well into the live phase
		// Phase 2: the handoff reinstalled a FRESH interval — pings resumed.
		const duringLive = target.pings();
		expect(duringLive).toBeGreaterThan(duringReplay + 4);
		// ONE interval's rate: ~150 ms at 5 ms ≈ ≤ 40 pings; a doubled tail
		// (the missed-clear wedge) would exceed it.
		expect(duringLive).toBeLessThanOrEqual(40);
	});

	test("breaking on a queue-shaped iterator never wedges: the late terminal is silently dropped", async () => {
		const target = fakeTarget();
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolveGate) => {
			release = resolveGate;
		});
		const first = stampedEvents("run-1", "t", [["run.start", {}]])[0] as RunEvent;
		const terminal = stampedEvents("run-1", "t", [["run.done", { answer: "x" }]])[0] as RunEvent;
		let produced = 0;
		// A hand-written iterator with NO `return()` — exactly what run-stream's
		// EventQueue hands back; the break must not await it forever.
		const events: AsyncIterable<RunEvent> = {
			[Symbol.asyncIterator]: () => ({
				next: async (): Promise<IteratorResult<RunEvent>> => {
					produced += 1;
					if (produced === 1) {
						return { value: first, done: false };
					}
					await gate;
					return { value: terminal, done: false };
				},
			}),
		};
		const pump = pumpRunEvents({ target, attachment: { replay: [], live: events }, heartbeatMs: 1000 });
		await sleep(10); // run.start consumed + written
		expect(target.frames.map((frame) => frame.event)).toEqual(["run.start"]);
		target.abort();
		release();
		await pump;
		// The late terminal was never written; the pump still returned.
		expect(target.frames).toHaveLength(1);
	});
});

// ------------------------------------------------------------------- route —

describe("the SSE run route (offline, fake runtime)", () => {
	test("one RunEvent per frame, in order, exactly one terminal, then close", async () => {
		const sessions = memorySessionStore();
		await sessions.create("thread-1");
		const events = stampedEvents("run-1", "thread-1", [
			["run.start", {}],
			["message.delta", { messageId: "m1", text: "Hola," }],
			["message.delta", { messageId: "m1", text: " mundo" }],
			["tool.start", { callId: "c1", name: "list_kpis", emitter: "root" }],
			["tool.end", { callId: "c1", emitter: "root", status: "ok" }],
			["subagent.start", { name: "domain-comercial" }],
			["subagent.end", { name: "domain-comercial", status: "ok" }],
			["run.done", { answer: "La respuesta final" }],
		]);
		const { runtime, calls } = scriptedRuntime(() => scriptedGenerator(async () => events));
		const app = makeRunApp(runtime, sessions);
		const res = await app.request("/api/sessions/thread-1/runs", runRequest("cuantos pedidos"));
		expect(res.status).toBe(200);
		// The SSE response shape, hono's own headers.
		expect(res.headers.get("content-type")).toBe("text/event-stream");
		expect(res.headers.get("cache-control")).toBe("no-cache");

		const frames = await sseFrames(res);
		expect(frames.map((frame) => frame.event)).toEqual([
			"run.start",
			"message.delta",
			"message.delta",
			"tool.start",
			"tool.end",
			"subagent.start",
			"subagent.end",
			"run.done",
		]);
		// The frame carries the WHOLE envelope as data — a consumer needs no extra state.
		const done = JSON.parse(frames[frames.length - 1]?.data ?? "") as {
			type: string;
			answer: string;
			threadId: string;
			seq: number;
		};
		expect(done.type).toBe("run.done");
		expect(done.answer).toBe("La respuesta final");
		expect(done.threadId).toBe("thread-1");
		expect(done.seq).toBe(8);
		// The run addressed the session's OWN thread id.
		expect(calls).toEqual([{ prompt: "cuantos pedidos", threadId: "thread-1" }]);
	});

	test("run.done → the terminal OWNER (the REGISTRY driver) touches with the ANSWER; a failed run touches nothing and still closes", async () => {
		// Done run: the lastMessage is the answer, never the prompt.
		const sessions = memorySessionStore();
		await sessions.create("thread-1");
		const events = stampedEvents("run-1", "thread-1", [
			["run.start", {}],
			["run.done", { answer: "respuesta final" }],
		]);
		const app = makeRunApp(scriptedRuntime(() => scriptedGenerator(async () => events)).runtime, sessions);
		const res = await app.request("/api/sessions/thread-1/runs", runRequest("cuantos pedidos"));
		const frames = await sseFrames(res);
		expect(frames.at(-1)?.event).toBe("run.done");
		expect((await sessions.get("thread-1"))?.lastMessage).toBe("respuesta final");

		// Failed run: row untouched, stream closes with its failure frame.
		await sessions.create("thread-2");
		const failedEvents = stampedEvents("run-2", "thread-2", [
			["run.start", {}],
			["run.failed", { error: "boom" }],
		]);
		const failingApp = makeRunApp(
			scriptedRuntime(() => scriptedGenerator(async () => failedEvents)).runtime,
			sessions,
		);
		const res2 = await failingApp.request("/api/sessions/thread-2/runs", runRequest("otra pregunta"));
		const failureFrames = await sseFrames(res2);
		expect(failureFrames.map((frame) => frame.event)).toEqual(["run.start", "run.failed"]);
		expect(((await sessions.get("thread-2"))?.lastMessage as string | null) ?? null).toBe(null);
	});

	test("heartbeats BETWEEN frames at the route level: the injected heartbeatMs drives real `: ping` comments while the run idles (scenario 3)", async () => {
		// The knob exists so a suite can observe the heartbeat without a
		// wall-clock minute — this is the ONE route-level test that exercises it:
		// the runtime emits run.start, stalls PAST several heartbeat gaps, then
		// emits run.done, and the body is read incrementally (hono's real stream).
		const sessions = memorySessionStore();
		await sessions.create("thread-1");
		const events = stampedEvents("run-1", "thread-1", [
			["run.start", {}],
			["run.done", { answer: "final" }],
		]);
		const start = events[0] as RunEvent;
		const done = events[1] as RunEvent;
		const runtime: RunEventSource = {
			streamRun: async function* (): AsyncGenerator<RunEvent> {
				yield start;
				await sleep(120); // the idle: ~12 heartbeat gaps elapse before the terminal
				yield done;
			},
		};
		const app = buildApp({
			runtime,
			sessions,
			readThreadMessages: async () => [],
			reportsDir: "/tmp/agentbi-no-reports",
			plotsDir: "/tmp/agentbi-no-plots",
			token: TOKEN,
			titleModel: { invoke: async () => ({ content: "" }) },
			heartbeatMs: 10, // the deliberate test plumbing
		} satisfies ServerDeps);
		const res = await app.request("/api/sessions/thread-1/runs", runRequest("cuantos pedidos"));
		expect(res.status).toBe(200);
		// Read the body to its close (the terminal closes it), then assert the
		// ORDER the bytes prove: the comment line sat BETWEEN the two frames.
		const text = await res.text();
		const atStart = text.indexOf("event: run.start");
		const atPing = text.indexOf(": ping");
		const atDone = text.indexOf("event: run.done");
		expect(atStart).toBeGreaterThanOrEqual(0);
		expect(atPing).toBeGreaterThan(atStart);
		expect(atPing).toBeLessThan(atDone);
	});

	test("a second POST on an ACTIVE run → 409 with the active runId; the graph ran ONCE (the new guard)", async () => {
		const sessions = memorySessionStore();
		await sessions.create("thread-9");
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolveGate) => {
			release = resolveGate;
		});
		const runtime: RunEventSource = {
			streamRun: async function* (): AsyncGenerator<RunEvent> {
				yield stampedEvents("run-1", "thread-9", [["run.start", {}]])[0] as RunEvent;
				await gate;
				yield stampedEvents("run-1", "thread-9", [["run.done", { answer: "x" }]])[0] as RunEvent;
			},
		};
		const app = makeRunApp(runtime, sessions);
		const first = await app.request("/api/sessions/thread-9/runs", runRequest("una"));
		expect(first.status).toBe(200);
		const second = await app.request("/api/sessions/thread-9/runs", runRequest("otra"));
		expect(second.status).toBe(409);
		const body = (await second.json()) as { error: string; runId: string };
		expect(body.error).toContain("run executing");
		expect(typeof body.runId).toBe("string"); // the ACTIVE run's id — the reattach cursor source
		release();
	});

	test("the 409 guard is an ATOMIC claim: two near-simultaneous POSTs start the graph ONCE; the loser eats 409", async () => {
		// The registry's `start` rejects (typed) on an unsettled record, so the
		// check-then-act window the route's awaited titling opens cannot start
		// a second graph run: both POSTs pass the pre-check, one claims start
		// synchronously, the loser maps the typed rejection to the 409 face.
		const sessions = memorySessionStore();
		await sessions.create("thread-10");
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolveGate) => {
			release = resolveGate;
		});
		const runtime = scriptedRuntime((): AsyncIterable<RunEvent> =>
			(async function* (): AsyncGenerator<RunEvent> {
				yield stampedEvents("run-1", "thread-10", [["run.start", {}]])[0] as RunEvent;
				// The gated gap: the winning run stays unsettled across the race.
				await gate;
				yield stampedEvents("run-1", "thread-10", [["run.done", { answer: "una sola vez" }]])[0] as RunEvent;
			})(),
		);
		const app = makeRunApp(runtime.runtime, sessions);
		const first = app.request("/api/sessions/thread-10/runs", runRequest("una"));
		// The second POST races in WITHOUT the first having finished — the
		// claimed window spans the awaited sessions.get + titling of both.
		const second = app.request("/api/sessions/thread-10/runs", runRequest("otra"));
		await sleep(10);
		release();
		const settled = await Promise.all([first, second]);
		const statuses = [settled[0]?.status, settled[1]?.status].sort();
		expect(statuses).toEqual([200, 409]);
		const loser = settled[0]?.status === 409 ? settled[0] : settled[1];
		const body = (await (loser as Response).json()) as { error: string; runId: string };
		expect(body.error).toContain("run executing");
		expect(typeof body.runId).toBe("string");
		// The pin the old test only CLAIMED: the graph ran exactly once.
		expect(runtime.calls).toHaveLength(1);
	});

	test("unknown session → 404 BEFORE streaming; the runtime is never asked", async () => {
		const { runtime, calls } = scriptedRuntime(() => scriptedGenerator(async () => []));
		const app = makeRunApp(runtime);
		const res = await app.request("/api/sessions/ghost/runs", runRequest("cuantos pedidos"));
		expect(res.status).toBe(404);
		expect(((await res.json()) as { error: string }).error).toContain("ghost");
		expect(calls).toEqual([]);
	});

	test("the zod validator fires before the route: a missing prompt is a 400 even for an unknown session", async () => {
		const { runtime, calls } = scriptedRuntime(() => scriptedGenerator(async () => []));
		const app = makeRunApp(runtime);
		const res = await app.request("/api/sessions/ghost/runs", {
			method: "POST",
			headers: { "content-type": "application/json", ...AUTH },
			body: JSON.stringify({}),
		});
		expect(res.status).toBe(400);
		expect(calls).toEqual([]);
	});

	test("abort mid-stream (route level): the drop stops the writes, the run STILL runs to its terminal, the loop unwinds", async () => {
		const sessions = memorySessionStore();
		await sessions.create("thread-1");
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolveGate) => {
			release = resolveGate;
		});
		let unwound = false;
		const events = stampedEvents("run-1", "thread-1", [
			["run.start", {}],
			["run.done", { answer: "la respuesta de fondo" }],
		]);
		const runtime: RunEventSource = {
			// A generator: an abort-break lands here through the for-await's
			// implicit .return(), so the generator's own finally is the drop
			// unwound (card 2's drop-safety, observed).
			streamRun: async function* (): AsyncGenerator<RunEvent> {
				const around = events[0] as RunEvent;
				const terminal = events[1] as RunEvent;
				try {
					yield around; // run.start — consumed and written
					await gate; // the slow provider idles here
					yield terminal; // run.done — arrives AFTER the drop; never written
				} finally {
					unwound = true; // the loop's break unwinds the generator here
				}
			},
		};
		const app = makeRunApp(runtime, sessions);
		const res = await app.request("/api/sessions/thread-1/runs", runRequest("cuantos pedidos"));
		const reader = res.body?.getReader();
		expect(reader).toBeDefined();
		const first = await reader?.read();
		expect(first?.done).toBe(false);
		// Client drop: Bun cancels the response body — hono aborts the stream,
		// which is exactly the cleanup path our pump cleared the timer through.
		await reader?.cancel();
		release();
		await sleep(20);
		// The run was NEVER aborted (card 2: no AbortSignal exists) — its events
		// arrived server-side; only the socket went away. The terminal landed in
		// the registry regardless, and the DRIVER's terminal bookkeeping touched
		// the row with the ANSWER — once, zero consumers included (the pushed
		// run-visibility ownership: touch is the driver's, not the pump's).
		expect(unwound).toBe(true);
		expect((await sessions.get("thread-1"))?.lastMessage ?? null).toBe("la respuesta de fondo");
	});
});
