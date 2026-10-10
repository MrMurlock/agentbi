/**
 * Operational Data Import (server-side composition)
 *
 * Recomposed from the data-integration package (which is app-agnostic): runs the
 * operational schema SQL, then ingests each sheet of the XLSX export as a durable
 * base reference whose id matches the table name. Re-running overwrites id-stably.
 *
 * **This script does not generate.** Generation moved to boot: the layer is produced
 * once, when the process starts, and the metric layer's trigger is the log beside it
 * rather than anything this import knows. So there is no override here either — the
 * `--force-kpi-gen` / `--force-domain-gen` flags belong to `bun run start`, and that is
 * a different command doing a different thing.
 *
 * The import inputs are the operator's, in that order: the two positional arguments,
 * then `OPS_SCHEMA_PATH` / `OPS_EXCEL_PATH`, then the default in the `db:ops:import`
 * package script. **There is no default in this file** — the `./data_example/…`
 * literal that used to be here resolved against this process's cwd, `apps/server/`,
 * where that directory has never existed.
 *
 * Usage: bun run db:ops:import [schema.sql] [ops_db_export.xlsx]
 */

import { openDataLayer } from "../data-access";
import { importOperationalData, listImportedTables } from "../import-ops";
import { resolvePaths } from "../resolve-paths";

// One resolution of where everything lives, shared with `main.ts`, so this process
// and the serving process cannot disagree about a layer or a database.
const paths = resolvePaths();

// A positional > the environment variable > the package script's default.
const positional = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const schemaPath = positional[0] ?? paths.schema;
const excelPath = positional[1] ?? paths.excel;

async function main(): Promise<void> {
	if (schemaPath === undefined || excelPath === undefined) {
		const missing = [
			schemaPath === undefined ? "OPS_SCHEMA_PATH" : null,
			excelPath === undefined ? "OPS_EXCEL_PATH" : null,
		]
			.filter((name): name is string => name !== null)
			.join(" and ");
		throw new Error(
			`The operational import needs ${missing}: pass them as the first two arguments, or set them in the ` +
				"environment. There is no default in app code — data_example/ is untracked, so a fresh clone has " +
				"nothing to name. Running through `bun run db:ops:import` supplies one.",
		);
	}

	// Explicit, for the same reason as in `main.ts`: the cwd-relative default in
	// data-integration's schema names a different file depending on who started the
	// process.
	const data = await openDataLayer({ structured: { databasePath: paths.dataFile } });
	try {
		const tables = await importOperationalData(data, schemaPath, excelPath);
		const imported = await listImportedTables(data);
		console.log(`Imported ${Object.keys(tables).length} tables: ${imported.join(", ")}`);
	} finally {
		await data.close();
	}
}

main().catch((error) => {
	console.error("Operational import failed:", error);
	process.exitCode = 1;
});
