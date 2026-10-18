/**
 * The run-visibility routes, offline (run-visibility card, slices 1+2):
 * `GET /api/sessions/:id/run` (the state contract) and
 * `GET /api/sessions/:id/run/events?runId=&since=` (reattach: the buffered
 * replay tail → live continuation handoff, cursor/runId mismatch 409, the
 * abort-detach that never touches the run, and — the serve-level pin — the
 * Bun idle timer ZEROED exactly like the POST route's header documents, proven
 * through hono's env).
 */

import { describe, expect, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Hono } from "hono";
import type { ServerDeps } from "../app";
import { buildApp } from "../app";
import { memorySessionStore } from "./memory-session-store";

const TOKEN = "test-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };

interface Frame {
	event: string;
	id: string | undefined;
	data: string;
}

/** Parse a finished SSE body into frames (`id:` reads off the frame; a comment chunk is `event: "*comment*"`). */
async function sseFrames(res: Response): Promise<Frame[]> {
	const text = await res.text();
	return text
		.split("\n\n")
		.map((chunk) => chunk.trim())
		.filter((chunk) => chunk.length > 0)
		.map((chunk) => {
			const lines = chunk.split("\n");
			const eventLine = lines.find((line) => line.startsWith("event: "));
			const dataLine = lines.find((line) => line.startsWith("data: "));
			const idLine = lines.find((line) => line.startsWith("id: "));
			return {
				event: eventLine === undefined ? "*comment*" : eventLine.slice("event: ".length),
				data: dataLine === undefined ? "" : dataLine.slice("data: ".length),
				id: idLine === undefined ? undefined : idLine.slice("id: ".length),
			};
		});
}

function runRequest(prompt: string): RequestInit {
	return { method: "POST", headers: { "content-type": "application/json", ...AUTH }, body: JSON.stringify({ prompt }) };
}

/** Ensure a session row exists first (the store's POST /api/sessions, offline). */
async function ensureSession(app: Hono, id: string): Promise<void> {
	const res = await app.request("/api/sessions", {
		method: "POST",
		headers: { "content-type": "application/json", ...AUTH },
		body: JSON.stringify({ id }),
	});
	expect([201, 409]).toContain(res.status); // a suite-armed store may already hold the row
}

import type { RunEventDraft } from "../../agents/run-events";

interface ScriptedPlan {
	/** The legs this runtime plays, in emit order, for every call. */
	legs: [string, Record<string, unknown>][];
	/** Optional gap: ms of idle BETWEEN two leg indices (index i's left value is the pre-gap pause). */
	pauses?: Record<number, number>;
}

/** A runtime that plays the scripted series per call — offline, no hono needed beyond hono's app. */
function scripted(plan: ScriptedPlan): ServerDeps["runtime"] {
	return {
		streamRun: (_prompt: string, _threadId: string) =>
			(async function* () {
				const legs = plan.legs;
				for (let index = 0; index < legs.length; index += 1) {
					const pause = plan.pauses?.[index];
					if (pause === -1) {
						// The deliberate never-returns idle for ACTIVE-run tests
						// (no timer held; the await can never settle here).
						await new Promise<never>(() => undefined);
					}
					if (pause !== undefined) {
						await sleep(pause);
					}
					yield { type: legs[index]?.[0], ...legs[index]?.[1] } as { type: string } as RunEventDraft;
				}
			})(),
	};
}

function makeApp(plan: ScriptedPlan): { app: Hono; sessions: ReturnType<typeof memorySessionStore> } {
	const sessions = memorySessionStore();
	const app = buildApp({
		runtime: scripted(plan),
		sessions,
		readThreadMessages: async () => [],
		reportsDir: "/tmp/agentbi-no-reports",
		plotsDir: "/tmp/agentbi-no-plots",
		token: TOKEN,
		titleModel: { invoke: async () => ({ content: "" }) },
	} satisfies ServerDeps);
	return { app, sessions };
}

/** Complete run: the full vocabulary, zero-length legs. */
const COMPLETE_RUN: ScriptedPlan = {
	legs: [
		["run.start", {}],
		["tool.start", { callId: "c1", name: "list_kpis", emitter: "root" }],
		["tool.end", { callId: "c1", emitter: "root", status: "ok" }],
		["run.done", { answer: "la respuesta final" }],
	],
};

describe("GET /api/sessions/:id/run — the state contract", () => {
	test("404 when no run exists for the session", async () => {
		const { app } = makeApp(COMPLETE_RUN);
		const none = await app.request("/api/sessions/nobody/run", { headers: AUTH });
		expect(none.status).toBe(404);
		expect(((await none.json()) as { error: string }).error).toContain("No run");
	});

	test("an ACTIVE run answers 200 running with runId + ISO instants + lastSeq; error absent while running", async () => {
		// pause -1 = the deliberate never-returns idle (no timer held)
		const { app } = makeApp({ legs: [["run.start", {}], ["run.done", {}]], pauses: { 1: -1 } });
		await ensureSession(app, "s-a");
		await app.request("/api/sessions/s-a/runs", runRequest("hola"));
		await sleep(5);
		const active = await app.request("/api/sessions/s-a/run", { headers: AUTH });
		expect(active.status).toBe(200);
		const state = (await active.json()) as {
			status: string;
			runId: string;
			startedAt: string;
			lastProgressAt: string;
			lastSeq: number;
		};
		expect(state.status).toBe("running");
		expect(state.runId).toMatch(/[0-9a-f-]{20,}/);
		expect(Number.isNaN(Date.parse(state.startedAt))).toBe(false);
		expect(Number.isNaN(Date.parse(state.lastProgressAt))).toBe(false);
		expect(state.lastSeq).toBe(1);
	});

	test("a settled run keeps its terminal readable (the TTL record): done with lastSeq, no error", async () => {
		const { app } = makeApp(COMPLETE_RUN);
		await ensureSession(app, "s-done");
		await app.request("/api/sessions/s-done/runs", runRequest("hola"));
		await sleep(5);
		const state = (await (await app.request("/api/sessions/s-done/run", { headers: AUTH })).json()) as {
			status: string;
			lastSeq: number;
			error?: string;
		};
		expect(state.status).toBe("done");
		expect(state.lastSeq).toBe(4);
		expect(state.error).toBeUndefined();
	});
});

describe("GET /api/sessions/:id/run/events — the reattach route", () => {
	test("unknown session -> 404; wrong runId -> 409; missing runId -> 400 (all before streaming)", async () => {
		const { app } = makeApp({ legs: [["run.start", {}], ["run.done", {}]], pauses: { 1: -1 } });
		await ensureSession(app, "s-a");
		await app.request("/api/sessions/s-a/runs", runRequest("hola"));
		await sleep(5);

		const ghost = await app.request("/api/sessions/ghost/run/events?runId=x", { headers: AUTH });
		expect(ghost.status).toBe(404);

		const mismatch = await app.request("/api/sessions/s-a/run/events?runId=other-run", { headers: AUTH });
		expect(mismatch.status).toBe(409);
		expect(((await mismatch.json()) as { error: string }).error).toContain("does not match");

		const missingRunId = await app.request("/api/sessions/s-a/run/events", { headers: AUTH });
		expect(missingRunId.status).toBe(400); // the query validator's, before any streaming
	});

	test("idle-zero pinned: BOTH SSE routes zero Bun's idle timer through c.env (the serve-level load-bearing step)", async () => {
		const { app } = makeApp({ legs: [["run.start", {}], ["run.done", {}]], pauses: { 1: -1 } });
		await ensureSession(app, "s-idle");
		// Hono's `app.request(input, init, Env)` IS how Bun's Server reaches the route (c.env).
		const zeroed: string[] = [];
		const serveEnv = {
			timeout: (request: Request, seconds: number): void => {
				void request;
				zeroed.push(String(seconds));
			},
		};
		// (1) The POST route's step (runs.ts's header documents it).
		await app.request("/api/sessions/s-idle/runs", runRequest("hola"), serveEnv);
		await sleep(5);
		// (2) The reattach route's SAME step — with the record's REAL runId so
		// the ride gets as far as the stream (the 409 path is before it).
		const state = (await (await app.request("/api/sessions/s-idle/run", { headers: AUTH })).json()) as {
			runId: string;
		};
		await app.request(`/api/sessions/s-idle/run/events?runId=${state.runId}`, { headers: AUTH }, serveEnv);
		expect(zeroed.length).toBe(2); // POST + reattach, each zeroed exactly once
		expect(zeroed.every((seconds) => seconds === "0")).toBe(true);
	});

	test("reattach on a settled run: the buffered tail with `id:` cursors arrives in order, stream closes", async () => {
		const { app } = makeApp(COMPLETE_RUN);
		await ensureSession(app, "s-reattach");
		await app.request("/api/sessions/s-reattach/runs", runRequest("hola"));
		await sleep(5);
		const state = (await (await app.request("/api/sessions/s-reattach/run", { headers: AUTH })).json()) as {
			runId: string;
			lastSeq: number;
		};
		const reattached = await app.request(
			`/api/sessions/s-reattach/run/events?runId=${state.runId}&since=2`,
			{ headers: AUTH },
		);
		expect(reattached.status).toBe(200);
		expect(reattached.headers.get("content-type")).toBe("text/event-stream");
		const frames = await sseFrames(reattached);
		// The replay tail: ONLY frames newer than the cursor, in order.
		expect(frames.map((frame) => frame.event)).toEqual(["tool.end", "run.done"]);
		expect(frames[0]?.id).toBe("3");
		expect(frames[1]?.id).toBe("4");
		// The frame's data carries the WHOLE envelope (same as the POST frames).
		const tail = JSON.parse(frames.at(-1)?.data ?? "{}") as { type: string; runId: string; seq: number };
		expect(tail.type).toBe("run.done");
		expect(tail.runId).toBe(state.runId);
		expect(tail.seq).toBe(4);
	});

	test("reattach MID-RUN + TWO consumers: live frames after the attach, one abort never breaks the run", async () => {
		const sessions = memorySessionStore();
		const gates: (() => void)[] = [];
		const runtime: ServerDeps["runtime"] = {
			streamRun: () =>
				(async function* (): AsyncGenerator<{ type: string; [k: string]: unknown }> {
					yield { type: "run.start" };
					await new Promise<void>((ok) => gates.push(ok));
					yield { type: "tool.end", callId: "c1", emitter: "root", status: "ok" };
					await new Promise<void>((ok) => gates.push(ok));
					yield { type: "run.done", answer: "fin" };
				})() as never,
		};
		const app = buildApp({
			runtime,
			sessions,
			readThreadMessages: async () => [],
			reportsDir: "/tmp/agentbi-no-reports",
			plotsDir: "/tmp/agentbi-no-plots",
			token: TOKEN,
			titleModel: { invoke: async () => ({ content: "" }) },
			heartbeatMs: 20, // visible heartbeat cadence for the idle windows
		} satisfies ServerDeps);
		await ensureSession(app, "s-mid");
		// Consumer 1 (the POST stream) holds the connection open.
		const primary = await app.request("/api/sessions/s-mid/runs", runRequest("hola"));
		const primaryReader = primary.body?.getReader();
		expect((await primaryReader?.read())?.done).toBe(false); // run.start bytes
		// Consumer 2 reattaches MID-RUN (since = the last seq consumer 1 saw).
		const state = (await (await app.request("/api/sessions/s-mid/run", { headers: AUTH })).json()) as {
			runId: string;
			lastSeq: number;
		};
		const reattached = await app.request(
			`/api/sessions/s-mid/run/events?runId=${state.runId}&since=${state.lastSeq}`,
			{ headers: AUTH },
		);
		expect(reattached.status).toBe(200);
		const reattachReader = reattached.body?.getReader();
		// Consumer 2 ABORTS first (mid-idle) — the classic reload-over-a-live-run drop.
		await reattachReader?.cancel();
		await sleep(20);
		// The run continues; consumer 1 still attached. Release gate 1: tool.end.
		gates[0]?.();
		await sleep(30);
		// Release gate 2: run.done settles the whole record.
		gates[1]?.();
		// Drain consumer 1 via its reader to the end: tool.end, run.done (heartbeats
		// rode the idle windows), then the close — the aborted reattach consumer's
		// absence changed nothing in the run or in this consumer's stream.
		const primaryText = await (async (): Promise<string> => {
			const decoder = new TextDecoder();
			let text = "";
			if (primaryReader !== undefined) {
				while (true) {
					const chunk = await primaryReader.read();
					if (chunk.done) break;
					text += decoder.decode(chunk.value, { stream: true });
				}
			}
			return text;
		})();
		expect(primaryText).toContain("event: tool.end");
		expect(primaryText).toContain("event: run.done");
		expect(primaryText).toContain(": ping");
		// The registry touched the row once (terminal bookkeeping, not an aborted pump's).
		expect((await sessions.get("s-mid"))?.lastMessage).toBe("fin");
	});
});
