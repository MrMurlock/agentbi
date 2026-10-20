/**
 * Main Server Entry Point
 *
 * The wiring, and nothing else: resolve where things are, open the data layer,
 * boot the metric layer (two-rung ladder), build the agent runtime — and end
 * in the consumer the argv names. It runs at **module top level**; there is no
 * module-entry guard and no exported function, because a guard here would mean
 * importing this file for its types runs the whole boot: real DuckDB, a real
 * ChromaDB heartbeat, and a paid generation run. The guard's spelling is not
 * written here — that is gate **G1** working.
 *
 * **The entry branch (card 4): the server is the DEFAULT.**
 * `bun run start` serves the API + SSE backend (`src/server/serve.ts` →
 * `startServer`): authenticated REST for sessions and their messages, one SSE
 * stream per run, reports list/read, and plot serving. `bun run start --
 * --cli` is the REPL — and `--ask "<question>"`, the REPL's one-shot shape, is
 * inherited by it (`entryMode`, serve.ts: the one argv contract in one
 * testable place). Both entries run the SAME composition below: the runtime,
 * the ONE pg pool, the SAME persistence.
 *
 * Order of key reads, every one a **fail-fast within milliseconds of the
 * entry**: server mode first reads `AGENTBI_API_TOKEN` (the entry-mode
 * decision is typed at the very top, so the token guard is the FIRST thing
 * that can throw, naming the key); `DATABASE_URL` is validated next. Both
 * are millisecond-fast because both later paths can spend: `openDataLayer`
 * may heartbeat ChromaDB and boot may spend the whole LLM generation budget.
 * `boot` itself reads LLM keys **lazily** (`createLlm` only inside a stage
 * that runs); the agent roles read their conf-declared keys **eagerly here,
 * AFTER boot** via `createChatModel` — now THREE roles (orchestrator,
 * subagents, reportWriter) — and a missing key fails naming it. The eager
 * read includes the reportWriter role too, as an accepted posture change
 * (S6).
 *
 * **Persistence is composed HERE, one pool for both consumers** (S3): a single
 * `DATABASE_URL` pool backs the Prisma Session rows and langgraph's
 * `PostgresSaver` checkpointer, which is injected into the runtime — ONE
 * saver for the whole process, so REPL threads persist too (they never
 * receive Session rows: the REPL gets `ask` alone; only an API conversation
 * owns a `Session`).
 *
 * **Graceful shutdown is the server branch's responsibility** (the card's
 * review flag): SIGINT/SIGTERM stop the Bun server (active SSE connections
 * close; a run's answer lives in the checkpointer, not the socket) and close
 * the pool, then the process exits.
 */

import { ConfigLoader } from "config";
import { boot, realDeps } from "./boot";
import { openDataLayer } from "./data-access";
import { resolvePaths } from "./resolve-paths";
import { buildEmbeddingFunction } from "./embeddings";
import { resolveReportsDir } from "./reports-dir";
import { resolvePlotsDir } from "./plots-dir";
import { createAgentRuntime } from "./agents/agent-runtime";
import { roleModel, createChatModel } from "./agents/chat-model";
import { oneShotQuestion, runRepl } from "./agents/repl";
import { stdIo } from "./agents/stdio";
import { openPersistence } from "./persistence";
import { apiTokenFrom, entryMode, startServer } from "./server/serve";
import { narrowRunSource } from "./server/app";
import { createRunRegistry } from "./server/run-registry";
import { createRunWatchdog } from "./server/run-watchdog";

const entryModeNow = entryMode(process.argv);
// The typed entry decision: server mode's token is READ HERE — the FIRST
// millisecond (before the DATABASE_URL guard, before the data layer can
// heartbeat ChromaDB or boot can spend the generation budget) —
// `apiTokenFrom` failing the boot naming the key (or the charset, see serve.ts).
const entry =
	entryModeNow === "server" ? { mode: "server" as const, token: apiTokenFrom(process.env) } : { mode: "cli" as const };

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined) {
	// The fail-fast peer of the token guard above, also milliseconds in:
	// openDataLayer may heartbeat ChromaDB and boot may spend the whole LLM
	// generation budget, and neither is reachable without the pool both
	// persistence consumers share. (In server mode the token ran first — the
	// two guards are peers, each a millisecond throw that names the key.)
	// (G1: the env read stays process.env — no accessor spelling anywhere).
	throw new Error(
		"DATABASE_URL is not set — persistence (Session rows + agent checkpoints) needs it. " +
			"Copy root .example_env into .env and set the key (Bun loads .env from the cwd).",
	);
}

const paths = resolvePaths();
// The ONE `new ConfigLoader` site (G3's occurrence count, moved here from `realDeps`):
// the conf has to be readable BEFORE the data layer opens, because it may name the
// transport the layer opens with. CONFIG_ROOT names the CONFIG FOLDER, so the
// loader gets the conf location separately (`confRoot`) from the DERIVED layer
// root. Consequence, deliberate: a malformed conf.yaml
// fails HERE, unwrapped, naming the file; the null-conf path still reaches boot's
// missing-conf guard verbatim (the builder is null-conf-safe and the layer opens
// unconfigured); boot re-reads the SAME loader below, fresh read, unchanged.
const configLoader = new ConfigLoader(paths.root, paths.confRoot);
const dataLayer = await openDataLayer(
	{ structured: { databasePath: paths.dataFile } },
	buildEmbeddingFunction(configLoader.getConf()),
);

const result = await boot(realDeps(paths, dataLayer, configLoader), {
	paths,
	forceKpiGen: process.argv.includes("--force-kpi-gen"),
	forceDomainGen: process.argv.includes("--force-domain-gen"),
});

const persistence = await openPersistence({ databaseUrl });

const reportsDir = resolveReportsDir(result.config.conf, paths.reports);
const plotsDir = resolvePlotsDir(result.config.conf, paths.plots);

// The subagents tier: the runtime's doers AND the titling model are the SAME
// ONE instance (card 4's titling decision — cheap-model semantics are already
// the conf's `llm.subagents`; no new role, no new client).
const subagentsModel = createChatModel(roleModel(result.config.conf, "subagents"));

const runtime = await createAgentRuntime({
	configLoader: result.registry.getConfigLoader(), // the sanctioned seam, injected
	dataLayer,
	models: {
		orchestrator: createChatModel(roleModel(result.config.conf, "orchestrator")),
		// boot's guard makes the null-throw unreachable for every role here.
		subagents: subagentsModel,
		reportWriter: createChatModel(roleModel(result.config.conf, "reportWriter")),
	},
	// The ONE saver for the whole process: durable continuity for API
	// conversations AND REPL threads alike (the REPL never creates a Session
	// row — no part of the REPL's composition touches `sessions`).
	checkpointer: persistence.saver,
	// The redactor's write root: the resolver's derived default, with an
	// operator's optional conf `reports:` override composed here — the same
	// kind of conf-read composition as `buildEmbeddingFunction(conf)` above.
	reportsDir,
	// The plots write root (the create_plot tool): the resolver's derived
	// default, with an operator's optional conf `plots:` override composed
	// here — the same kind of conf-read composition as `buildEmbeddingFunction`
	// above.
	plotsDir,
	// The skills root, ONE path — now env-overridable (`SKILLS_PATH`, the
	// config-folder card's mount seam) over the tracked in-repo fallback the
	// resolver derives; the runtime owns the backend, the permissions and the
	// group conventions (`/analysis/` domains, `/reporting/` redactor); main
	// never names deepagents-relative paths (the S3 boundary, held).
	skills: paths.skills,
	// The prompts root (`PROMPTS_PATH` ?? the tracked fallback): threaded to
	// the three prompt bindings' optional trailing argument inside the runtime
	// — per-call reads, no module state.
	prompts: paths.prompts,
});

if (entry.mode === "cli") {
	// The REPL branch, byte-for-byte the pre-card behavior: interactive with
	// the banner, or the one `--ask` question — stdout carries answers (and
	// nothing else in one-shot), stderr the failures.
	const io = stdIo();
	const code = await runRepl(runtime, io.io, { oneShot: oneShotQuestion(process.argv) });
	io.closeIo();
	// Both persistence consumers ride the one pool: end it only after the REPL
	// (its continuity writes included) is done with it.
	await persistence.close();
	// `process.exitCode` over `process.exit(code)`: a hard exit can truncate large
	// piped answers (Node's stdout writes are asynchronous); the set exit code is
	// delivered on natural exit, after stdout has flushed — and every handle IS
	// closed here: the readline reader ends with `closeIo`, and one-shot stdin is
	// never read, so nothing else holds the process open.
	process.exitCode = code;
} else {
	// The SERVER branch (the default). stdout stays clean: `startServer` writes
	// its listen line to stderr, like every boot line, and SSE frames are the
	// only thing stdout may carry in a piped future.
	//
	// The run-visibility composition (that card): the run REGISTRY (one active
	// run per session, the seq stamper, ring-buffered consumers) over the
	// runtime's narrowed stream face — its terminal bookkeeping owns the
	// session row's `touch` — and the watchdog over the conf's opt-in
	// `run.slowTimeoutSec` (default 300 s), both live refs the graceful stop
	// clears (serving.stop clears them beside server.stop(true)).
	const streamSource = narrowRunSource(runtime);
	const runRegistry = createRunRegistry({
		produce: (threadId, prompt, onProgress) => streamSource(prompt, threadId, onProgress),
		touch: (sessionId, answer) => persistence.sessions.touch(sessionId, answer),
	});
	const runWatchdog = createRunWatchdog({
		registry: runRegistry,
		slowTimeoutMs: (result.config.conf?.run?.slowTimeoutSec ?? 300) * 1000,
	});
	const serving = startServer({
		runtime,
		sessions: persistence.sessions,
		readThreadMessages: persistence.readThreadMessages,
		// The health probe, composed from the SAME persistence pieces (its only
		// consumer is the /api/health route, registered before the bearer gate):
		// the pool seam stays inside src/persistence/, deps only see the throw.
		ping: persistence.ping,
		reportsDir,
		plotsDir,
		// The built SPA (`apps/frontend/build`, the resolver's ninth derived
		// answer): composed ALWAYS in the server branch — the dir may not exist
		// (fresh clone / dev). Then static routes answer their remedy 404 and
		// the boot above stderr-warned once; the API keeps serving.
		staticBuildDir: paths.staticBuild,
		token: entry.token,
		// The titler is the SAME instance the domain subagents run on.
		titleModel: subagentsModel,
		registry: runRegistry,
		watchdog: runWatchdog,
	});
	// The watchdog's 60 s cadence starts with the server, here (serve-level
	// startup): a stopped server scans nothing.
	runWatchdog.start();
	// Graceful shutdown: stop the server (active SSE connections close — a
	// run's answer lives in the checkpointer, not in the socket), then close
	// the pool both persistence consumers share, then exit.
	//
	// **Reentrancy + watchdog.** The stopping flag makes a SECOND signal a
	// force-exit, not a re-run: `stopEverything` is not reentrant (the pool
	// close is one-shot), and a second Ctrl-C is the operator demanding OUT —
	// common pattern, exit 130. The watchdog is a REF'D (not unref'd — it must
	// hold the process open to fire) timer that force-exits if the close has
	// not settled within ~5s, so a wedged pool can never hang the process on
	// the operator's signal; it is cleared on natural completion, which keeps
	// the graceful exit at 0. Both forced exits take 130.
	let stopping = false;
	const stopEverything = (signal: string): void => {
		if (stopping) {
			// A second signal means the operator is done waiting.
			process.exit(130);
		}
		stopping = true;
		console.error(`${signal} — stopping the AgentBI API and closing persistence.`);
		serving.stop();
		const watchdog = setTimeout(() => {
			console.error("persistence close never settled (5s) — force-exiting 130.");
			process.exit(130);
		}, 5000);
		void persistence.close().finally(() => {
			clearTimeout(watchdog);
			process.exit(0);
		});
	};
	process.on("SIGINT", () => stopEverything("SIGINT"));
	process.on("SIGTERM", () => stopEverything("SIGTERM"));
}
