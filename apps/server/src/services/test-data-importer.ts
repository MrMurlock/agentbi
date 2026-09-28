/**
 * Test Data Importer
 *
 * TESTING ONLY - Utility for importing test data scenarios.
 * This should NEVER be used in production startup or normal operations.
 * Data import should be handled through future API endpoints.
 *
 * The operational-DB import lives here (server-side composition) since the
 * data-integration package knows nothing about app-specific datasets: it runs
 * the schema script, then ingests each sheet of the XLSX export as a durable
 * base reference whose id is the table name.
 */

import { ServiceContext } from "./service-context";
import type { DataReference } from "data-integration";

/**
 * The operational schema is written in SQLite dialect ("adapted from PostgreSQL
 * for SQLite compatibility"). The data-integration layer is analytical, so the
 * composition strips OLTP-only artifacts and keeps schema only — the XLSX export
 * carries the full data with explicit ids.
 */
function translateSqliteSchemaToDuckdb(script: string): string {
	let out = script.replaceAll(/ AUTOINCREMENT/gi, "");
	out = out.replaceAll(/\s*ON (DELETE|UPDATE)\s+(RESTRICT|CASCADE|SET NULL|SET DEFAULT|NO ACTION)/gi, "");
	out = out.replaceAll(
		/\s*CONSTRAINT\s+\w+\s*FOREIGN KEY[\s\S]*?REFERENCES\s+\w+\s*\([^)]*\)(\s*ON (DELETE|UPDATE)\s+\w+(\s+\w+)*)*/gi,
		"",
	);
	out = out.replaceAll(/DEFAULT\s*\(datetime\('now'\)\)/gi, "DEFAULT current_timestamp");
	out = out.replaceAll(/CREATE\s+INDEX[\s\S]*?;/gi, "");
	out = out.replaceAll(/INSERT\s+INTO[\s\S]*?;/gi, "");
	out = out.replaceAll(/CREATE\s+TABLE\s+/gi, "CREATE TABLE IF NOT EXISTS ");
	out = out.replaceAll(/,(\s*,)+/g, ",");
	out = out.replaceAll(/,\s*\)/g, "\n)");
	return out;
}

/**
 * Utility class for importing test data
 * WARNING: This is for testing purposes only
 */
export class TestDataImporter {
	/**
	 * Import operational database for testing.
	 * Loads the schema SQL, then ingests each sheet of the XLSX export as a
	 * durable base reference (id = table name). Re-running overwrites id-stably.
	 *
	 * Both paths are **required and have no default**: the caller resolves them, and
	 * the package script's `OPS_SCHEMA_PATH` / `OPS_EXCEL_PATH` are where a default
	 * lives. An absent path is reported by name below, because the alternative — a
	 * `./data_example/…` literal — resolved against `apps/server/` and named a file
	 * that was never there.
	 *
	 * @param schemaPath Path to the schema SQL file
	 * @param excelPath Path to the XLSX export
	 * @returns Dataset references for imported tables, keyed by table name
	 */
	static async importOperationalDatabase(
		schemaPath: string | undefined,
		excelPath: string | undefined,
	): Promise<Record<string, DataReference>> {
		if (schemaPath === undefined || excelPath === undefined) {
			const missing = [
				schemaPath === undefined ? "OPS_SCHEMA_PATH" : null,
				excelPath === undefined ? "OPS_EXCEL_PATH" : null,
			].filter((name): name is string => name !== null);
			throw new Error(
				`The operational import needs ${missing.join(" and ")}: pass them as the first two ` +
					"`db:ops:import` arguments, or set them in the environment. There is no default in " +
					"app code — `data_example/` is untracked, so a fresh clone has nothing to name.",
			);
		}

		if (!ServiceContext.isInitialized()) {
			throw new Error(
				"ServiceContext not initialized. Call initialize() before importing test data.",
			);
		}

		try {
			const service = ServiceContext.getDataIntegration();
			const schemaScript = await Bun.file(schemaPath).text();
			await service.executeScript(translateSqliteSchemaToDuckdb(schemaScript));

			const XLSX = await import("xlsx");
			const buffer = await Bun.file(excelPath).arrayBuffer();
			const workbook = XLSX.read(buffer, { type: "array" });

			const results: Record<string, DataReference> = {};
			for (const sheetName of workbook.SheetNames) {
				const table = sheetName.toLowerCase();
				const reference = await service.ingest(
					{ type: "xlsx", path: excelPath, sheet: sheetName },
					{ id: table, targetTable: table, tag: "test_operational" },
				);
				results[table] = reference;
			}

			console.log(
				`Test data imported successfully. Tables: ${Object.keys(results).join(", ")}`,
			);
			return results;
		} catch (error) {
			throw new Error(`Test data import failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Clear all test data from the database.
	 * Purges every reference and base table, then reinitializes a clean service.
	 *
	 * WARNING: This will delete ALL data in the database
	 */
	static async clearTestData(): Promise<void> {
		if (!ServiceContext.isInitialized()) {
			throw new Error(
				"ServiceContext not initialized. Call initialize() before clearing test data.",
			);
		}

		try {
			const service = ServiceContext.getDataIntegration();
			await service.purge({ all: true });
			console.log("Test data cleared successfully");
		} catch (error) {
			throw new Error(`Test data cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Check if test data has been imported
	 * @returns true if the common operational base reference resolves
	 */
	static async hasTestData(): Promise<boolean> {
		if (!ServiceContext.isInitialized()) {
			return false;
		}

		try {
			const service = ServiceContext.getDataIntegration();
			await service.resolve("sales_order");
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * Get list of imported tables (lineage roots), excluding internal metadata tables
	 * @returns Array of table names
	 */
	static async getImportedTables(): Promise<string[]> {
		if (!ServiceContext.isInitialized()) {
			return [];
		}

		try {
			const service = ServiceContext.getDataIntegration();
			const reference = await service.query(
				undefined,
				"SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'main' AND table_name NOT LIKE '\\_di%' ORDER BY table_name",
			);
			const result = await service.read(reference);
			return result.rows.map((row) => String(row.name));
		} catch (error) {
			console.warn("Failed to get imported tables:", error);
			return [];
		}
	}

	/**
	 * Import CSV data for testing
	 * @param csvPath Path to CSV file
	 * @param targetTable Target table name (also used as the base reference id)
	 * @returns Dataset reference
	 */
	static async importCSV(
		csvPath: string,
		targetTable: string,
	): Promise<DataReference> {
		if (!ServiceContext.isInitialized()) {
			throw new Error(
				"ServiceContext not initialized. Call initialize() before importing CSV data.",
			);
		}

		try {
			const service = ServiceContext.getDataIntegration();
			const reference = await service.ingest(
				{ type: "csv", path: csvPath },
				{ id: targetTable, targetTable, tag: "test_import" },
			);
			console.log(`CSV data imported to table: ${targetTable}`);
			return reference;
		} catch (error) {
			throw new Error(`CSV import failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * Create a test table with sample data.
	 * The facade ingests the rows as CSV content: schema detection and bulk
	 * insert are handled by the kernel, and the reference is lineage-recorded.
	 *
	 * @param tableName Name of the test table (also the base reference id)
	 * @param sampleData Sample data to insert
	 * @returns Dataset reference
	 */
	static async createTestTable(
		tableName: string,
		sampleData: Record<string, unknown>[],
	): Promise<DataReference> {
		if (!ServiceContext.isInitialized()) {
			throw new Error(
				"ServiceContext not initialized. Call initialize() before creating test table.",
			);
		}

		if (sampleData.length === 0) {
			throw new Error("Sample data cannot be empty");
		}

		try {
			const service = ServiceContext.getDataIntegration();
			const columns = Object.keys(sampleData[0] ?? {});
			const escapeCsv = (value: unknown): string => {
				const text = value === null || value === undefined ? "" : String(value);
				return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
			};
			const csv = [
				columns.join(","),
				...sampleData.map((row) => columns.map((column) => escapeCsv(row[column])).join(",")),
			].join("\n");

			const reference = await service.ingest(
				{ type: "csv", content: csv },
				{ id: tableName, targetTable: tableName, tag: "test_import" },
			);
			console.log(`Test table created: ${tableName} with ${sampleData.length} rows`);
			return reference;
		} catch (error) {
			throw new Error(`Test table creation failed: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}
