/**
 * The company-context slice's offline contract, over real temp files and the
 * injected Memory-vector seam (S1's sanctioned `DataIntegration({engines})`
 * construction — no infra, no network).
 *
 * Everything the slice owns is provable here: the resolution precedence (the
 * positional against the **resolver's passed answer**, `process.env` never
 * entered), the fresh-clone first-run contract (a nonexistent directory throws
 * a named path-plus-recovery error and both failing functions take no engine,
 * so the doomed-run proof is by construction pre-initialization), the scan's
 * extension mapping / skip-and-report / top-level-only / resolve-at-scan-time
 * rules, and the import core's per-file replace, the embedding stamp, and the
 * collect-don't-abort policy with its one loop-aborting exception.
 *
 * The `InitializationError` loop-abort pin is written AS the defense it is: the
 * wrapper's pre-loop `initialize()` makes the branch unreachable there (a live
 * client early-returns, and a mid-run chroma failure surfaces as a raw chromadb
 * error, not this type), so the pinned branch protects core callers that import
 * this module without the wrapper's pre-init — which is why the pin uses an
 * injected layer reporting that exact type rather than real infra.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, test } from "bun:test";
import {
	DataIntegration,
	type DocumentReference,
	InitializationError,
	MemoryStructuredStore,
	MemoryVectorStore,
} from "data-integration";
import {
	CHROMA_DEFAULT_EMBEDDING_MODEL,
	COMPANY_CONTEXT_COLLECTION,
	importCompanyContext,
	resolveDocsImportTarget,
	scanCompanyContextFiles,
	type CompanyContextScan,
} from "../company-context";

/** Directory fixtures created by the tests, removed in `afterEach`. */
let dir: string;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function scaffoldCorpus(): string {
	dir = mkdtempSync(join(tmpdir(), "company-context-"));
	writeFileSync(join(dir, "note.md"), "alpha grains\n\nbeta grains");
	writeFileSync(join(dir, "plain.txt"), "plain text content\n\ntext second");
	writeFileSync(join(dir, "report.pdf"), "not really a pdf — the scan reads no bytes");
	writeFileSync(join(dir, "style.xyz"), "not accepted by the allowlist");
	writeFileSync(join(dir, "no-extension"), "not accepted either");
	mkdirSync(join(dir, "subdir"));
	writeFileSync(join(dir, "subdir", "inner.md"), "not descended: the scan is top-level only");
	return dir;
}

describe("resolveDocsImportTarget", () => {
	test("the positional wins over the resolver's passed answer", () => {
		// The ops import's precedent: an operator's explicit argument beats
		// whatever DOCS_IMPORT_PATH named, and a --flag is not a positional.
		expect(resolveDocsImportTarget(["--quiet", "/tmp/arg-corpus"], "/tmp/env-corpus")).toBe("/tmp/arg-corpus");
	});

	test("without a positional, the resolver's passed answer is the target", () => {
		// `process.env` never enters a suite: the value arrives already resolved,
		// exactly as `resolvePaths()` hands it to the wrapper.
		expect(resolveDocsImportTarget([], "/tmp/env-corpus")).toBe("/tmp/env-corpus");
	});

	test("with nothing resolvable, the throw names DOCS_IMPORT_PATH", () => {
		// There is no default in app code — the contract requires the named
		// recovery rather than a silent fallback.
		expect(() => resolveDocsImportTarget([], undefined)).toThrow("DOCS_IMPORT_PATH");
		expect(() => resolveDocsImportTarget([], undefined)).toThrow(/first argument/);
	});
});

describe("scanCompanyContextFiles (real temp fixture)", () => {
	test("supported extensions map to source types; unsupported and directories are skipped-and-reported; top-level only", () => {
		const scanned = scaffoldCorpus();
		const scan = scanCompanyContextFiles(scanned);
		expect(scan.files.map((file) => `${file.type}:${file.path}`)).toEqual([
			`md:${resolve(join(scanned, "note.md"))}`,
			`txt:${resolve(join(scanned, "plain.txt"))}`,
			`pdf:${resolve(join(scanned, "report.pdf"))}`,
		]);
		expect(scan.skipped.map((entry) => entry.path)).toEqual([
			resolve(join(scanned, "no-extension")),
			resolve(join(scanned, "style.xyz")),
			resolve(join(scanned, "subdir")),
		]);
		expect(scan.skipped.some((entry) => entry.reason.includes("not descend"))).toBe(true);
		expect(scan.skipped.some((entry) => entry.reason.includes("unsupported extension"))).toBe(true);
	});

	test("paths are resolved at scan time: relative spelling and absolute yield one identity", () => {
		// The spelling pin, live: the same directory scanned through its
		// cwd-relative spelling (the script default's shape) and through its
		// absolute spelling produces byte-identical ABSOLUTE file identities, so
		// a re-run of the other spelling REPLACES instead of importing duplicates.
		const absolute = mkdtempSync(join(tmpdir(), "cc-spelling-"));
		dir = absolute;
		writeFileSync(join(absolute, "note.md"), "alpha grains");
		const scanAbsolute = scanCompanyContextFiles(absolute);
		const scanRelative = scanCompanyContextFiles(relative(process.cwd(), absolute));
		expect(scanRelative.files[0]?.path.startsWith("/")).toBe(true);
		expect(scanAbsolute.files).toEqual(scanRelative.files);
	});
});

describe("scanCompanyContextFiles: the fresh-clone first-run contract (pre-init, zero engines)", () => {
	test("a nonexistent directory throws naming the path and the DOCS_IMPORT_PATH recovery", () => {
		// Both failing functions take no engine, so this throw is by construction
		// pre-initialization: the doomed run can build no chroma heartbeat and
		// fabricate no bi.db before it fails here.
		expect(() => scanCompanyContextFiles("/tmp/cc-absolutely-absent-corpus")).toThrow(
			"/tmp/cc-absolutely-absent-corpus",
		);
		expect(() => scanCompanyContextFiles("/tmp/cc-absolutely-absent-corpus")).toThrow("DOCS_IMPORT_PATH");
	});
});

describe("importCompanyContext (Memory-vector injection; the S1-verified seam)", () => {
	function makeInjections(): { vector: MemoryVectorStore; data: DataIntegration } {
		const vector = new MemoryVectorStore();
		return { vector, data: new DataIntegration({ engines: { vector, structured: new MemoryStructuredStore() } }) };
	}

	test("imports every file with the collection, the stamp, and the absolute identity", async () => {
		const { data } = makeInjections();
		const corpus = mkdtempSync(join(tmpdir(), "company-context-import-"));
		dir = corpus;
		writeFileSync(join(corpus, "good.md"), "reliable paragraph one\n\nreliable paragraph two");
		const scan = scanCompanyContextFiles(corpus);
		const report = await importCompanyContext(data, scan, { embeddingModel: "test-embedding-model" });
		// The report is the scan plus the per-file outcomes.
		expect(report.files).toBe(scan.files);
		expect(report.skipped).toBe(scan.skipped);
		// The default chunking (1000/200 paragraph) keeps this file whole.
		expect(report.imported).toEqual([{ path: resolve(join(corpus, "good.md")), chunks: 1 }]);
		expect(report.failed).toEqual([]);
		// Every chunk carries the stamp AND the absolute replace identity.
		const search = await data.search(COMPANY_CONTEXT_COLLECTION, "reliable paragraph", { nResults: 10 });
		expect(search.hits).toHaveLength(1);
		for (const hit of search.hits) {
			expect(hit.metadata?.embedding_model).toBe("test-embedding-model");
			expect(hit.metadata?.source).toBe(resolve(join(corpus, "good.md")));
		}
		// The consumer's scan objects are never mutated by the core.
		expect(scan.files.map((file) => file.type)).toEqual(["md"]);
		await data.close();
	});

	test("per-file replaceSource: a re-import under the other path spelling replaces, not duplicates", async () => {
		const { data } = makeInjections();
		// The re-import scans a RELATIVE spelling of the same directory (an
		// escapes-relative one now that the fixture sits in the os tmpdir, but a
		// different spelling all the same — the script default's shape) and must
		// resolve it to the identical absolute identity the first run stamped.
		const corpus = mkdtempSync(join(tmpdir(), "cc-replace-"));
		dir = corpus;
		writeFileSync(join(corpus, "editable.md"), "stale paragraph one\n\nstale paragraph two");
		await importCompanyContext(data, scanCompanyContextFiles(corpus), {
			embeddingModel: CHROMA_DEFAULT_EMBEDDING_MODEL,
		});
		const first = await data.search(COMPANY_CONTEXT_COLLECTION, "stale paragraph", { nResults: 10 });
		expect(first.hits).toHaveLength(1);
		// The fallback constant is the mechanism name, stamped verbatim.
		expect(first.hits[0]?.metadata?.embedding_model).toBe("chroma-default");

		writeFileSync(join(corpus, "editable.md"), "freshly edited paragraph three");
		const second = await importCompanyContext(data, scanCompanyContextFiles(relative(process.cwd(), corpus)), {
			embeddingModel: CHROMA_DEFAULT_EMBEDDING_MODEL,
		});
		expect(second.imported).toEqual([{ path: resolve(join(corpus, "editable.md")), chunks: 1 }]);
		const refreshed = await data.search(COMPANY_CONTEXT_COLLECTION, "stale freshly", { nResults: 10 });
		expect(refreshed.hits).toHaveLength(1);
		expect(refreshed.hits[0]?.content).toBe("freshly edited paragraph three");
		await data.close();
	});

	test("a whitespace-only file is one collected offender; the good files still import", async () => {
		const { data } = makeInjections();
		const corpus = mkdtempSync(join(tmpdir(), "company-context-offender-"));
		dir = corpus;
		writeFileSync(join(corpus, "good.md"), "committed paragraph content");
		writeFileSync(join(corpus, "empty.md"), "\n\n   \n");
		const scan = scanCompanyContextFiles(corpus);
		const report = await importCompanyContext(data, scan, { embeddingModel: "model" });
		// Collect, never abort-at: the good file completed.
		expect(report.imported.map((entry) => entry.path)).toEqual([resolve(join(corpus, "good.md"))]);
		expect(report.failed).toHaveLength(1);
		expect(report.failed[0]?.cause).toContain("No content extracted from md source");
		// And the honest report shape: the failed file's content is absent.
		const search = await data.search(COMPANY_CONTEXT_COLLECTION, "committed paragraph", { nResults: 10 });
		expect(search.hits).toHaveLength(1);
		await data.close();
	});

	test("InitializationError alone is loop-aborting (the core's defense for callers without the wrapper's pre-init)", async () => {
		class FailingInitLayer extends DataIntegration {
			calls = 0;
			override async ingestDocuments(): Promise<DocumentReference[]> {
				this.calls += 1;
				throw new InitializationError("engine is down");
			}
		}
		const layer = new FailingInitLayer({
			engines: { vector: new MemoryVectorStore(), structured: new MemoryStructuredStore() },
		});
		const corpus = mkdtempSync(join(tmpdir(), "company-context-init-"));
		dir = corpus;
		writeFileSync(join(corpus, "first.md"), "first content");
		writeFileSync(join(corpus, "second.md"), "second content");
		const scan: CompanyContextScan = scanCompanyContextFiles(corpus);
		// The rethrow is the point: without the wrapper's pre-loop initialize(),
		// a per-file loop would null the facade's init promise and re-fail (and
		// re-heartbeat) once per file, misreporting one outage as N offenders.
		await expect(importCompanyContext(layer, scan, { embeddingModel: "model" })).rejects.toBeInstanceOf(
			InitializationError,
		);
		expect(layer.calls).toBe(1);
		await layer.close();
	});

	test("the collection is the shared constant, name pinned as a literal", async () => {
		// ONE name for S3's CLI and S4's tool: the chunks above all landed in it.
		expect(COMPANY_CONTEXT_COLLECTION).toBe("company-context");
		expect(CHROMA_DEFAULT_EMBEDDING_MODEL).toBe("chroma-default");
	});
});
