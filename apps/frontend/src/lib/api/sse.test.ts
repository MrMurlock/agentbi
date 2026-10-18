/**
 * The slice-3 SSE suite, over fake fetches whose 200 Response bodies are
 * hand-built `ReadableStream`s — no network and no server code (the client is
 * tested against shapes copied with pointer comments, never against the
 * server's). The framing the suite probes is exactly the writer's:
 * `event: <type>\n` + `data: <JSON whole envelope>` + `\n\n` with raw
 * `: ping\n\n` comments every heartbeat (apps/server/src/server/routes/runs.ts
 * pumpRunEvents). Pins the card's client rows: frames split MID-LINE across
 * chunks survive, CRLF is tolerated, ping comments are both skipped AND
 * clocked (the injected tiny threshold), no-terminal end-of-stream and
 * heartbeat silence THROW, the one terminal ends the iterator, and the
 * 404-before-stream rejects through the wrapper before the promise resolves.
 */

import { describe, expect, test } from "bun:test";
import { createHttp } from "./http.js";
import { createSseApi, DEFAULT_HEARTBEAT_TIMEOUT_MS } from "./sse.js";
import type { RunEvent } from "./types.js";

/** Relative-time planned actions on a hand-built ReadableStream. */
interface PlannedAction {
	/** ms after the PREVIOUS action (the plan accumulates absolute times from these). */
	atMs: number;
	kind: "chunk" | "close" | "error";
	text?: string;
}

/** A planned stream: every action is scheduled in `start` and guarded — a cancelled stream must not crash a lingering timer. */
function plannedStream(plan: PlannedAction[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			let elapsed = 0;
			for (const action of plan) {
				elapsed += action.atMs;
				if (action.kind === "chunk") {
					const bytes = encoder.encode(action.text ?? "");
					setTimeout(() => {
						try {
							controller.enqueue(bytes);
						} catch {
							// the stream was cancelled mid-plan — nothing to deliver.
						}
					}, elapsed);
				} else if (action.kind === "close") {
					setTimeout(() => {
						try {
							controller.close();
						} catch {
							// already cancelled/closed — the consumer left first.
						}
					}, elapsed);
				} else {
					setTimeout(() => {
						try {
							controller.error(new Error("planned transport death"));
						} catch {
							// the stream already cancelled with the consumer gone.
						}
					}, elapsed);
				}
			}
		},
	});
}

interface RecordedCall {
	url: string;
	init: RequestInit;
}

/** A fake fetch answering the run route with the planned stream as its 200 body, recording the request. */
function sseFetch(body: ReadableStream<Uint8Array> | null, calls: RecordedCall[]): typeof fetch {
	const impl = (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
		calls.push({ url: String(url), init: init ?? {} });
		return Promise.resolve(body === null ? new Response(null, { status: 200 }) : new Response(body, { status: 200 }));
	};
	return impl as unknown as typeof fetch;
}

/** The full wiring under test: the real wrapper over the fake fetch, the SSE client over it. */
function makeSseApi(body: ReadableStream<Uint8Array> | null, heartbeatTimeoutMs?: number) {
	const calls: RecordedCall[] = [];
	const http = createHttp({
		fetchFn: sseFetch(body, calls),
		tokenSource: (): string | null => "test-token-123",
		onUnauthorized: () => {},
	});
	return { sse: createSseApi({ http, ...(heartbeatTimeoutMs !== undefined ? { heartbeatTimeoutMs } : {}) }), calls };
}

/** Exact server writer framing: `event: <type>` + `data: <JSON whole envelope>` + `\n\n`. */
function frame(event: RunEvent): string {
	return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** The server's raw heartbeat comment frame (pumpRunEvents writes `: ping\n\n` on a raw write). */
const PING = ": ping\n\n";

/** [verbatim copies · types.ts RunEvent] — typed, so a field drift fails here first. */
const START: RunEvent = { type: "run.start", runId: "r1", seq: 1, threadId: "t1" };
const TOOL: RunEvent = { type: "tool.start", runId: "r1", seq: 2, threadId: "t1", callId: "c1", name: "get_kpi", emitter: "root" };
const DONE: RunEvent = { type: "run.done", runId: "r1", seq: 3, threadId: "t1", answer: "hola mundo" };
const FAILED: RunEvent = { type: "run.failed", runId: "r1", seq: 4, threadId: "t1", error: "boom" };

/** Consume the iterable to natural-or-thrown end, recording both faces. */
async function collect(iterable: AsyncIterable<RunEvent>): Promise<{ events: RunEvent[]; failure: unknown }> {
	const events: RunEvent[] = [];
	try {
		for await (const event of iterable) {
			events.push(event);
		}
		return { events, failure: undefined };
	} catch (failure: unknown) {
		return { events, failure };
	}
}

describe("createSseApi · the seam call", () => {
	test("resolves with an iterable at headers; the POST carries the prompt, bearer and the run path", async () => {
		const { sse, calls } = makeSseApi(plannedStream([{ atMs: 1, kind: "close" }]));
		const run = await sse.sendPrompt("sess-1", "hola");
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe("/api/sessions/sess-1/runs");
		expect(calls[0]?.init.method).toBe("POST");
		expect((calls[0]?.init.headers as Headers).get("Authorization")).toBe("Bearer test-token-123");
		expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ prompt: "hola" });
		const { failure } = await collect(run);
		expect((failure as Error).message).toBe("El flujo terminó sin un evento terminal (run.done / run.failed).");
	});

	test("404-before-stream (unknown session) rejects before resolving — the wrapper's verdict, no iterator", async () => {
		const calls: RecordedCall[] = [];
		const http = createHttp({
			fetchFn: ((): Promise<Response> => {
				calls.push({ url: "", init: {} });
				return Promise.resolve(new Response(JSON.stringify({ error: "No session 'nope'." }), { status: 404 }));
			}) as unknown as typeof fetch,
			tokenSource: (): string | null => "test-token-123",
			onUnauthorized: () => {},
		});
		const sse = createSseApi({ http });
		await expect(sse.sendPrompt("nope", "hola")).rejects.toThrow("No session 'nope'.");
	});

	test("a streamless 200 cannot feed the iterable: honest throw, no invented empty series", async () => {
		const { sse } = makeSseApi(null);
		// The streamless body would never feed the iterator: sendPrompt itself rejects.
		await expect(sse.sendPrompt("sess-1", "hola")).rejects.toThrow(
			"La respuesta no trae un cuerpo de flujo para los eventos.",
		);
	});
});

describe("createSseApi · the typed yields (happy path)", () => {
	test("yields the union in order; pings are skipped, post-terminal frames are ignored, end is clean", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			{ atMs: 2, kind: "chunk", text: PING },
			{ atMs: 2, kind: "chunk", text: frame(TOOL) },
			{ atMs: 2, kind: "chunk", text: frame(DONE) },
			// After the terminal: whatever the pump still flushes is ignored.
			{ atMs: 80, kind: "chunk", text: frame(TOOL) },
			{ atMs: 80, kind: "chunk", text: PING },
			{ atMs: 80, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		await expect(collect(await sse.sendPrompt("sess-1", "hola"))).resolves.toEqual({
			events: [START, TOOL, DONE],
			failure: undefined,
		});
	});

	test("run.failed is a terminal yield, not a rejection — the honest-interrupted surface belongs to chat state", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			{ atMs: 2, kind: "chunk", text: frame(FAILED) },
			{ atMs: 30, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		await expect(collect(await sse.sendPrompt("sess-1", "hola"))).resolves.toEqual({
			events: [START, FAILED],
			failure: undefined,
		});
	});

	test("frames split MID-LINE across chunks survive the boundary (the silent hand-rolled failure class)", async () => {
		const whole = frame(START) + frame(TOOL) + frame(DONE);
		const pieces: PlannedAction[] = [];
		for (let offset = 0; offset < whole.length; offset += 7) {
			pieces.push({ atMs: 1, kind: "chunk", text: whole.slice(offset, offset + 7) });
		}
		pieces.push({ atMs: 60, kind: "close" });
		const stream = plannedStream(pieces);
		const { sse } = makeSseApi(stream);
		await expect(collect(await sse.sendPrompt("sess-1", "hola"))).resolves.toEqual({
			events: [START, TOOL, DONE],
			failure: undefined,
		});
	});

	test("CRLF framing is tolerated end to end (\\r\\n line endings + \\r\\n blank line)", async () => {
		const crlf = (frame(START) + PING + frame(DONE)).replace(/\n/g, "\r\n");
		const stream = plannedStream([{ atMs: 1, kind: "chunk", text: crlf }, { atMs: 20, kind: "close" }]);
		const { sse } = makeSseApi(stream);
		await expect(collect(await sse.sendPrompt("sess-1", "hola"))).resolves.toEqual({
			events: [START, DONE],
			failure: undefined,
		});
	});

	test("multi-line data joins per spec (the parser's job; the server sends single-line)", async () => {
		const multiLine = [
			"event: tool.start\n",
			'data: {"type":"tool.start","runId":"r1","seq":2,"threadId":"t1","callId":"c1",\n',
			'data: "name":"get_kpi","emitter":"root"}\n\n',
		].join("");
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: multiLine.slice(0, 40) },
			{ atMs: 1, kind: "chunk", text: multiLine.slice(40) + frame(DONE) },
			{ atMs: 20, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		await expect(collect(await sse.sendPrompt("sess-1", "hola"))).resolves.toEqual({
			events: [TOOL, DONE],
			failure: undefined,
		});
	});

	test("unknown type values are SKIPPED, never guessed into shape (the union is closed)", async () => {
		const unknown = "event: future.extern\ndata: {\"type\":\"future.extern\"}\n\n";
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			{ atMs: 1, kind: "chunk", text: unknown },
			{ atMs: 1, kind: "chunk", text: PING },
			{ atMs: 1, kind: "chunk", text: frame(DONE) },
			{ atMs: 60, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		await expect(collect(await sse.sendPrompt("sess-1", "hola"))).resolves.toEqual({
			events: [START, DONE],
			failure: undefined,
		});
	});
});

describe("createSseApi · the death paths", () => {
	test("end-of-stream WITHOUT a terminal throws — the interrupted presentation is chat state's job", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			{ atMs: 2, kind: "chunk", text: frame(TOOL) },
			{ atMs: 30, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		const { events, failure } = await collect(await sse.sendPrompt("sess-1", "hola"));
		expect(events).toEqual([START, TOOL]);
		expect(String((failure as Error)?.message)).toMatch(/terminó sin un evento terminal/);
	});

	test("silence beyond the injected heartbeat threshold throws the stream-death path (a STILL-OPEN stream)", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			// no pings, no close: the pump is wedged and the timer remains.
			{ atMs: 5, kind: "chunk", text: frame(TOOL) },
		]);
		const { sse } = makeSseApi(stream, 15);
		const { events, failure } = await collect(await sse.sendPrompt("sess-1", "hola"));
		expect(events).toEqual([START, TOOL]);
		expect((failure as Error)?.message).toBe("No llegaron datos ni latidos durante 15 ms: el flujo se considera muerto.");
	});

	test("pings reset the clock on each arrival: silence between pings far exceeds the threshold without dying", async () => {
		const pings: PlannedAction[] = Array.from({ length: 12 }, (): PlannedAction => ({ atMs: 4, kind: "chunk", text: PING }));
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			...pings,
			{ atMs: 4, kind: "close" },
		]);
		const { sse } = makeSseApi(stream, 10);
		const { events, failure } = await collect(await sse.sendPrompt("sess-1", "hola"));
		expect(events).toEqual([START]);
		// The death is the END-OF-STREAM one (no terminal), NOT a heartbeat expiry — the clock was reset ~12 times.
		expect(String((failure as Error)?.message)).toMatch(/terminó sin un evento terminal/);
	});

	test("a non-decodable data frame throws (a broken dialect, not skippable noise); sound frames before it are still delivered", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			{ atMs: 1, kind: "chunk", text: "event: tool.start\ndata: {oops\n\n" },
			{ atMs: 30, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		const { events, failure } = await collect(await sse.sendPrompt("sess-1", "hola"));
		expect(events).toEqual([START]);
		expect(String((failure as Error)?.message)).toMatch(/no se pudo decodificar/);
	});

	test("a non-object payload is the same broken-dialect throw (an envelope must carry type)", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: "event: tool.start\ndata: [1,2,3]\n\n" },
			{ atMs: 20, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		const { events, failure } = await collect(await sse.sendPrompt("sess-1", "hola"));
		expect(events).toEqual([]);
		expect(String((failure as Error)?.message)).toMatch(/no es el evento esperado/);
	});

	test("a parser-level dialect break (unknown SSE field) fails the stream — fail, never silently retry", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: "oops: field\n\n" },
			{ atMs: 20, kind: "close" },
		]);
		const { sse } = makeSseApi(stream);
		const { events, failure } = await collect(await sse.sendPrompt("sess-1", "hola"));
		expect(events).toEqual([]);
		expect((failure as Error)?.name).toBe("ParseError");
	});

	test("a mid-read transport error propagates as the stream failure (the pump errored under us)", async () => {
		const stream = plannedStream([
			{ atMs: 1, kind: "chunk", text: frame(START) },
			{ atMs: 2, kind: "error" },
		]);
		const { sse } = makeSseApi(stream);
		const { events, failure } = await collect(await sse.sendPrompt("sess-1", "hola"));
		expect(events).toEqual([START]);
		expect(String((failure as Error)?.message)).toMatch(/planned transport death/);
	});
});

describe("createSseApi · heartbeat constants", () => {
	test("the production default is 3 × the server's 15s cadence, injectable for the suites", () => {
		expect(DEFAULT_HEARTBEAT_TIMEOUT_MS).toBe(45_000);
		const http = createHttp({
			fetchFn: sseFetch(new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }), []),
			tokenSource: (): string | null => null,
			onUnauthorized: () => {},
		});
		expect(createSseApi({ http }).sendPrompt).toBeTypeOf("function");
	});
});
