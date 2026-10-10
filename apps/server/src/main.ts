/**
 * Main Server Entry Point
 *
 * The wiring, and nothing else: resolve where things are, open the data layer,
 * boot the metric layer (two-rung ladder), build the agent runtime, and end in
 * the REPL — interactive, or one `--ask` question. It runs at **module top
 * level**; there is no module-entry guard and no exported function, because a
 * guard here would mean importing this file for its types runs the whole boot:
 * real DuckDB, a real ChromaDB heartbeat, and a paid generation run. The
 * guard's spelling is not written here — that is gate **G1** working.
 *
 * Order of key reads: `boot` reads an LLM key **lazily** (`createLlm` only
 * inside a stage that runs), so a generating-free boot needs none; the agent
 * roles read their conf-declared keys **eagerly here, AFTER boot** via
 * `createChatModel`, and a missing key fails naming it. The REPL is the
 * user-facing entry point until a web UI exists (no route is wired; the hono
 * `POST /ask` wrap is a future slice over the same `ask()` contract).
 */

import { boot, realDeps } from "./boot";
import { openDataLayer } from "./data-access";
import { resolvePaths } from "./resolve-paths";
import { createAgentRuntime } from "./agents/agent-runtime";
import { roleModel, createChatModel } from "./agents/chat-model";
import { oneShotQuestion, runRepl } from "./agents/repl";
import { stdIo } from "./agents/stdio";

const paths = resolvePaths();
const dataLayer = await openDataLayer({ structured: { databasePath: paths.dataFile } });

const result = await boot(realDeps(paths, dataLayer), {
	paths,
	forceKpiGen: process.argv.includes("--force-kpi-gen"),
	forceDomainGen: process.argv.includes("--force-domain-gen"),
});

const runtime = await createAgentRuntime({
	configLoader: result.registry.getConfigLoader(), // the sanctioned seam, injected
	dataLayer,
	models: {
		orchestrator: createChatModel(roleModel(result.config.conf, "orchestrator")),
		// boot's guard makes the null-throw unreachable for both roles.
		subagents: createChatModel(roleModel(result.config.conf, "subagents")),
	},
});

const io = stdIo();
const code = await runRepl(runtime, io.io, { oneShot: oneShotQuestion(process.argv) });
io.closeIo();
// `process.exitCode` over `process.exit(code)`: a hard exit can truncate large
// piped answers (Node's stdout writes are asynchronous); the set exit code is
// delivered on natural exit, after stdout has flushed — and every handle IS
// closed here: the readline reader ends with `closeIo`, and one-shot stdin is
// never read, so nothing else holds the process open.
process.exitCode = code;
