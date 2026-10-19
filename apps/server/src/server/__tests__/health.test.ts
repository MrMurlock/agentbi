/**
 * The health route over `buildApp`'s fetch handler — offline, real hono, a
 * fake ping. The route is the docker-deployment card's ONE approved app-code
 * change: a dependency probe answered WITHOUT the bearer token, registered
 * in `buildApp` BEFORE the gate line (the gate still answers 401 on every
 * other `/api` path — pinned here).
 *
 * The ping is a fake everywhere here (resolving and rejecting fakes); the
 * REAL composition is covered by the persistence integration suite
 * (`persistence.integration.test.ts`), which probes the compose postgres and
 * describes `.skip` when it is down — this file never needs infra.
 */

import { describe, expect, test } from "bun:test";
import type { Hono } from "hono";
import type { ServerDeps } from "../app";
import { buildApp } from "../app";
import { memorySessionStore } from "./memory-session-store";
import { stubRuntime } from "./streamless-runtime";

const TOKEN = "test-token";

/** An app composed with a controllable health ping, everything else stubbed. */
function appWithPing(ping?: () => Promise<void>): Hono {
	return buildApp({
		runtime: stubRuntime,
		sessions: memorySessionStore(),
		readThreadMessages: async () => [],
		reportsDir: "/tmp/agentbi-no-reports",
		plotsDir: "/tmp/agentbi-no-plots",
		token: TOKEN,
		titleModel: { invoke: async () => ({}) },
		ping,
	} satisfies ServerDeps);
}

describe("the /api/health route", () => {
	test("200 WITHOUT a token when the ping resolves", async () => {
		const app = appWithPing(async () => undefined);
		const res = await app.request("/api/health"); // no Authorization header
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ status: "ok", postgres: "ok" });
	});

	test("503 degraded with a COARSE cause class when the ping rejects", async () => {
		// Connection refused maps to its coarse class — never the verbatim message.
		const refused = appWithPing(async () => {
			throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
		});
		const refusedRes = await refused.request("/api/health");
		expect(refusedRes.status).toBe(503);
		expect(await refusedRes.json()).toEqual({ status: "degraded", postgres: "connection-refused" });

		// Timeout maps to "timeout".
		const timedOut = appWithPing(async () => {
			throw new Error("Connection terminated due to connection timeout");
		});
		const timeoutRes = await timedOut.request("/api/health");
		expect(timeoutRes.status).toBe(503);
		expect(await timeoutRes.json()).toEqual({ status: "degraded", postgres: "timeout" });

		// Any other error maps to "unknown".
		const other = appWithPing(async () => {
			throw new Error("something else entirely");
		});
		const otherRes = await other.request("/api/health");
		expect(otherRes.status).toBe(503);
		expect(await otherRes.json()).toEqual({ status: "degraded", postgres: "unknown" });
	});

	test("the 503 body NEVER echoes the raw error text into the unauthenticated response", async () => {
		const app = appWithPing(async () => {
			throw new Error('password authentication failed for user "postgres" at 10.0.0.5:5432');
		});
		const res = await app.request("/api/health");
		const body = await res.text();
		expect(res.status).toBe(503);
		expect(body).not.toContain("postgres at");
		expect(body).not.toContain("10.0.0.5");
		expect(body).not.toContain("password authentication failed");
	});

	test("the bearer gate STILL holds on every other /api route while health answers bare", async () => {
		const app = appWithPing(async () => undefined);
		// Health: bare 200 — it does not ride the wildcard's decline, it is a
		// concrete route registered BEFORE the gate line.
		expect((await app.request("/api/health")).status).toBe(200);
		// The neighbor: still 401 without a token — the gate's scope is unchanged.
		expect((await app.request("/api/sessions")).status).toBe(401);
	});
});
