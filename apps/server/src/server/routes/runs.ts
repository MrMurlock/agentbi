/**
 * The SSE run route: POST /api/sessions/:id/runs → one `text/event-stream` of
 * card 2's `RunEvent`s, ending with exactly one terminal frame and a CLOSE.
 *
 * **Frame shape (per RunEvent):** `event: <type>` + `data: <JSON>` — the envelope's
 * own fields keep runId/seq/threadId, so a consumer needs no extra state.
 *
 * **Heartbeat discipline (the corrected capability claim):** hono 4.13.13's
 * `SSEStreamingApi` has NO comment/heartbeat vocabulary — the comment
 * (`: ping\n\n`) rides the inherited RAW `write` on an interval, every
 * `heartbeatMs` (default 15s), cleared in the pump's `finally` AND on abort —
 * a stream may idle forever, so no quiet stream is ever reaped mid-run.
 *
 * **Serve-level idle:** when actually served through `Bun.serve`, Bun hands its
 * `Server` to `fetch` as the second argument — hono binds it as `c.env`. The
 * route calls `server.timeout(req, 0)` (Bun's idle-timeout control) on the SSE
 * request, zeroing the serve timer for the now-infinite stream. Offline
 * (`app.request`) there is no Bun env — the guard is structural, not transport
 * knowledge leaked into the route.
 *
 * **Session touch ownership (scenario 9):** the RUN ROUTE — not the runtime —
 * writes `lastMessage = the ANSWER` on `run.done` (the prompt was never stored
 * there); on `run.failed` the row is untouched. A failed touch is swallowed
 * log-free: the answer's durability lives in the checkpointer, the row's
 * lastMessage is a listing affordance, and the stream must still close.
 *
 * **Client drop:** nothing aborts the run (locked, card 2). Abort → the pump
 * stops (interval cleared, loop broken) and hono's runner closes the stream;
 * the underlying queue keeps being produced until the run's terminal, then
 * discards on close — no wedge, no unhandled rejection, no AbortSignal.
 */

import type { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { streamSSE } from "hono/streaming";
import type { RunEvent } from "../../agents/run-events";
import type { SessionStore } from "../../persistence/session-store";
import type { RunStream } from "../app";
import { titleSession, type TitlingDeps } from "../sessions/titling";

/** The heartbeat gap: explicit, well under any served idle class, ~15 s per the story. */
const DEFAULT_HEARTBEAT_MS = 15_000;

/** The POST body: one non-empty prompt, nothing else. */
const RunBody = z.object({ prompt: z.string().min(1) }).strict();

/**
 * The slice of hono's SSE api the pump consumes — structural, so the offline
 * suites can fake the stream without hono. Broadly hono's `SSEStreamingApi`:
 * `writeSSE` for frames, RAW `write` for heartbeat comment lines, `onAbort`
 * for the drop.
 */
export interface SseTarget {
	write(input: string | Uint8Array): Promise<unknown>;
	writeSSE(message: { event: string; data: string }): Promise<unknown>;
	onAbort(listener: () => void | Promise<void>): void;
}

/** The width of a Bun server the SSE request's idle control needs (hono binds it as `c.env`). */
interface BunServeEnv {
	timeout?(request: Request, seconds: number): void;
}

/** The run route's lifted deps: the narrowed stream face, the store, the titler, the test gap. */
export interface RunRouteDeps {
	source: RunStream;
	sessions: SessionStore;
	titleModel: TitlingDeps["titleModel"];
	/** Injected by `ServerDeps` for suites; undefined keeps `DEFAULT_HEARTBEAT_MS`. */
	heartbeatMs?: number;
}

/**
 * Pump the run's events onto one SSE target, and own the pump mechanics:
 * heartbeats, the abort cleanup, the terminal, and the never-stuck-open close.
 *
 * Returns when the loop is done (terminal, drop, or ended series); hono's
 * `streamSSE` runner closes the stream in its own `finally`. The heartbeats
 * interval is ALWAYS cleared here — failure or return, the timer outlives
 * nothing.
 */
export async function pumpRunEvents(deps: {
	target: SseTarget;
	events: AsyncIterable<RunEvent>;
	/** The run-route-owned touch: `sessions.touch(id, answer)`; failures are swallowed inside. */
	touch: (answer: string) => Promise<void>;
	heartbeatMs?: number;
}): Promise<void> {
	const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	// The comment rides the RAW write (no hono comment helper in 4.13.13): a
	// stream with idle data never trips a serve-level reap.
	let timer: ReturnType<typeof setInterval> | undefined = setInterval(() => {
		void deps.target.write(": ping\n\n");
	}, heartbeatMs);
	// Stop writing regardless of why the loop ends: drop, terminal, error.
	const clearHeartbeat = (): void => {
		if (timer !== undefined) {
			clearInterval(timer);
		}
		timer = undefined;
	};
	// The drop: hono aborts the stream when the response body is cancelled.
	// Aborting clears the timer AND marks the loop — the NEXT event decides
	// nothing; the break happens without touching the run.
	let stopped = false;
	deps.target.onAbort(() => {
		stopped = true;
		clearHeartbeat();
	});
	try {
		for await (const event of deps.events) {
			if (stopped) {
				break;
			}
			// ONE event → ONE frame: `event: <type>`, `data: <JSON of the whole envelope>`.
			await deps.target.writeSSE({ event: event.type, data: JSON.stringify(event) });
			if (event.type === "run.done") {
				// Scenario 9: the route touches, with the ANSWER — the prompt was
				// never stored there. A touch failure never fails the close.
				try {
					await deps.touch(event.answer);
				} catch {
					// log-free by constraint; the checkpointer still holds the run.
				}
				break;
			}
			if (event.type === "run.failed") {
				break;
			}
		}
	} finally {
		clearHeartbeat();
	}
}

/**
 * Register the run route. Order of decisions, exactly the story's:
 * unknown session → 404 BEFORE streaming (a session exists first via
 * POST /api/sessions), titling BEFORE the run starts (awaited, tolerated), the
 * Bun idle timer zeroed when Bun serves, then the stream.
 */
export function registerRunRoutes(app: Hono, deps: RunRouteDeps): void {
	app.post("/api/sessions/:id/runs", zValidator("json", RunBody), async (c) => {
		const sessionId = c.req.param("id");
		const existing = await deps.sessions.get(sessionId);
		if (existing === undefined) {
			return c.json({ error: `No session '${sessionId}'. Sessions exist only via POST /api/sessions.` }, 404);
		}
		const { prompt } = c.req.valid("json");
		// One title per untitled session's first run — awaited BEFORE the run so
		// the row is titled even for a 1-frame run, tolerated so titling errors
		// never fail the run (log-free swallow, the same as `touch` above).
		try {
			await titleSession({ sessions: deps.sessions, titleModel: deps.titleModel }, sessionId, prompt);
		} catch {
			// log-free by constraint.
		}
		// Bun, when actually serving (see the header about `c.env`).
		const bunServer = c.env as unknown as BunServeEnv | undefined;
		bunServer?.timeout?.(c.req.raw, 0);
		const events = deps.source(prompt, sessionId);
		return streamSSE(c, (stream) =>
			pumpRunEvents({
				target: stream,
				events,
				touch: (answer) => deps.sessions.touch(sessionId, answer),
				heartbeatMs: deps.heartbeatMs,
			}),
		);
	});
}
