/**
 * The REST session surface: create, list, read — and read the messages a run
 * left behind. NO DELETE in v1 (deletion and its checkpoint cascade are out of
 * scope, matching card 3): the routes are exactly the four the story states,
 * nothing symmetrical for deletion's sake.
 *
 * The POST body carries the id (`{"id": "<thread_id>"}`) because the CLIENT
 * supplies it — the id IS the thread id the run routes address later, so
 * duplicating is an orchestration fact the route turns into a 409
 * (`SessionExistsError`, card 3's named error). Every per-id route answers 404
 * on an unknown id — including messages, which reads the checkpointer only
 * after the Session row proves the session exists.
 */

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import {
	SessionExistsError,
	type SessionRow,
	type SessionStore,
} from "../../persistence/session-store";
import type { ThreadMessage } from "../../persistence/thread-peek";

/** The narrow face the session routes lift from `ServerDeps` — the store and the honest read-back. */
export interface SessionRouteDeps {
	sessions: SessionStore;
	readThreadMessages: (threadId: string) => Promise<ThreadMessage[]>;
}

/** The client-supplied id: one non-empty string, nothing else (`.strict()` so an extra key fails loudly). */
const CreateSessionBody = z.object({ id: z.string().min(1) }).strict();

/** The unknown-session 404 the card states for every per-id route, one spelling. */
function unknownSession(c: { json(data: unknown, status?: number): Response }, id: string): Response {
	return c.json({ error: `No session '${id}'. Sessions exist only via POST /api/sessions.` }, 404);
}

export function registerSessionRoutes(app: Hono, deps: SessionRouteDeps): void {
	app.post("/api/sessions", zValidator("json", CreateSessionBody), async (c) => {
		const { id } = c.req.valid("json");
		try {
			await deps.sessions.create(id);
		} catch (error) {
			// The duplicate is a 409 with the same message the store named —
			// anything else is a persistence failure the global handler owns.
			if (error instanceof SessionExistsError) {
				return c.json({ error: error.message }, 409);
			}
			throw error;
		}
		// Re-read for the row shape the card 3 store returns; a row that vanished
		// between the two writes is a composition bug, not a route shape.
		const row = await deps.sessions.get(id);
		if (row === undefined) {
			throw new Error(`Session '${id}' was created but is not readable — a persistence composition bug.`);
		}
		return c.json(row, 201);
	});

	app.get("/api/sessions", async (c) => {
		return c.json(await deps.sessions.list());
	});

	app.get("/api/sessions/:id", async (c) => {
		const id = c.req.param("id");
		const row: SessionRow | undefined = await deps.sessions.get(id);
		if (row === undefined) {
			return unknownSession(c, id);
		}
		return c.json(row);
	});

	app.get("/api/sessions/:id/messages", async (c) => {
		const id = c.req.param("id");
		const row = await deps.sessions.get(id);
		if (row === undefined) {
			return unknownSession(c, id);
		}
		return c.json(await deps.readThreadMessages(id));
	});
}
