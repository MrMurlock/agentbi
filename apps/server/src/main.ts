/**
 * Main Server Entry Point
 *
 * The wiring, and nothing else: resolve where things are, open the data layer,
 * and hand both to `boot`, which owns the order. It calls `boot` at **module top
 * level** — there is no module-entry guard and no exported function, because a
 * guard here would mean importing this file for its types runs the whole boot:
 * real DuckDB, a real ChromaDB heartbeat, and a paid generation run.
 *
 * (The guard's own spelling is not written here, and that is gate **G1** working:
 * that gate bans the *accessor* everywhere in production code, prose included,
 * because the fragility it guards is the cwd-relative path the accessor produces.
 * The name is in `docs/`.)
 *
 * `--force-gen` is a plain boolean. No `=`, no value, no parsing: the only form is
 * the bare flag, and anything else is a different invocation rather than a variant
 * of this one.
 */

import { boot, realDeps } from "./boot";
import { openDataLayer } from "./data-access";
import { resolvePaths } from "./resolve-paths";

const paths = resolvePaths();
const dataLayer = await openDataLayer({ structured: { databasePath: paths.dataFile } });

const result = await boot(realDeps(paths, dataLayer), { paths, forceGen: process.argv.includes("--force-gen") });

// The one line an operator needs when a run did not go as expected. The log itself
// already says what happened; this says where the layer is and what was decided.
console.log(`Boot complete: ${result.generation}, serving ${result.config.kpis.length} KPI(s) from ${result.root}`);
