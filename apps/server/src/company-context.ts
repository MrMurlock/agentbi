/**
 * The company-context corpus's one app-side knowledge module.
 *
 * This slice (S3) imports it through the CLI; slice 4's `search_company_context`
 * tool imports the same constants and seam, so the collection name and the
 * embedding stamp cannot fork a second writes-elsewhere copy. The module knows
 * nothing about agents, conf files or `process.env` — the target arrives as the
 * resolver's already-resolved answer, and the embedding model arrives as the
 * caller's computed identity string.
 *
 * Scan rules: the corpus is scanned **top-level only** (recursion is one change
 * to `scanCompanyContextFiles`, made only when the corpus grows subdirectories),
 * and accepted extensions are exactly what `extractDocument` supports, so the
 * allowlist stays capability parity rather than corpus-shaped. Every accepted
 * file is `path.resolve`d HERE, at scan time, before it can become a stamped
 * replace identity — the package script's relative default and an operator's
 * absolute argument must stamp the identical value, or a re-run would import
 * under a second name and leave the old chunks searching alongside the new.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DocumentMetadata, DocumentSourceType } from "data-integration";
import { InitializationError } from "data-integration";
import type { DataLayer } from "./data-access";

/** The single collection the company-context corpus lives in. */
export const COMPANY_CONTEXT_COLLECTION = "company-context";

/**
 * The embedding stamp when the conf has no `embeddings:` section: the NAME of
 * the mechanism chroma actually falls back to (`DefaultEmbeddingFunction`), not
 * a model claim and not a special value inside the engine — app knowledge only.
 */
export const CHROMA_DEFAULT_EMBEDDING_MODEL = "chroma-default";

/** Extensions this slice accepts, mapped verbatim to the extractor's source types. */
const SUPPORTED_EXTENSIONS: Record<string, DocumentSourceType> = {
	".md": "md",
	".txt": "txt",
	".pdf": "pdf",
	".docx": "docx",
};

/**
 * The target the import will scan, given the CLI's raw argv and the resolver's
 * already-resolved `DOCS_IMPORT_PATH` answer.
 *
 * Precedence is the ops import's: a positional argument wins (the `--` flags
 * that the ops script filters out of its positionals are skipped here too),
 * else the passed `docsPath` — which the only production caller supplies from
 * `resolvePaths().docs`. When neither exists the operation fails HERE, naming
 * `DOCS_IMPORT_PATH`: there is no default in app code (`data_example/` is
 * untracked; a fresh clone has nothing to name). Env is read only by
 * `resolvePaths` — never here — so tests inject values and `process.env` never
 * enters a suite.
 */
export function resolveDocsImportTarget(argv: string[], docsPath?: string): string {
	const positional = argv.find((arg) => !arg.startsWith("--"));
	const target = positional ?? docsPath;
	if (target === undefined || target.trim() === "") {
		throw new Error(
			"The company-context import needs an input directory: pass one as the first argument, or set " +
				"`DOCS_IMPORT_PATH` in the environment. There is no default in app code — data_example/ is " +
				"untracked, so a fresh clone has nothing to name. Running through `bun run db:docs:import` " +
				"supplies one.",
		);
	}
	return target;
}

export interface CompanyContextScan {
	/** Accepted files, `path.resolve`d at scan time (spelling-independent identity). */
	files: { path: string; type: DocumentSourceType }[];
	/** Top-level entries not descended into and not ingested, with the reason. */
	skipped: { path: string; reason: string }[];
}

/**
 * Scan the corpus directory, top-level only, into the pure result the import
 * core consumes. A nonexistent (or non-directory) path throws a named error
 * stating both the offending path and the `DOCS_IMPORT_PATH` recovery — this
 * check runs PRE-INITIALIZATION, before any engine is built, so a fresh clone's
 * first doomed run costs zero side effects (no `bi.db` fabricated, no chroma
 * heartbeat). Directories under the root are skipped-and-reported, never errors;
 * so are unsupported extensions.
 */
export function scanCompanyContextFiles(dir: string): CompanyContextScan {
	if (!existsSync(dir) || statSync(dir).isDirectory() !== true) {
		throw new Error(
			`The company-context directory does not exist: "${dir}". Create the corpus there, or point ` +
				"`DOCS_IMPORT_PATH` at the company-context directory — the package script's default is a " +
				"relative path that only resolves for a clone holding `data_example/` at the repository root.",
		);
	}

	const scan: CompanyContextScan = { files: [], skipped: [] };
	const supported = Object.keys(SUPPORTED_EXTENSIONS).join(", ");
	// Sorted: a directory scan's order is not defined by the filesystem, and a
	// deterministic scan makes the per-file report order stable across runs.
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
		const entryPath = resolve(join(dir, entry.name));
		if (entry.isDirectory()) {
			scan.skipped.push({ path: entryPath, reason: "directory (the scan does not descend)" });
			continue;
		}
		const sourceType = extensionOf(entry.name);
		if (sourceType === undefined) {
			scan.skipped.push({ path: entryPath, reason: `unsupported extension (supported: ${supported})` });
			continue;
		}
		scan.files.push({ path: entryPath, type: sourceType });
	}
	return scan;
}

function extensionOf(name: string): DocumentSourceType | undefined {
	const dot = name.lastIndexOf(".");
	if (dot < 0) {
		return undefined;
	}
	return SUPPORTED_EXTENSIONS[name.slice(dot)];
}

export interface DocsImportReport extends CompanyContextScan {
	imported: { path: string; chunks: number }[];
	/** Collected, never aborted-at — one full offender report per run. */
	failed: { path: string; cause: string }[];
}

/**
 * Import the scanned corpus into `COMPANY_CONTEXT_COLLECTION`, one facade call
 * per file: `replaceSource: true` (a re-run re-imports exactly the offenders —
 * per-file replace is what makes plain re-runs the operator recovery) and the
 * `embedding_model` stamp on every chunk, the caller's computed identity string
 * (the conf's model, or the pinned mechanism-name fallback). Ordinary per-file
 * failures are COLLECTED, raw chromadb transport/collection errors included —
 * mid-run infra death arrives after initialization proved the infra alive and
 * offers no engine taxonomy to classify against, so it collects per file (an
 * accepted severity, not a classification) and the run still reports every file.
 * `InitializationError` alone is loop-aborting — a defense for callers that
 * import this core WITHOUT the wrapper's pre-loop `initialize()` (through the
 * wrapper the branch is unreachable: a live client early-returns, and a mid-run
 * chroma failure surfaces as a raw chromadb error, not this type).
 */
export async function importCompanyContext(
	dataLayer: DataLayer,
	scan: CompanyContextScan,
	opts: { embeddingModel: string },
): Promise<DocsImportReport> {
	const report: DocsImportReport = { files: scan.files, skipped: scan.skipped, imported: [], failed: [] };
	for (const file of scan.files) {
		try {
			const metadata: DocumentMetadata & { embedding_model: string } = {
				embedding_model: opts.embeddingModel,
			};
			const references = await dataLayer.ingestDocuments(
				{ type: file.type, path: file.path },
				{ collection: COMPANY_CONTEXT_COLLECTION, replaceSource: true, metadata },
			);
			report.imported.push({ path: file.path, chunks: references.length });
		} catch (error) {
			if (error instanceof InitializationError) {
				throw error;
			}
			report.failed.push({ path: file.path, cause: error instanceof Error ? error.message : String(error) });
		}
	}
	return report;
}
