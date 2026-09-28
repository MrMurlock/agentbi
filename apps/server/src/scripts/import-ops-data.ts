/**
 * Operational Data Import (server-side composition)
 *
 * Recomposed from the data-integration package (which is app-agnostic): runs the
 * operational schema SQL, then ingests each sheet of the XLSX export as a durable
 * base reference whose id matches the table name. Re-running overwrites id-stably.
 *
 * After a successful import the KPI generator is invoked **at most once per data
 * state**. Whether it runs is decided here, by the composition, from a fingerprint of
 * the database this import just wrote: the same bytes means a run already happened,
 * so nothing is paid for, and a run that wrote nothing is recorded so the next
 * import over the same data skips rather than paying again. `--force` overrides both.
 *
 * The old trigger was "the layer already holds KPIs", which could not record that a
 * run happened — so a dataset the model cannot certify cost 6 calls and ≈10 minutes
 * on *every* import, indefinitely. It was also removed rather than kept alongside
 * the fingerprint, because it would have blocked regeneration when new data arrived.
 *
 * Generation failure never fails the import.
 *
 * This process constructs its **own** `ConfigLoader`: it reads the domain
 * catalogue with it and writes the generated KPIs through it, and it is the only
 * process here that writes. `main.ts` builds a separate one, which is what makes
 * the loader's memoization safe — no process both generates and serves. Both get
 * the layer root from `resolvePaths()`, so the two cannot disagree about it.
 *
 * The import inputs are the operator's, in that order: the two positional
 * arguments, then `OPS_SCHEMA_PATH` / `OPS_EXCEL_PATH`, then the default in the
 * `db:ops:import` package script. **There is no default in this file** — the
 * `./data_example/…` literal that used to be here resolved against this process's
 * cwd, `apps/server/`, where that directory has never existed.
 *
 * Usage: bun run db:ops:import [schema.sql] [ops_db_export.xlsx] [--force]
 */

import { ConfigLoader } from "config";
import { createSessionId, createZenClient } from "kpi-generator";
import { resolvePaths } from "../resolve-paths";
import { importOperationalDataWithGeneration } from "../services/import-composition";
import { ServiceContext } from "../services/service-context";
import { TestDataImporter } from "../services/test-data-importer";

// One resolution of where everything lives, shared with `main.ts` so the process
// that generates and the process that serves cannot read and write different
// layers. The import inputs are the operator's to give — see the precedence note
// on `schemaPath` below.
const paths = resolvePaths();

// Precedence: a positional CLI argument, then `OPS_SCHEMA_PATH` /
// `OPS_EXCEL_PATH`, then the default in the package script. The default is *not*
// here: `data_example/` is untracked, so a fresh clone has nothing to name, and
// a literal in this file resolved against the wrong base — `./data_example/…`
// under `apps/server`, where it has never existed. The script supplies it as an
// environment variable, so an operator who overrides the variable still wins.
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const schemaPath = positional[0] ?? paths.schema;
const excelPath = positional[1] ?? paths.excel;
const force = process.argv.includes("--force");

async function main(): Promise<void> {
	try {
		// Explicit, for the same reason as in `main.ts`: the cwd-relative default in
		// `data-integration`'s schema names a different file depending on who
		// started the process.
		await ServiceContext.initialize({ structured: { databasePath: paths.dataFile } });

		const health = await ServiceContext.healthCheck();
		if (!health.overall) {
			throw new Error(`Services are not healthy: ${JSON.stringify(health)}`);
		}

		// One session for the whole generation run, and one client that makes every
		// call of it. The generator never creates a client itself, so the session
		// invariant is this process's to keep.
		const llm = createZenClient({ sessionId: createSessionId() });

		const { tables, generation } = await importOperationalDataWithGeneration({
			configLoader: new ConfigLoader(paths.root),
			schemaPath,
			excelPath,
			llm,
			force,
		});
		const importedTables = await TestDataImporter.getImportedTables();
		console.log(`Imported ${Object.keys(tables).length} tables: ${importedTables.join(", ")}`);
		if (generation !== null) {
			console.log(generation.summary);
			for (const skip of generation.skipped) {
				console.warn(`  skipped ${skip.id ?? "(no id)"} [${skip.kind}]: ${skip.reason}`);
			}
		}
	} finally {
		await ServiceContext.shutdown();
	}
}

main().catch((error) => {
	console.error("Operational import failed:", error);
	process.exitCode = 1;
});
