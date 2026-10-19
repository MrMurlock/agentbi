/**
 * The bootstrap: read the port, serve the app over `Bun.serve`, and stop
 * gracefully. Given G2 (`main.ts` stays test-unreachable), everything the
 * entry branch needs in a shape a suite can drive lives HERE — the token
 * guard, the port reader, the entry-mode decision, and the serve call itself.
 *
 * **Token guard (scenario 1):** `apiTokenFrom` throws naming
 * `AGENTBI_API_TOKEN` when unset or empty — `main.ts` calls it at composition,
 * BEFORE the data layer opens (milliseconds, like `DATABASE_URL`'s guard), so
 * a serving boot cannot start unguarded and a `--cli` boot pays no token.
 *
 * **Port:** `PORT` env — no `.example_env` convention names one, so the
 * default is the universal 3000; empty counts as not configured (the
 * repository's every-env-key rule), and a non-numeric or out-of-range value
 * fails the boot naming `PORT` rather than letting Bun hex-decode it.
 *
 * **`server.timeout` for SSE:** the run route zeroes the per-request idle
 * timer through `c.env` (Bun hands its Server to `fetch` as the second
 * argument — see `routes/runs.ts`); nothing serve-level needs re-permission
 * here. Bun's default idleTimeout stays untouched for every other request.
 *
 * **Channel discipline:** `startServer` writes stderr lines only (the listen
 * line, plus the ONE missing-build warn when a composed build dir is missing
 * or empty — the narration channel, boot's) with `console.error`, since
 * stdout must stay clean for streamed bodies (`--ask` answer-only, SSE
 * frames). Boot logs are stderr (scenario 8); the listen line joins them.
 */

import { readdirSync } from "node:fs";
import { buildApp, type ServerDeps } from "./app";
const DEFAULT_PORT = 3000;

/** The entry shape `main.ts` maps onto argv — REPL (`--cli`, or `--ask` inherited) or the server. */
export type EntryMode = "cli" | "server";

/**
 * `--cli` → REPL; `--ask "<question>"` is the REPL's one-shot shape, so it
 * implies the CLI without remembering a second flag; anything else (the
 * DEFAULT) is the server. This is the whole entry decision, stated in one
 * testable place instead of inline in `main.ts`.
 */
export function entryMode(argv: string[]): EntryMode {
	return argv.includes("--cli") || argv.includes("--ask") ? "cli" : "server";
}

/**
 * The bearer token from the two-file `.env` convention. Empty counts as "not
 * configured" — `.example_env` ships every key blank, the repository-wide
 * rule — and the throw names the key, because the fix is precisely one entry.
 *
 * **Charset guard:** hono's `bearerAuth` only accepts credentials matching
 * `[A-Za-z0-9._~+/-]+=*` and TRIMS the credential it receives — so an env
 * token outside that charset (a stray space inside, a `!`, anything exotic)
 * boots fine and then 401s every request forever, a footgun with no surface
 * to be seen from. The guard refuses such a token at boot instead: the value
 * is trimmed first (matching what the middleware will do to the presented
 * credential), and the trimmed token must consist of letters, digits, and the
 * characters `. _ ~ + / -` — hono's class without the trailing `=` padding it
 * never needs. The thrown message names the key and the accepted charset.
 */
const TOKEN_CHARSET = /^[A-Za-z0-9._~+/-]+$/;

export function apiTokenFrom(env: NodeJS.ProcessEnv = process.env): string {
	const token = (env["AGENTBI_API_TOKEN"] ?? "").trim();
	if (token === "") {
		throw new Error(
			"AGENTBI_API_TOKEN is not set: the API's bearer token lives in the root .env — apps/server/.env " +
				"is a symlink to it, so Bun's cwd load in either environment resolves to the ONE file (empty " +
				"counts as not configured). Copy the root .example_env into .env and fill it in.",
		);
	}
	if (!TOKEN_CHARSET.test(token)) {
		throw new Error(
			"AGENTBI_API_TOKEN holds a character hono's bearerAuth would never match — it only accepts " +
				"letters, digits and the characters [ . _ ~ + / - ] (no padding `=`), and trims the presented " +
				"credential, so a token outside that charset would 401 every request forever. Pick a token " +
				"made of those characters.",
		);
	}
	return token;
}

/** `PORT`, parsed with the repository's every-env-key posture. `0` = OS-assigned (Bun's own semantics). */
export function servePort(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env["PORT"];
	if (raw === undefined || raw.trim() === "") {
		return DEFAULT_PORT;
	}
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 0 || port > 65535) {
		throw new Error(`PORT is not a valid port: '${raw}'.`);
	}
	return port;
}

/** What `startServer` hands back: the Bun server, the port actually bound, and the tear-down. */
export interface StartedServer {
	server: Bun.Server<undefined>;
	port: number;
	/**
	 * End Bun's holdings AND the run-visibility timers: `stop(true)` closes
	 * the ACTIVE connections too (an SSE stream never ends on its own, and a
	 * server going away without a heartbeat's protection would otherwise hold
	 * the process' teardown); the watched registry's prune timer and the
	 * watchdog's 60 s cadence are cleared beside it — the run-visibility
	 * card's interval-clearance pin.
	 */
	stop(): void;
}

/**
 * The boot-time half of the missing-build honesty (frontend-03): ONE stderr
 * warn when the composed build dir is absent, unreadable, or EMPTY — the
 * dev flow proxies `/api` only and must keep working without a build, so
 * this NEVER fails the boot; the static routes answer their remedy 404
 * meanwhile. A nonexistent dir throws `ENOENT` out of `readdirSync`, which
 * reads here exactly like "missing" is supposed to.
 */
function buildDirMissingOrEmpty(buildDir: string): boolean {
	try {
		return readdirSync(buildDir).length === 0;
	} catch {
		return true;
	}
}

/**
 * Compose, bind, serve. The listen line is stderr (the narration channel), so
 * stdout stays byte-clean in server mode.
 */
export function startServer(deps: ServerDeps, env: NodeJS.ProcessEnv = process.env): StartedServer {
	// ONE warn line, before the listen line joins boot's stderr narration —
	// the dir-level signal; the remedy body itself lives in the routes.
	if (deps.staticBuildDir !== undefined && buildDirMissingOrEmpty(deps.staticBuildDir)) {
		console.error(
			`The frontend build is missing or empty at ${deps.staticBuildDir} — only the API serves; ` +
				"static routes answer a JSON 404 naming the remedy until it exists. Fix: run `bun run build` at the repository root.",
		);
	}
	const app = buildApp(deps);
	const requested = servePort(env);
	const server = Bun.serve({ port: requested, fetch: app.fetch });
	console.error(`AgentBI API serving on http://localhost:${server.port}/api — bearer-auth gated (AGENTBI_API_TOKEN).`);
	return {
		server,
		port: server.port ?? requested,
		stop(): void {
			// See the interface note: active SSE connections close here; the run's
			// answers live in the checkpointer, not in the socket. The registry
			// prune timer and the watchdog cadence stop beside the server —
			// neither timer survives the graceful stop.
			deps.watchdog?.stop();
			deps.registry?.stop();
			server.stop(true);
		},
	};
}
