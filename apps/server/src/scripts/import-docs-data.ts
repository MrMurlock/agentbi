/**
 * Company-Context Document Import (server-side composition)
 *
 * One command for the operator: `bun run db:docs:import [dir]`, mirroring the
 * `db:ops:import` contract — a positional argument, then the resolver's
 * `DOCS_IMPORT_PATH` answer, then the default in the package script. It scans
 * that directory top-level and ingests every supported file into the single
 * `company-context` collection, each file with `replaceSource: true`, so
 * re-running is THE operator recovery (sequenced: stop the server, import,
 * start the server — DuckDB is single-writer) and an edited file leaves no
 * stale chunks behind.
 *
 * The EF is ONE `buildEmbeddingFunction(readConf(paths.confRoot))` of the SAME
 * conf location the serving process reads (CONFIG_ROOT names the config folder),
 * threaded through the same
 * `openDataLayer(config, ef)` seam — ingest-time and query-time embeddings come
 * from one function, and every chunk carries `embedding_model`, the conf's
 * model or the pinned mechanism name `chroma-default`. **No
 * `new ConfigLoader` here** (gate G3 counts across this scripts/ directory):
 * the conf arrives through the S2 reader.
 *
 * Order is pinned: resolve → scan → initialize → loop. `openDataLayer` only
 * constructs, so resolution and the scan run at ZERO engine cost — a doomed
 * run (no input resolvable, or a nonexistent corpus on a fresh clone) names its
 * error with no `bi.db` fabricated and no chroma heartbeat. Then ONE explicit
 * `initialize()` before the loop: a lazy init would instead happen inside the
 * per-file loop and re-fail per file (the facade nulls its initialization
 * promise on rejection), misreporting one infra outage as N file offenders.
 *
 * Usage: bun run db:docs:import [company-context-dir]
 */

import { readConf } from "config";
import {
	CHROMA_DEFAULT_EMBEDDING_MODEL,
	COMPANY_CONTEXT_COLLECTION,
	importCompanyContext,
	resolveDocsImportTarget,
	scanCompanyContextFiles,
} from "../company-context";
import { openDataLayer } from "../data-access";
import { buildEmbeddingFunction } from "../embeddings";
import { resolvePaths } from "../resolve-paths";

async function main(): Promise<void> {
	// One resolution of where everything lives, shared with `main.ts`, so this
	// process and the serving process cannot disagree about a layer or a
	// database — INSIDE `main()` so a malformed conf.yaml escapes through the
	// same catch as every other named failure, not as a module-eval error.
	const paths = resolvePaths();
	const conf = readConf(paths.confRoot);
	const ef = buildEmbeddingFunction(conf);
	// Constructs only; engines initialize at the first facade call — or at the
	// explicit pre-loop `initialize()` the loop is pinned behind.
	const data = await openDataLayer(
		{ structured: { databasePath: paths.dataFile } },
		ef,
	);
	try {
		// Careful order — doomed runs cost ZERO engine init (the ops script's
		// missing-arg-before-openDataLayer precedent, carried past the open):
		const target = resolveDocsImportTarget(process.argv.slice(2), paths.docs);
		const scan = scanCompanyContextFiles(target);
		// Fail-fast, BEFORE the loop: one InitializationError is the whole outage
		// story, and the report shape stays whole — a throw above this line
		// imported nothing, so no report pretends otherwise.
		await data.initialize();
		const report = await importCompanyContext(data, scan, {
			embeddingModel: conf?.embeddings?.model ?? CHROMA_DEFAULT_EMBEDDING_MODEL,
		});
		console.log(
			`Imported ${report.imported.length} file(s) into '${COMPANY_CONTEXT_COLLECTION}': ` +
				`${report.failed.length} failed, ${report.skipped.length} skipped`,
		);
		for (const offender of report.failed) {
			console.error(`FAILED: ${offender.path}: ${offender.cause}`);
		}
		for (const skip of report.skipped) {
			console.error(`SKIPPED: ${skip.path}: ${skip.reason}`);
		}
		if (report.failed.length > 0) {
			process.exitCode = 1;
		}
	} catch (error) {
		// ONE catch owns the exit discipline (the ops script's `main().catch`): a
		// thrown resolution/scan/initialization error is a run that imported
		// NOTHING — named on stderr, non-zero exit.
		console.error("Company-context import failed:", error);
		process.exitCode = 1;
	} finally {
		await data.close();
	}
}

main().catch((error) => {
	console.error("Company-context import failed:", error);
	process.exitCode = 1;
});
