/**
 * Operational Import Composition (with the generation hook)
 *
 * Server-side composition that runs the operational import (schema translation
 * + XLSX sheet ingest) and then, exactly once per data state, the KPI generator.
 *
 * The import is the primary operation. Generation is strictly additive: any
 * failure inside the generator is converted into a warning and a failed
 * `GenerateKPIsResult`, never into an import failure. The import result path and
 * its exit semantics are unchanged.
 *
 * Generation never runs on server startup; it hooks this explicit import. The
 * server serves whatever the layer already holds, which after slice 6 is a
 * machine-written file per KPI and nothing more.
 */

import type { ConfigLoader } from "config";
import type { DataIntegration, DataReference } from "data-integration";
import { generateKPIs, type GenerateKPIsOptions, type GenerateKPIsResult, type LLMClient } from "kpi-generator";
import { ServiceContext } from "./service-context";
import { TestDataImporter } from "./test-data-importer";

export type ImportDataFn = (schemaPath: string, excelPath: string) => Promise<Record<string, DataReference>>;
export type GenerateFn = (options: GenerateKPIsOptions) => Promise<GenerateKPIsResult>;

export interface ImportCompositionOptions {
	/**
	 * The one loader this process reads the domain catalogue with and writes the
	 * generated KPIs through. Constructed by the caller rather than here: the
	 * import script and `main.ts` are separate processes, and each owns its own.
	 */
	configLoader: ConfigLoader;
	schemaPath?: string;
	excelPath?: string;
	/** Regenerate even though the layer already holds KPIs. */
	force?: boolean;
	/** Skip the generation hook entirely (import-only composition). */
	skipGeneration?: boolean;
	/* Injection seams, used by tests and callers with an isolated service. */
	data?: DataIntegration;
	importData?: ImportDataFn;
	generate?: GenerateFn;
	/**
	 * The run's LLM client, and the run's session with it. Required, not defaulted:
	 * the session is created once per process and this process does not generate on
	 * the server's behalf, so building a client here would open a session nobody
	 * owns.
	 */
	llm: LLMClient;
}

export interface ImportCompositionResult {
	tables: Record<string, DataReference>;
	generation: GenerateKPIsResult | null;
}

const DEFAULT_SCHEMA_PATH = "./data_example/schema.sql";
const DEFAULT_EXCEL_PATH = "./data_example/ops_db_export.xlsx";

/**
 * A generation run that failed, as a result. The import is unaffected either way,
 * so the shape is the only place a caller learns it went wrong.
 *
 * `llmAttempts` is 1 rather than 0: a hook that throws may well have reached the
 * provider before it did. Reporting zero would assert the run was free, which is
 * the exact error `llmAttempts` exists to prevent, and a caller budgeting a re-run
 * would under-count it.
 */
function failedGeneration(error: unknown): GenerateKPIsResult {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ran: true,
		written: [],
		skipped: [{ kind: "transport", id: null, reason: `generation failed: ${message}` }],
		llmCalls: 0,
		llmAttempts: 1,
		summary: `Generation failed: ${message}`,
	};
}

/**
 * Imports the operational database and then attempts generation.
 *
 * Generation failures (including a thrown hook) are logged as warnings and do
 * not reject: callers always receive the imported table references.
 */
export async function importOperationalDataWithGeneration(
	options: ImportCompositionOptions,
): Promise<ImportCompositionResult> {
	const importData = options.importData ?? TestDataImporter.importOperationalDatabase;
	const tables = await importData(
		options.schemaPath ?? DEFAULT_SCHEMA_PATH,
		options.excelPath ?? DEFAULT_EXCEL_PATH,
	);

	if (options.skipGeneration === true) {
		return { tables, generation: null };
	}

	const data = options.data ?? ServiceContext.getDataIntegration();
	const generate = options.generate ?? generateKPIs;
	let generation: GenerateKPIsResult;
	try {
		generation = await generate({
			data,
			configLoader: options.configLoader,
			llm: options.llm,
			...(options.force === undefined ? {} : { force: options.force }),
		});
	} catch (error) {
		// `generateKPIs` already isolates its own failures; this guards the boundary
		// so a bug in the hook can still never fail the import.
		generation = failedGeneration(error);
	}
	// A run that wrote nothing is not a failure: a second import over unchanged
	// data is a deliberate no-op, and saying so as a warning would train the
	// operator to ignore the line.
	if (generation.ran && generation.written.length === 0) {
		console.warn(`Generation wrote no KPI: ${generation.summary}`);
	}
	return { tables, generation };
}
