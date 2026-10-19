/**
 * The operational dataset's shape.
 *
 * The import lives here rather than in the app's composition barrel because it
 * knows one thing about the data and nothing about the metric layer: the
 * `data-integration` package is app-agnostic and knows nothing about this
 * dataset, so the composition that loads it has to live on this side of the
 * boundary. The shape is the operational schema run as a script, then each sheet
 * of the XLSX export ingested as a durable base reference whose id is the table
 * name — so re-running overwrites id-stably and a table is addressable by its own
 * name.
 *
 * **Both the schema translation and the table listing survived the move out of the
 * file that used to hold them**, and both are load-bearing:
 *
 * - `translateSqliteSchemaToDuckdb` was `test-data-importer.ts:24-42`, in a file
 *   whose name said "test" and whose purpose was not testing. It moves here
 *   because it is a statement about **this dataset's** schema dialect — the
 *   exported SQL is written in SQLite's — and that is the same fact this module
 *   exists to encode. It is exported rather than inlined because it is the one
 *   piece of the old file a caller may want to check, and because a function that
 *   is only ever called once still deserves a name that says what it is.
 * - `listImportedTables` was `getImportedTables`, live at `import-ops-data.ts:69`
 *   — the CLI's own report of what it loaded. Renamed because "imported" said
 *   nothing about the *caller* and because the new name matches the verb this
 *   module is built around. Its signature changes from a static method reading
 *   `ServiceContext` to a function taking the data layer, which is what the
 *   services module publishes.
 */

import type { DataIntegration, DataReference } from "data-integration";

/**
 * The operational schema is written in SQLite dialect ("adapted from PostgreSQL
 * for SQLite compatibility"). The data-integration layer is analytical, so the
 * composition strips OLTP-only artifacts and keeps schema only — the XLSX export
 * carries the full data with explicit ids.
 *
 * Every rule here is *subtractive on purpose*: the export arrives with rows that
 * already have their ids, so anything the schema script inserts would duplicate
 * them, and a table that survives as an empty shell is a table the layer will
 * later try to generate KPIs against and find empty.
 */
export function translateSqliteSchemaToDuckdb(script: string): string {
	let out = script.replaceAll(/ AUTOINCREMENT/gi, "");
	out = out.replaceAll(/\s*ON (DELETE|UPDATE)\s+(RESTRICT|CASCADE|SET NULL|SET DEFAULT|NO ACTION)/gi, "");
	out = out.replaceAll(
		/\s*CONSTRAINT\s+\w+\s+FOREIGN KEY[\s\S]*?REFERENCES\s+\w+\s*\([^)]*\)(\s*ON (DELETE|UPDATE)\s+\w+(\s+\w+)*)*/gi,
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

/** Every base reference the import created, keyed by table name. */
export type ImportedTables = Record<string, DataReference>;

/**
 * Run the operational schema, then ingest each sheet of the XLSX export.
 *
 * Both paths are **required and have no default**: the caller resolves them, and
 * the `db:ops:import` package script's `OPS_SCHEMA_PATH` / `OPS_EXCEL_PATH` are
 * where a default lives. An absent path is reported by name by the caller, because
 * the alternative — a literal for the untracked sample tree — resolved against
 * `apps/server/` and named a file that was never there.
 */
export async function importOperationalData(
	data: DataIntegration,
	schemaPath: string,
	excelPath: string,
): Promise<ImportedTables> {
	const schemaScript = await Bun.file(schemaPath).text();
	await data.executeScript(translateSqliteSchemaToDuckdb(schemaScript));

	const XLSX = await import("xlsx");
	const buffer = await Bun.file(excelPath).arrayBuffer();
	const workbook = XLSX.read(buffer, { type: "array" });

	const results: ImportedTables = {};
	for (const sheetName of workbook.SheetNames) {
		const table = sheetName.toLowerCase();
		const reference = await data.ingest(
			{ type: "xlsx", path: excelPath, sheet: sheetName },
			{ id: table, targetTable: table, tag: "test_operational" },
		);
		results[table] = reference;
	}

	console.log(`Operational data imported. Tables: ${Object.keys(results).join(", ")}`);
	return results;
}

/**
 * The tables this database holds, excluding the layer's own bookkeeping.
 *
 * Best-effort by design: a failure here is reported and answered with an empty
 * list rather than thrown, because this is a **report** on what a previous import
 * left behind. Throwing would make an unreadable database look like a failed
 * import, when the import may well have succeeded.
 */
export async function listImportedTables(data: DataIntegration): Promise<string[]> {
	try {
		const reference = await data.query(
			undefined,
			"SELECT table_name AS name FROM information_schema.tables " +
				"WHERE table_schema = 'main' AND table_name NOT LIKE '\\_di%' ORDER BY table_name",
		);
		const result = await data.read(reference);
		return result.rows.map((row) => String(row.name));
	} catch (error) {
		console.warn("Failed to list imported tables:", error);
		return [];
	}
}
