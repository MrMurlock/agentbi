/**
 * The real client's SSE half: `sendPrompt`, the fetch-streamed consumer of
 * `POST /api/sessions/:id/runs`. What it owns beyond the parser, per the
 * phase-2 card ("eventsource-parser alone shapes bytes but does not own the
 * run-route's terminal/watchdog semantics"):
 *
 * - the promise resolves AT RESPONSE HEADERS — the server awaits titling
 *   pre-stream (apps/server/src/server/routes/runs.ts), so by resolve-time the
 *   row is titled, matching the send flow's refresh; 404-before-stream and
 *   every other non-ok status reject HERE, through `http.ts`, before resolve;
 * - the returned AsyncIterable yields the typed `RunEvent` union verbatim: the
 *   server writes the ENTIRE envelope per frame (`event: <type>` +
 *   `data: <JSON>`, runs.ts:116-117), parsed by `eventsource-parser` —
 *   unknown `type` values are SKIPPED, never guessed into shape; a frame whose
 *   data is not decodable into an envelope is a broken dialect and THROWS;
 * - the liveness clock is ANY-BYTES (the card's wording): every chunk that
 *   arrives resets it — which inherently covers the server's raw `: ping\n\n`
 *   comment frames (they ride the same bytes as liveness and are never
 *   yielded; no parse-level distinction exists, because none is needed).
 *   No bytes for longer than the injectable `heartbeatTimeoutMs`
 *   (production 45_000 = 3 × the 15s server cadence; the suite runs it at
 *   ~10ms, mirroring the server's own `heartbeatMs` deps precedent) → the
 *   stream is declared dead and the iterator THROWS. No reconnect/replay
 *   exists by design; recovery stays the consumer's `getThread` re-fetch.
 * - terminal discipline: exactly ONE terminal (`run.done` | `run.failed`)
 *   ends the iterator — frames after it are ignored; end-of-stream WITHOUT a
 *   terminal is stream death → THROW (the honest-interrupted path).
 *
 * All three death paths throw as plain rejections — a distinct error type is
 * NOT part of the seam contract; consumers read only `error.message`.
 */

import { createParser } from "eventsource-parser";
import type { Http } from "./http.js";
import type { AgentBIApi, RunEvent } from "./types.js";

/** 3 × the server's 15s heartbeat cadence; injectable for the suites (~10ms). */
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 45_000;

export interface SseDeps {
	/** The shared wrapper: bearer attach, status mapping — the 404-before-stream rejection lives there. */
	http: Http;
	/** No bytes for longer than this → the stream is declared dead and the iterator throws. */
	heartbeatTimeoutMs?: number;
}

/** The deliverable of this slice: the run STREAM faces (`sendPrompt` + `runEvents`). */
export type SseApi = Pick<AgentBIApi, "sendPrompt" | "runEvents">;

interface StreamOptions {
	heartbeatTimeoutMs: number;
}

/** The closed discrimination set of the union [verbatim copy · types.ts RunEvent]. */
const RUN_EVENT_TYPES: ReadonlySet<string> = new Set([
	"run.start",
	"tool.start",
	"tool.end",
	"subagent.start",
	"subagent.end",
	"run.done",
	"run.failed",
	"run.slow",
	"run.resumed",
]);

function isTerminal(type: string): boolean {
	return type === "run.done" || type === "run.failed";
}

/**
 * One read of the body, raced against the liveness clock: whatever settles
 * first wins, and the loser's timer is always cleared (no lingering timer can
 * hold the test run open). A clock expiry REJECTS — stream death, declared
 * while the transport itself still looks alive.
 */
async function readWithHeartbeat(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	heartbeatTimeoutMs: number,
) {
	const read = reader.read();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			read,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(heartbeatMessage(heartbeatTimeoutMs))), heartbeatTimeoutMs);
			}),
		]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}

function heartbeatMessage(heartbeatTimeoutMs: number): string {
	return `No llegaron datos ni latidos durante ${heartbeatTimeoutMs} ms: el flujo se considera muerto.`;
}

/**
 * The iterator: decodes bytes → feeds the spec-compliant parser → enqueues the
 * typed frames the parser emits (mid-line chunk splits, CRLF and multi-line
 * data joining are all the parser's problem, not ours). Queue-then-terminal
 * ordering is preserved; the watchdog races only the reads, never the yields.
 */
async function* runEventStream(
	body: ReadableStream<Uint8Array>,
	options: StreamOptions,
): AsyncGenerator<RunEvent, void, undefined> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	const queue: RunEvent[] = [];
	/** A terminal reached the queue — the iterator ends when it is consumed; later frames are ignored. */
	let terminalQueued = false;
	let failure: unknown = undefined;

	const parser = createParser({
		onEvent: (event) => {
			if (terminalQueued) {
				return; // after the terminal, further frames are ignored
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(event.data);
			} catch (error) {
				// Not the envelope dialect — a broken stream, not skippable noise.
				failure = new Error("El flujo envió una trama que no se pudo decodificar como evento.", {
					cause: error,
				});
				return;
			}
			if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
				// An envelope must be an object carrying `type` — anything else is noise we cannot decide about.
				failure = new Error("El flujo envió una trama cuyo contenido no es el evento esperado.");
				return;
			}
			const type = (parsed as { type?: unknown }).type;
			if (typeof type !== "string" || !RUN_EVENT_TYPES.has(type)) {
				return; // unknown `type` values are skipped, never guessed into shape
			}
			const envelope = parsed as RunEvent;
			// The standard `id:` field is the resume cursor the reattach path
			// reads; the server stamps it from the SAME envelope field, so a
			// disagreement here is a broken dialect, not noise.
			const cursor = Number(event.id);
			if (event.id !== "" && Number.isFinite(cursor) && envelope.seq !== cursor) {
				failure = new Error("El flujo envió una trama cuyo cursor `id` no coincide con la secuencia del evento.");
				return;
			}
			if (isTerminal(type)) {
				terminalQueued = true;
			}
			queue.push(envelope);
		},
		onError: (error) => {
			// The wire dialect itself broke (unknown SSE field / invalid retry) —
			// the server never sends either; honesty says fail, not retry.
			failure = error;
		},
	});

	try {
		while (true) {
			const event = queue.shift();
			if (event !== undefined) {
				yield event;
				if (isTerminal(event.type)) {
					return; // exactly one terminal ends the iterator
				}
				continue;
			}
			// Drain-then-fail: frames that arrived sound before a broken one are
			// still delivered before the stream is declared dead.
			if (failure !== undefined) {
				throw failure;
			}
			const chunk = await readWithHeartbeat(reader, options.heartbeatTimeoutMs);
			if (chunk.done) {
				// End-of-stream without a terminal: the estuary of stream death.
				throw new Error("El flujo terminó sin un evento terminal (run.done / run.failed).");
			}
			// Any-bytes clock: this chunk's arrival already reset the clock for the
			// NEXT read and the loop feeds it here. `: ping` comments ride these
			// bytes as liveness — they never surface as content.
			parser.feed(decoder.decode(chunk.value, { stream: true }));
		}
	} finally {
		// Release the connection on every exit — terminal, death, throw, or a
		// consumer that stops early. On the wire this is the client drop, which
		// by server design does NOT abort the run.
		void reader.cancel().catch(() => {});
	}
}

export function createSseApi(deps: SseDeps): SseApi {
	const heartbeatTimeoutMs = deps.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
	return {
		async sendPrompt(id: string, prompt: string): Promise<AsyncIterable<RunEvent>> {
			// 404-before-stream (unknown session) — and every other non-ok status —
			// rejects here, through the wrapper, BEFORE this promise resolves:
			// the response never reaches the iterator.
			const response = await deps.http.request(`sessions/${encodeURIComponent(id)}/runs`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ prompt }),
			});
			const body = response.body;
			if (body === null) {
				// A streamless 200 cannot feed an AsyncIterable: honest throw, not an
				// invented empty series.
				throw new Error("La respuesta no trae un cuerpo de flujo para los eventos.");
			}
			// The generator does not execute until consumed: resolving at headers,
			// exactly the seam contract.
			return runEventStream(body, { heartbeatTimeoutMs });
		},

		async runEvents(id: string, runId: string, since: number): Promise<AsyncIterable<RunEvent>> {
			// The reattach stream — the SAME parser and liveness clock as the
			// POST stream; cursor/runId mismatch 409 (and any other non-ok
			// status) rejects here, through the wrapper, before this resolves.
			const response = await deps.http.request(
				`sessions/${encodeURIComponent(id)}/run/events?runId=${encodeURIComponent(runId)}&since=${since}`,
				{ method: "GET" },
			);
			const body = response.body;
			if (body === null) {
				throw new Error("La respuesta no trae un cuerpo de flujo para los eventos.");
			}
			return runEventStream(body, { heartbeatTimeoutMs });
		},
	};
}
