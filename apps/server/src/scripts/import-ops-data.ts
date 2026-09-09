/**
 * Operational Data Import (server-side composition)
 *
 * Recomposed from the data-integration package (which is app-agnostic): runs the
 * operational schema SQL, then ingests each sheet of the XLSX export as a durable
 * base reference whose id matches the table name. Re-running overwrites id-stably.
 *
 * Defaults point at data_example/ (the actual location of the schema and export).
 */

import { ServiceContext } from "../services/service-context";
import { TestDataImporter } from "../services/test-data-importer";

// Resolve data_example/ relative to the repo root (the script may run with any cwd).
const repoRoot = new URL("../../../..", import.meta.url).pathname;
const schemaPath = process.argv[2] ?? `${repoRoot}/data_example/schema.sql`;
const excelPath = process.argv[3] ?? `${repoRoot}/data_example/ops_db_export.xlsx`;

async function main(): Promise<void> {
	try {
		await ServiceContext.initialize();

		const health = await ServiceContext.healthCheck();
		if (!health.overall) {
			throw new Error(`Services are not healthy: ${JSON.stringify(health)}`);
		}

		const results = await TestDataImporter.importOperationalDatabase(schemaPath, excelPath);
		const tables = await TestDataImporter.getImportedTables();
		console.log(`Imported ${Object.keys(results).length} tables: ${tables.join(", ")}`);
	} finally {
		await ServiceContext.shutdown();
	}
}

main().catch((error) => {
	console.error("Operational import failed:", error);
	process.exitCode = 1;
});
