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
 * `createChatModel` — now THREE roles (orchestrator, subagents, and, since S6,
 * the redactor's `reportWriter`) — and a missing key fails naming it. The
 * eager read includes the reportWriter role too, as an accepted posture
 * change (S6): the redactor's spec holds a construction-time reference, so
 * its model must exist at startup regardless. The REPL is the
 * user-facing entry point until a web UI exists (no route is wired; the hono
 * `POST /ask` wrap is a future slice over the same `ask()` contract).
 *
 * **Persistence is composed HERE, one pool for both consumers** (S3): a single
 * `DATABASE_URL` pool backs the Prisma Session rows and langgraph's
 * `PostgresSaver` checkpointer, which is injected into the runtime — ONE
 * saver for the whole process, so REPL threads persist too (they never
 * receive Session rows: the REPL gets `ask` alone; only an API conversation
 * owns a `Session`). `DATABASE_URL` is read eagerly here because both
 * entries run on durable continuity, and it is validated FIRST — above the
 * data-layer open and the boot ladder (which can spend the whole LLM
 * generation budget) — so a missing value fails in milliseconds, naming the
 * key (Bun loads `.env` from cwd, same rule as the LLM keys' conf roles).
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

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined) {
	// Validated FIRST, milliseconds in: openDataLayer may heartbeat ChromaDB
	// and boot may spend the whole LLM generation budget, and neither is
	// reachable without the pool both persistence consumers share (G1: the
	// env read stays process.env — no accessor spelling anywhere).
	throw new Error(
		"DATABASE_URL is not set — persistence (Session rows + agent checkpoints) needs it. " +
			"Copy apps/server/.example_env into .env and set the key (Bun loads .env from cwd).",
	);
}

const paths = resolvePaths();
// The ONE `new ConfigLoader` site (G3's occurrence count, moved here from `realDeps`):
// the conf has to be readable BEFORE the data layer opens, because it may name the
// transport the layer opens with. Consequence, deliberate: a malformed conf.yaml
// fails HERE, unwrapped, naming the file; the null-conf path still reaches boot's
// missing-conf guard verbatim (the builder is null-conf-safe and the layer opens
// unconfigured); boot re-reads the SAME loader below, fresh read, unchanged.
const configLoader = new ConfigLoader(paths.root);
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

const runtime = await createAgentRuntime({
	configLoader: result.registry.getConfigLoader(), // the sanctioned seam, injected
	dataLayer,
	models: {
		orchestrator: createChatModel(roleModel(result.config.conf, "orchestrator")),
		// boot's guard makes the null-throw unreachable for every role here.
		subagents: createChatModel(roleModel(result.config.conf, "subagents")),
		reportWriter: createChatModel(roleModel(result.config.conf, "reportWriter")),
	},
	// The ONE saver for the whole process: durable continuity for API
	// conversations AND REPL threads alike (the REPL never creates a Session
	// row — no part of the REPL's composition touches `sessions`).
	checkpointer: persistence.saver,
	// The redactor's write root: the resolver's derived default, with an
	// operator's optional conf `reports:` override composed here — the same
	// kind of conf-read composition as `buildEmbeddingFunction(conf)` above.
	reportsDir: resolveReportsDir(result.config.conf, paths.reports),
	// The plots write root (the create_plot tool): the resolver's derived
	// default, with an operator's optional conf `plots:` override composed
	// here — the same kind of conf-read composition as `buildEmbeddingFunction`
	// above.
	plotsDir: resolvePlotsDir(result.config.conf, paths.plots),
	// The tracked skills tree, ONE root path — the runtime owns the backend,
	// the permissions and the group conventions (`/analysis/` domains,
	// `/reporting/` redactor); main never names deepagents-relative paths (the
	// S3 boundary, held).
	skills: paths.skills,
});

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
