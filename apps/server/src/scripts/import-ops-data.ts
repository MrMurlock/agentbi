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
 * the loader's memoization safe — no process both generates and serves.
 *
 * Defaults point at data_example/ (the actual location of the schema and export).
 *
 * Usage: bun run db:ops:import [schema.sql] [ops_db_export.xlsx] [--force]
 */

import { ConfigLoader } from "config";
import { createSessionId, createZenClient } from "kpi-generator";
import { CONFIG_PATH } from "../config-path";
import { importOperationalDataWithGeneration } from "../services/import-composition";
import { ServiceContext } from "../services/service-context";
import { TestDataImporter } from "../services/test-data-importer";

// Resolve paths relative to this module (the script may run with any cwd).
// The metric-layer root comes from the app's own statement of where it lives,
// shared with `main.ts`, so the process that generates and the process that
// serves cannot read and write different layers.
const repoRoot = new URL("../../../..", import.meta.url).pathname;
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const schemaPath = positional[0] ?? `${repoRoot}/data_example/schema.sql`;
const excelPath = positional[1] ?? `${repoRoot}/data_example/ops_db_export.xlsx`;
const force = process.argv.includes("--force");

async function main(): Promise<void> {
	try {
		await ServiceContext.initialize();

		const health = await ServiceContext.healthCheck();
		if (!health.overall) {
			throw new Error(`Services are not healthy: ${JSON.stringify(health)}`);
		}

		// One session for the whole generation run, and one client that makes every
		// call of it. The generator never creates a client itself, so the session
		// invariant is this process's to keep.
		const llm = createZenClient({ sessionId: createSessionId() });

		const { tables, generation } = await importOperationalDataWithGeneration({
			configLoader: new ConfigLoader(CONFIG_PATH),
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
