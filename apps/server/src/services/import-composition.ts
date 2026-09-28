/**
 * Operational Import Composition (with the generation trigger)
 *
 * Server-side composition that runs the operational import (schema translation
 * + XLSX sheet ingest) and then, **at most once per data state**, the KPI
 * generator.
 *
 * ## Why the trigger is here and not in the generator
 *
 * The generator is a worker: it runs when asked and pays for every call it makes.
 * It used to carry its own trigger — `kpis.length > 0 && force !== true` — which was
 * removed rather than supplemented, for two reasons. Keeping it would have been
 * *actively wrong*: after any successful run the layer holds KPIs, so that guard
 * would short-circuit and block regeneration when new data arrives, which is the one
 * case generation exists to serve. And it could not record that a run had happened, so
 * a dataset the model cannot certify was charged again on every import — 6 calls,
 * ≈70k prompt tokens, ≈10 minutes, indefinitely — with "never tried" looking exactly
 * like "tried forty times".
 *
 * The replacement keys on a **fingerprint of the derived database**, recorded in a
 * marker beside it. That needs a filesystem and an application path, and the
 * generator may have neither: its own `surface.test.ts` asserts that production
 * modules import nothing outside `config`, `data-integration` and `@langchain/openai`.
 * The seam was decided by the dependency boundary rather than by taste.
 *
 * Two consequences worth stating rather than discovering:
 *
 * - **An empty result is now sticky for that data.** A run that wrote nothing leaves
 *   a marker, so the next import over unchanged data skips instead of paying again.
 *   This is a deliberate trade: a fresh prompt or a new model no longer gets a free
 *   attempt on every import. `--force` is the override, and it is the only one.
 * - **A crash is not sticky.** A marker is written only for a run that *completed*,
 *   whatever it produced. Sticking a thrown hook would turn one transient failure into
 *   a permanently empty layer that only `--force` could clear.
 *
 * The import is the primary operation throughout. Generation is strictly additive: any
 * failure inside it is a warning and a failed `GenerateKPIsResult`, never an import
 * failure. The import result path and its exit semantics are unchanged.
 *
 * Generation never runs on server startup; it hooks this explicit import. The server
 * serves whatever the layer already holds, which is a machine-written file per KPI
 * and nothing more.
 */

import type { ConfigLoader } from "config";
import type { DataIntegration, DataReference } from "data-integration";
import { generateKPIs, type GenerateKPIsOptions, type GenerateKPIsResult, type LLMClient } from "kpi-generator";
import { decideGeneration, defaultDataFile, MARKER_FILENAME, recordRun } from "./generation-marker";
import { ServiceContext } from "./service-context";
import { TestDataImporter } from "./test-data-importer";
import { dirname, join } from "node:path";

export type ImportDataFn = (
	schemaPath: string | undefined,
	excelPath: string | undefined,
) => Promise<Record<string, DataReference>>;
export type GenerateFn = (options: GenerateKPIsOptions) => Promise<GenerateKPIsResult>;

export interface ImportCompositionOptions {
	/**
	 * The one loader this process reads the domain catalogue with and writes the
	 * generated KPIs through. Constructed by the caller rather than here: the
	 * import script and `main.ts` are separate processes, and each owns its own.
	 */
	configLoader: ConfigLoader;
	/**
	 * The operational schema script and workbook, resolved by the caller.
	 *
	 * **No default here, and none is wanted.** `data_example/` is untracked, so a
	 * fresh clone has nothing to name; and the `./data_example/…` literal this used
	 * to carry resolved against the process's cwd — `apps/server/`, where that
	 * directory has never existed — so a run that silently used the default failed
	 * on a missing file rather than saying which variable was unset. The default
	 * lives in the package script, which sets `OPS_SCHEMA_PATH` and
	 * `OPS_EXCEL_PATH`, and an absent pair reaches the importer and is named there.
	 */
	schemaPath?: string;
	excelPath?: string;
	/**
	 * Regenerate even though the marker already matches this data. The only override:
	 * an empty result is sticky, and this is how an operator retries it.
	 */
	force?: boolean;
	/**
	 * The derived database the fingerprint is taken over, and whose directory holds
	 * the marker. Defaults to `DUCKDB_PATH` or the app's own `data/bi.db`; the marker
	 * is always beside the file, so the two can never drift apart.
	 */
	dataFile?: string;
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
 * A run that was not attempted, as a result, so a caller reads a skip through the
 * same shape as a run. `llmAttempts` is 0 — and that is the whole point of the skip:
 * it is the number that was *not* spent.
 */
function skippedGeneration(reason: string): GenerateKPIsResult {
	return {
		ran: false,
		written: [],
		skipped: [],
		llmCalls: 0,
		llmAttempts: 0,
		summary: `Generation skipped: ${reason}`,
	};
}

/**
 * Imports the operational database and then generates against it, at most once per
 * data state.
 *
 * The order matters and is not incidental: the import **writes** the database, so the
 * fingerprint is taken afterwards. Fingerprinting first would hash the pre-import
 * file, compare it with a marker recorded from a post-import one, and regenerate on
 * every single run — the exact loop this exists to close.
 *
 * Generation failures (including a thrown hook) are logged as warnings and do not
 * reject: callers always receive the imported table references.
 */
export async function importOperationalDataWithGeneration(
	options: ImportCompositionOptions,
): Promise<ImportCompositionResult> {
	const importData = options.importData ?? TestDataImporter.importOperationalDatabase;
	// Passed through as given, defaults and all. The two paths arrive undefined when
	// the caller configured none, and the importer says which variable is missing
	// rather than this module inventing a path that does not exist.
	const tables = await importData(options.schemaPath, options.excelPath);

	if (options.skipGeneration === true) {
		return { tables, generation: null };
	}

	const dataFile = options.dataFile ?? defaultDataFile();
	const markerPath = join(dirname(dataFile), MARKER_FILENAME);

	// The decision is logged whether or not it goes on to generate, so a surprising
	// regeneration — and the false positives a file hash necessarily has — are
	// visible rather than mysterious. The layer size is offered lazily and consulted
	// only when there is no marker, which is the one ambiguous case.
	let decision: Awaited<ReturnType<typeof decideGeneration>>;
	try {
		decision = await decideGeneration({
			markerPath,
			dataFile,
			force: options.force,
			layerKpiCount: async () => (await options.configLoader.get()).kpis.length,
		});
	} catch (error) {
		// A missing or unreadable database is not a reason to skip generation: the
		// generator is about to fail on the same file, and reporting *that* is more
		// useful than reporting a fingerprint error first.
		console.warn(`Could not fingerprint ${dataFile} (${error instanceof Error ? error.message : String(error)}); generating anyway`);
		decision = {
			generate: true,
			reason: "fingerprinting failed; generating anyway",
			fingerprint: "",
			dataBytes: 0,
			previous: null,
		};
	}
	console.log(`Generation trigger: ${decision.reason}`);

	if (!decision.generate) {
		return { tables, generation: skippedGeneration(decision.reason) };
	}

	const data = options.data ?? ServiceContext.getDataIntegration();
	const generate = options.generate ?? generateKPIs;
	let generation: GenerateKPIsResult;
	try {
		generation = await generate({
			data,
			configLoader: options.configLoader,
			llm: options.llm,
		});
	} catch (error) {
		// `generateKPIs` already isolates its own failures; this guards the boundary
		// so a bug in the hook can still never fail the import. **No marker is
		// written here on purpose** — a crash is not an outcome, and sticking one
		// would make a transient failure permanent.
		generation = failedGeneration(error);
		return { tables, generation };
	}

	// The stickiness rule, in one condition, on the exact field the marker reports.
	//
	// The decision turns on the difference between **an empty result and no result at
	// all**, and `llmCalls` already carries it — it counts calls that *completed*,
	// while `llmAttempts` counts calls merely made. So:
	//
	// - `llmCalls > 0`, `written === 0` — the model ran and certified nothing. **Sticky.**
	//   This is the case the marker exists for, and it is what stops 6 calls per import
	//   forever on a dataset the model cannot certify.
	// - `llmCalls === 0`, `llmAttempts > 0` — every call failed in transport. **Not
	//   sticky.** Nothing was generated, so nothing was decided, and a wrong API key must
	//   not be able to make itself permanent: the next import is free to try again. A
	//   configuration error is not a verdict on the data.
	// - `llmAttempts === 0` — no call was even attempted. Excluded by the same
	//   condition, because attempts >= calls always; a result with nothing attempted has
	//   nothing to record either.
	//
	// A **partial** result (`llmCalls > 0`, some domains failed in transport) is
	// sticky, and deliberately so: a partial result *is* a result — the loop finished
	// and decided every candidate it reached — and the alternative reopens the loop this
	// marker closes, since one chronically-429ing domain would stop any run from ever
	// being recorded. The shortfall is not hidden: the marker carries `llmAttempts` and
	// the run's summary, so the next skip states what the previous run cost.
	if (generation.llmCalls > 0) {
		let recorded = true;
		try {
			await recordRun(markerPath, {
				fingerprint: decision.fingerprint,
				dataFile,
				dataBytes: decision.dataBytes,
				llmAttempts: generation.llmAttempts,
				written: generation.written.length,
				summary: generation.summary,
			});
		} catch (error) {
			recorded = false;
			// The marker is a **cache**, and a cache write that fails must never fail
			// the write that succeeded: the KPIs are already on disk, and this module's
			// contract is that generation is strictly additive.
			//
			// But the failure is not a nuisance, and the warning must not read like one.
			// Nothing was recorded, so **the loop this change exists to close is back**:
			// the next import over this same data will pay for the whole run again, and
			// every one of those runs ends here. Saying "could not write the marker"
			// alone would invite exactly the wrong reading, so it is stated as the
			// condition it is, with what to do about it.
			console.warn(
				`Generation finished and wrote ${generation.written.length} KPI(s), but the marker could not be written ` +
					`(${error instanceof Error ? error.message : String(error)}). The KPIs are on disk and this import ` +
					"succeeded — but nothing was recorded, so **the loop this change exists to close is back**: the " +
					"next import over this same data will pay for a full generation run again, and every one of those " +
					`will end here too. Fix the marker path (${markerPath}) — a read-only mount, a permissions change, ` +
					"or a non-directory at that path — or pass --force and accept the repeated cost.",
			);
		}
		// Gated on the record actually landing, not merely attempted. When the write
		// failed, the marker is absent, so the next import does **not** skip — it pays
		// again, which the warning above has already said. Claiming "recorded, so the
		// next import will skip" here would have the module contradicting itself, and
		// would be the more dangerous of the two mistakes: it would tell the operator
		// the cost has stopped when it has not.
		if (recorded && generation.written.length === 0) {
			// Worth a warning: the next import will now skip, so an empty layer stops
			// being retried and the operator should know that now rather than wonder
			// later. `--force` is the way back.
			console.warn(
				`Generation wrote no KPI: ${generation.summary} — recorded, so the next import over this same data will skip. ` +
					"Pass --force to try again.",
			);
		}
	} else {
		// Not a silent omission: a run that produced no answer at all must not leave a
		// marker, and the operator should be told why the next import will retry.
		console.warn(
			`Generation completed ${generation.llmAttempts} attempt(s) and none of them succeeded ` +
				`(${generation.summary}) — no marker recorded, so the next import will try again. ` +
				"Check the provider key and connectivity.",
		);
	}
	return { tables, generation };
}
