/**
 * The run state route (run-visibility card, slice 2): GET
 * /api/sessions/:id/run → the run's decoupled status, the face the browser
 * consults on reload/session-select and the reattach cursor resync's go-to.
 *
 * `200 { status: running | done | failed | slow, runId, startedAt,
 * lastProgressAt, lastSeq, error? }` — startedAt/lastProgressAt as ISO
 * instants, `error` present only on `failed`.
 * `404 { error }` when no run record exists for the session (never had one,
 * or the accepted-loss post-restart blank).
 */

import type { Hono } from "hono";
import type { RunRegistry } from "../run-registry";

export interface RunStateRouteDeps {
	registry: RunRegistry;
}

export function registerRunStateRoutes(app: Hono, deps: RunStateRouteDeps): void {
	app.get("/api/sessions/:id/run", (c) => {
		const sessionId = c.req.param("id");
		const record = deps.registry.lookup(sessionId);
		if (record === undefined) {
			return c.json({ error: `No run for session '${sessionId}'.` }, 404);
		}
		return c.json({
			status: record.status,
			runId: record.runId,
			startedAt: new Date(record.startedAt).toISOString(),
			lastProgressAt: new Date(record.lastProgressAt).toISOString(),
			lastSeq: record.lastSeq,
			...(record.error === undefined ? {} : { error: record.error }),
		});
	});
}
