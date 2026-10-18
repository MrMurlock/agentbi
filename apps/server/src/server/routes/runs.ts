/**
 * The SSE run routes: POST /api/sessions/:id/runs → start a run; GET
 * /api/sessions/:id/run/events?runId=&since= → reattach to a live one.
 *
 * **Frame shape (per RunEvent):** `event: <type>` + `id: <seq>` +
 * `data: <JSON>` — the envelope's own fields keep runId/threadId/seq, and
 * the standard `id:` field is the RESUME CURSOR the frontend reads
 * (eventsource-parser consumes it; the seq gap → resync path rides it).
 *
 * **Registry attachment (run-visibility card):** the POST route no longer
 * pumps the producer — `registry.start` begins the run eagerly and hands
 * back the FIRST consumer's attachment (replay empty, live queue); the SAME
 * pump shape serves the reattach route's replay-tail → live handoff. Every
 * attached connection owns its OWN heartbeat interval — installed at attach
 * and REINSTALLED across the replay→live handoff — riding hono 4.13.13's
 * raw inherited `write` (no comment/heartbeat vocabulary in its
 * `SSEStreamingApi`): a stream may idle forever, so no quiet stream is ever
 * reaped mid-run. A run with zero attached consumers emits none — correct,
 * nothing idles to be reaped.
 *
 * **Touch ownership moved:** the scene's `touch(sessionId, answer)` lives in
 * the REGISTRY's terminal bookkeeping now (once per run on `run.done`, zero
 * consumers included) — the pump never calls it, so a dropped/duplicated
 * consumer cannot move it.
 *
 * **Serve-level idle:** when actually served through `Bun.serve`, Bun hands
 * its `Server` to `fetch` as the second argument — hono binds it as `c.env`.
 * The route calls `server.timeout(req, 0)` (Bun's idle-timeout control) on
 * the SSE request, zeroing the serve timer for the now-infinite stream.
 * Offline (`app.request`) there is no Bun env — the guard is structural, not
 * transport knowledge leaked into the route. The REATTACH route performs the
 * SAME step: Bun reaps the stream mid-reattach otherwise.
 *
 * **Client drop:** nothing aborts the run (locked, card 2, and now structurally
 * guaranteed — the run IS the registry's driver, the consumer was only a
 * subscriber). Abort → the pump stops (interval cleared) and hono's runner
 * closes the stream; the driver keeps producing into the record until the
 * run's terminal.
 */

import type { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { streamSSE } from "hono/streaming";
import type { RunEvent } from "../../agents/run-events";
import type { SessionStore } from "../../persistence/session-store";
import { RunAlreadyActiveError, type RunAttachment, type RunRegistry } from "../run-registry";
import { titleSession, type TitlingDeps } from "../sessions/titling";

/** The heartbeat gap: explicit, well under any served idle class, ~15 s per the story. */
const DEFAULT_HEARTBEAT_MS = 15_000;

/** The POST body: one non-empty prompt, nothing else. */
const RunBody = z.object({ prompt: z.string().min(1) }).strict();

/** The reattach query: the cursor's runId is REQUIRED; `since` defaults to replay-everything. */
const ReattachQuery = z.object({ runId: z.string().min(1), since: z.coerce.number().int().min(0).optional() });

/**
 * The slice of hono's SSE api the pump consumes — structural, so the offline
 * suites can fake the stream without hono. Broadly hono's `SSEStreamingApi`:
 * `writeSSE` for frames (the optional `id` is the resume cursor), RAW `write`
 * for heartbeat comment lines, `onAbort` for the drop.
 */
export interface SseTarget {
	write(input: string | Uint8Array): Promise<unknown>;
	writeSSE(message: { event: string; data: string; id?: string }): Promise<unknown>;
	onAbort(listener: () => void | Promise<void>): void;
}

/** The width of a Bun server the SSE request's idle control needs (hono binds it as `c.env`). */
interface BunServeEnv {
	timeout?(request: Request, seconds: number): void;
}

/** The run routes' lifted deps: the registry, the store, the titler, the test gap. */
export interface RunRouteDeps {
	registry: RunRegistry;
	sessions: SessionStore;
	titleModel: TitlingDeps["titleModel"];
	/** Injected by `ServerDeps` for suites; undefined keeps `DEFAULT_HEARTBEAT_MS`. */
	heartbeatMs?: number;
}

/** One SSE frame write, envelope-consistent on every path (stream + replay alike). */
async function writeFrame(
	target: SseTarget,
	frame: { event: string; data: string; id?: string },
): Promise<unknown> {
	return target.writeSSE(frame);
}

/**
 * Pump ONE consumer's attachment onto one SSE target, and own the per-consumer
 * pump mechanics: the replay tail, the heartbeat (installed at attach,
 * REINSTALLED across the replay→live handoff, cleared on abort and in the
 * finally), the terminal, and the never-stuck-open close. The run never
 * appears in here — the pump only reads its OWN attachment; a drop detaches
 * the consumer (the attachment's queue) and touches nothing else.
 *
 * Returns when the loop is done (terminal, drop, or ended series); hono's
 * `streamSSE` runner closes the stream in its own `finally`.
 */
export async function pumpRunEvents(deps: {
	target: SseTarget;
	attachment: RunAttachment;
	heartbeatMs?: number;
}): Promise<void> {
	// The comment rides the RAW write (no hono comment helper in 4.13.13): a
	// stream with idle data never trips a serve-level reap. Installed at
	// attach, before the first byte of replay.
	const heartbeatMs = deps.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	let timer: ReturnType<typeof setInterval> | undefined;
	const installHeartbeat = (): void => {
		timer = setInterval(() => {
			void deps.target.write(": ping\n\n");
		}, heartbeatMs);
	};
	const clearHeartbeat = (): void => {
		if (timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	};
	// The drop: hono aborts the stream when the response body is cancelled.
	// Aborting clears the timer AND marks the loop — the NEXT event decides
	// nothing; the break detaches this consumer's queue, never the run.
	let stopped = false;
	try {
		installHeartbeat();
		deps.target.onAbort(() => {
			stopped = true;
			clearHeartbeat();
			// The consumer's own unsubscribe: settles any pending empty-queue
			// wait so this pump's queued `return()` (the break) lands now —
			// the run, the buffer and the other consumers are untouched.
			deps.attachment.detach?.();
		});
		// The buffered tail, written verbatim (already serialized) with the
		// seq as the standard `id:` cursor.
		for (const entry of deps.attachment.replay) {
			if (stopped) {
				return;
			}
			await writeFrame(deps.target, { event: entry.type, id: String(entry.seq), data: entry.serialized });
		}
		// The handoff: the heartbeat REINSTALL — clear and reinstall a FRESH
		// interval so the live phase never inherits a replay-phase timer edge
		// (the pinned wedge risk is a double interval or a missed one).
		clearHeartbeat();
		if (stopped) {
			return;
		}
		installHeartbeat();
		for await (const event of deps.attachment.live) {
			if (stopped) {
				break;
			}
			// ONE event → ONE frame: `event: <type>`, `id: <seq>`, `data: <JSON of the whole envelope>`.
			await writeFrame(deps.target, { event: event.type, id: String(event.seq), data: JSON.stringify(event) });
			// Exactly one terminal ends THIS consumer's stream — the driver's
			// terminal bookkeeping (touch, state) is already the registry's.
			if (event.type === "run.done" || event.type === "run.failed") {
				break;
			}
		}
	} finally {
		clearHeartbeat();
		// Idempotent when the abort already detached; covers the natural
		// endings (terminal break, ended series).
		deps.attachment.detach?.();
	}
}

/**
 * Register the run routes. POST decisions, exactly the story's order:
 * unknown session → 404 BEFORE anything else; an ACTIVE run on the session
 * → 409 naming the active runId (the NEW guard — protects the registry's
 * one-active-run invariant, not just the UX); titling BEFORE the run starts
 * (awaited, tolerated); the Bun idle timer zeroed when Bun serves; then
 * registry start (first attachment) and the stream.
 */
export function registerRunRoutes(app: Hono, deps: RunRouteDeps): void {
	app.post("/api/sessions/:id/runs", zValidator("json", RunBody), async (c) => {
		const sessionId = c.req.param("id");
		const existing = await deps.sessions.get(sessionId);
		if (existing === undefined) {
			return c.json({ error: `No session '${sessionId}'. Sessions exist only via POST /api/sessions.` }, 404);
		}
		// The active-run guard (run-visibility card, NEW): a second POST while
		// a run is running/slow is refused with the ACTIVE runId in the body —
		// the frontend treats 409 as "reattach instead" — so the registry never
		// silently supersedes a swinging driver, whose once-only touch would
		// otherwise be lost with the replaced record.
		const active = deps.registry.lookup(sessionId);
		if (active !== undefined && !isSettled(active)) {
			return c.json(
				{ error: "This session already has a run executing.", runId: active.runId },
				409,
			);
		}
		const { prompt } = c.req.valid("json");
		// One title per untitled session's first run — awaited BEFORE the run so
		// the row is titled even for a 1-frame run, tolerated so titling errors
		// never fail the run (log-free swallow, the same as the registry's touch).
		try {
			await titleSession({ sessions: deps.sessions, titleModel: deps.titleModel }, sessionId, prompt);
		} catch {
			// log-free by constraint.
		}
		// Bun, when actually serving (see the header about `c.env`).
		const bunServer = c.env as unknown as BunServeEnv | undefined;
		bunServer?.timeout?.(c.req.raw, 0);
		// `start` is the ATOMIC claim: even when the pre-check above passed,
		// a near-simultaneous POST could have claimed the session in between —
		// the typed rejection is the 409 face, with the ACTIVE runId in the body.
		let attachment: RunAttachment;
		try {
			attachment = deps.registry.start(sessionId, prompt);
		} catch (error) {
			if (error instanceof RunAlreadyActiveError) {
				return c.json({ error: "This session already has a run executing.", runId: error.runId }, 409);
			}
			throw error;
		}
		return streamSSE(c, (stream) =>
			pumpRunEvents({ target: stream, attachment, heartbeatMs: deps.heartbeatMs }),
		);
	});

	app.get("/api/sessions/:id/run/events", zValidator("query", ReattachQuery), async (c) => {
		const sessionId = c.req.param("id");
		const existing = await deps.sessions.get(sessionId);
		if (existing === undefined) {
			return c.json({ error: `No session '${sessionId}'.` }, 404);
		}
		const { runId, since } = c.req.valid("query");
		// Cursor validation BEFORE any streaming: unknown run → 404; a runId
		// that is not this session's run's → 409 (cursors are namespaced by run).
		const record = deps.registry.lookup(sessionId);
		if (record === undefined) {
			return c.json({ error: `No run record for session '${sessionId}'.` }, 404);
		}
		if (record.runId !== runId) {
			return c.json({ error: `Run id '${runId}' does not match this session's run '${record.runId}'.` }, 409);
		}
		// Bun, when actually serving: the same load-bearing idle zero the POST
		// route documents in its header — without it Bun reaps the stream mid-reattach.
		const bunServer = c.env as unknown as BunServeEnv | undefined;
		bunServer?.timeout?.(c.req.raw, 0);
		const attachment = deps.registry.reattach(sessionId, runId, since ?? 0);
		return streamSSE(c, (stream) =>
			pumpRunEvents({ target: stream, attachment, heartbeatMs: deps.heartbeatMs }),
		);
	});
}

/** The settled check the route reads off the state face (running|slow = active). */
function isSettled(record: { status: "running" | "slow" | "done" | "failed" }): boolean {
	return record.status === "done" || record.status === "failed";
}
