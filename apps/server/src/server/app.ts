/**
 * The Hono app: routing, the bearer gate, and the deps face every route lifts
 * from — the server module's ONE composition point.
 *
 * **The agent layer is imported at its transport-agnostic seams only:**
 * `RunEvent` + `streamRun` (card 2, through this file's `RunEventSource`),
 * `SessionStore` + `readThreadMessages` (card 3). No deepagents, no LangChain
 * message types, no tool surface — the serialized events are plain data by the
 * time a route touches them.
 *
 * **`RunEventSource` and the narrowing decision (card 4's reconciliation).**
 * Card 2 made `streamRun` OPTIONAL at the type level (the REPL suite's fake
 * runtime asks and never streams), while every runtime `createAgentRuntime`
 * builds carries the face. The server consumes it *defensively*, not by
 * narrowing `AgentRuntime` itself: `deps.runtime` keeps the optional shape, and
 * `narrowRunSource` — called once at app construction — returns the required
 * face or throws naming the gap. A runtime without `streamRun` can never reach
 * a 404-or-streamed route disguised as a broken promise; it fails the app build,
 * the same posture `makeReportTools` takes on a missing dir.
 *
 * **Auth policy lives at composition.** `deps.token` is the single bearer
 * token; the middleware fork keeps none of it beyond `bearerAuth`'s standard
 * comparison. `src/main.ts` reads `AGENTBI_API_TOKEN` and calls `apiTokenFrom`
 * first (serve.ts), so a missing key fails the boot naming the key — the same
 * fail-loud posture the agent roles take on a missing provider key.
 */

import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import type { SessionStore } from "../persistence/session-store";
import type { ThreadMessage } from "../persistence/thread-peek";
import type { RunProgressHook } from "../agents/run-stream";
import type { RunEventDraft } from "../agents/run-events";
import type { TitleModel } from "./sessions/titling";
import { createRunRegistry, type RunRegistry } from "./run-registry";
import { registerFileRoutes } from "./routes/files";
import { registerHealthRoutes } from "./routes/health";
import { registerRunRoutes } from "./routes/runs";
import { registerRunStateRoutes } from "./routes/runs-state";
import { registerSessionRoutes } from "./routes/sessions";
import { registerStaticRoutes } from "./routes/static";

/**
 * The one face of card 2's runtime the server consumes. `streamRun` stays
 * optional here — the type card 2 published — and `narrowRunSource` below is
 * what makes the run route's use of it a construction-time fact. The series
 * are identity-less drafts: the run REGISTRY stamps runId/threadId/seq at
 * its enqueue point (run-visibility card, the ONE stamper), so the stream
 * face carries the drafts plus the progress-hook parameter verbatim.
 */
export interface RunEventSource {
	streamRun?(prompt: string, threadId?: string, onProgress?: RunProgressHook): AsyncIterable<RunEventDraft>;
}

/** The REQUIRED stream face the run registry holds after `narrowRunSource`. */
export type RunStream = (
	prompt: string,
	threadId: string,
	onProgress?: RunProgressHook,
) => AsyncIterable<RunEventDraft>;

/**
 * Narrow the optional face into the required one, or fail naming the gap — the
 * composition-time bug-catch that keeps a stream-less runtime from becoming a
 * broken SSE route.
 */
export function narrowRunSource(runtime: RunEventSource): RunStream {
	const streamRun = runtime.streamRun;
	if (typeof streamRun !== "function") {
		throw new Error(
			"The runtime exposes no streamRun face, so the API's SSE run route cannot be built. " +
				"Runtime objects from createAgentRuntime carry it (card 2); a REPL-only fake does not.",
		);
	}
	return streamRun.bind(runtime);
}

/** Everything the server module needs, each piece at its card's public seam. */
export interface ServerDeps {
	/** Card 2's runtime, at the stream face only (REPL methods stay server-free). */
	runtime: RunEventSource;
	/** Card 3's Session row store. */
	sessions: SessionStore;
	/** Card 3's honest thread read-back, hand-lifted from persistence. */
	readThreadMessages: (threadId: string) => Promise<ThreadMessage[]>;
	/** The reports dir `write_report` delivers into — identical to the tool's own path. */
	reportsDir: string;
	/** The plots dir `create_plot` renders into — identical to the tool's own path. */
	plotsDir: string;
	/** The single bearer token. Read by `apiTokenFrom` at composition, never inlined here. */
	token: string;
	/**
	 * The run registry (run-visibility card). OPTIONAL only so the
	 * stream-light compositions (files/static/sessions suites) owe nothing:
	 * absent → `buildApp` builds the default one over the narrowed runtime
	 * face, touching `deps.sessions` on terminal. `main.ts` composes it
	 * itself (with the watchdog and the conf's `run.slowTimeoutSec`) and
	 * passes it in so `startServer` can stop BOTH timers.
	 */
	registry?: RunRegistry;
	/** The titling model (conf `llm.subagents`), one instance reused per session. */
	titleModel: TitleModel;
	/**
	 * The run-visibility watchdog (`run-watchdog.ts`) — composed by main.ts
	 * with the registry and the conf's `stallTimeout`; OPTIONAL so the API-only
	 * compositions (suites) owe neither timers nor slow detection. `startServer`
	 * clears its interval in `stop()`.
	 */
	watchdog?: { stop(): void };
	/**
	 * The heartbeat gap in milliseconds. Deliberate test plumbing: the production
	 * route takes the module default (`runs.ts`), and a suite injects a small gap
	 * to observe comment lines without a wall-clock minute.
	 */
	heartbeatMs?: number;
	/**
	 * The built SPA frontend (`apps/frontend/build`), from `resolvePaths`'s
	 * `staticBuild` — the ninth derived answer. OPTIONAL on purpose: absent →
	 * no static routes register and this stays the API-only server, so the
	 * API-only test compositions owe no build dir. `main.ts` composes it
	 * ALWAYS in the server branch (the path is derived whether the dir exists
	 * or not — a missing dir is the static group's remedy 404, never a boot
	 * failure); the REPL branch never builds a server app.
	 */
	staticBuildDir?: string;
	/**
	 * The persistence ping — Postgres reachability, composed from
	 * `openPersistence`'s return (docker-deployment card). Registering the
	 * `/api/health` route is its ONLY consumer, and OPTIONAL here on the same
	 * grounds as `staticBuildDir`: the API-only suites owe no probe and no
	 * route, while `main.ts` composes it ALWAYS in the server branch. The
	 * route itself registers BEFORE the bearer gate (its own file holds why).
	 */
	ping?: () => Promise<void>;
}

/**
 * Build the API app: the (optional-composed) health route, the bearer gate
 * over every other `/api/*` route, then the three route groups — sessions
 * (REST), runs (SSE), files (reports + plots) — and, ONLY when the caller composed a built SPA in, the static group LAST (the
 * wildcard fallback behind every concrete route, with its own `/api` decline).
 *
 * The gate is ONE middleware line: `bearerAuth` does only what its hono docs
 * promise (standard `Authorization: Bearer` comparison); the token's PROVENANCE
 * (`AGENTBI_API_TOKEN`) is composition's knowledge, never spelled here.
 */
export function buildApp(deps: ServerDeps): Hono {
	// A composition bug (an empty token) would otherwise make bearerAuth accept
	// `Bearer ` with an empty credential — caught here naming the key, per the
	// repository's makeReportTools posture.
	if (deps.token === "") {
		throw new Error(
			"buildApp requires a non-empty token: AGENTBI_API_TOKEN is read by apiTokenFrom (serve.ts) before composition.",
		);
	}
	const app = new Hono();
	// Health is a CONCRETE route registered BEFORE the gate line: registration
	// order is what keeps Docker's bare healthcheck off the bearer gate's
	// ledger, and the health suite pins that the gate still 401s every other
	// /api path (an unmatched one included — the decline is the wildcard's, not
	// ours; see routes/health.ts for the no-wildcard-owner decision).
	if (deps.ping !== undefined) {
		registerHealthRoutes(app, { ping: deps.ping });
	}
	app.use("/api/*", bearerAuth({ token: deps.token }));
	registerSessionRoutes(app, { sessions: deps.sessions, readThreadMessages: deps.readThreadMessages });
	// The registry: composed by main.ts (with the watchdog), or the default
	// one over the narrowed runtime face — the narrowing stays EAGER (the
	// composition-time bug-catch naming a missing streamRun), the touch face
	// is `deps.sessions`' row write, cut from the route pump (the card's
	// terminal-bookkeeping ownership).
	const source = narrowRunSource(deps.runtime);
	const registry = deps.registry
		?? createRunRegistry({
			produce: (threadId, prompt, onProgress) => source(prompt, threadId, onProgress),
			touch: (sessionId, answer) => deps.sessions.touch(sessionId, answer),
		});
	registerRunRoutes(app, {
		registry,
		sessions: deps.sessions,
		titleModel: deps.titleModel,
		heartbeatMs: deps.heartbeatMs,
	});
	registerRunStateRoutes(app, { registry });
	registerFileRoutes(app, { reportsDir: deps.reportsDir, plotsDir: deps.plotsDir });
	// Static LAST, and only when the built SPA was composed in: the wildcard
	// fallback sits behind every concrete `/api` route (precedence pinned by
	// the static suite, not assumed from the router), and the `/api` DECLINE
	// inside `registerStaticRoutes` is what keeps an unmatched, tokened API
	// GET honest in both build states.
	if (deps.staticBuildDir !== undefined) {
		registerStaticRoutes(app, { buildDir: deps.staticBuildDir });
	}
	return app;
}
