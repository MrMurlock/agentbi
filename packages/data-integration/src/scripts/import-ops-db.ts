#!/usr/bin/env bun
import { DataIntegrationService } from "@/core";
import { getConfig } from "@/config";

async function main() {
	const config = getConfig();
	const dataIntegration = new DataIntegrationService(config);

	try {
		console.log("Initializing Data Integration Service...");
		await dataIntegration.initialize();
		console.log("✓ Data Integration Service initialized");

		const schemaPath = "./docs/schema.sql";
		const excelPath = "./docs/ops_db_export.xlsx";

		console.log(`Importing operational database from ${excelPath}...`);
		const results = await dataIntegration.importOperationalDatabase(schemaPath, excelPath);

		console.log("✓ Operational database imported successfully");
		console.log("Imported tables:", Object.keys(results));

		for (const [tableName, reference] of Object.entries(results)) {
			console.log(`  - ${tableName}: ${reference.rowCount} rows`);
		}

		const health = await dataIntegration.healthCheck();
		console.log("Health check:", health);

		await dataIntegration.close();
		console.log("✓ Data Integration Service closed");
	} catch (error) {
		console.error("Error during import:", error);
		process.exit(1);
	}
}

main();