/**
 * The health route: an unauthenticated dependency probe, the docker-deployment
 * card's ONE approved application change. Docker's healthcheck observes this
 * endpoint WITHOUT a token, so it is registered in `buildApp` BEFORE the
 * bearer-gate line — a concrete GET route, deliberately not riding the static
 * wildcard's `/api` decline.
 *
 * The body is a two-valued map, `{status, postgres}`: 200
 * `{status: "ok", postgres: "ok"}` on a resolved ping; 503
 * `{status: "degraded", postgres: <coarse cause class>}` on a thrown one —
 * where the class is `"timeout" | "connection-refused" | "unreachable" |
 * "unknown"` and NEVER the verbatim error message: the response is
 * unauthenticated and real pg messages disclose host:port, username and db
 * name, so the full message goes to stderr (`console.error`) instead. The
 * mapping is THIS route's whole intelligence, the probe itself stays inside
 * `src/persistence/` (the pool never escapes the folder). Postgres is the
 * only boot-contacted long-lived state dependency probed (R7): ChromaDB and
 * DuckDB open lazily on first use, so a plain probe would functionally lie
 * about them.
 */

import type { Hono } from "hono";

/**
 * The coarse 503 cause classes. The route NEVER echoes the raw error message
 * into the unauthenticated body (pg messages disclose host:port, username and
 * database name), so the thrown error is mapped to one of these and the FULL
 * verbatim message goes to stderr via `console.error` — this repo's
 * operator-log channel (the same posture boot's fatal logging takes).
 */
type HealthCauseClass = "timeout" | "connection-refused" | "unreachable" | "unknown";

/** The stack tokens this route recognizes into a coarse class; anything else is "unknown". */
const CAUSE_CLASS_PATTERNS: Array<[RegExp, HealthCauseClass]> = [
	[/ECONNREFUSED|ECONNRESET/i, "connection-refused"],
	[/ETIMEDOUT|timeout|timed out/i, "timeout"],
	[/ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|unreachable/i, "unreachable"],
];

/** Map a thrown ping error onto the smallest coarse class its text justifies. */
function classifyCause(error: unknown): HealthCauseClass {
	const message = error instanceof Error ? error.message : String(error);
	for (const [pattern, causeClass] of CAUSE_CLASS_PATTERNS) {
		if (pattern.test(message)) return causeClass;
	}
	return "unknown";
}

/** The ONE seam this route lifts from `ServerDeps` — the persistence ping. */
export interface HealthRouteDeps {
	ping: () => Promise<void>;
}

export function registerHealthRoutes(app: Hono, deps: HealthRouteDeps): void {
	app.get("/api/health", async (c) => {
		try {
			await deps.ping();
			return c.json({ status: "ok", postgres: "ok" }, 200);
		} catch (error) {
			// The full message stays SERVER-SIDE (stderr); the body carries only
			// the coarse class — see the class doc above for the leak rationale.
			console.error("health: postgres ping failed — " + (error instanceof Error ? error.message : String(error)));
			return c.json({ status: "degraded", postgres: classifyCause(error) }, 503);
		}
	});
}
