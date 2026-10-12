# S3 — The operator imports the company-context corpus with one `bun run db:docs:import`

- Status: Done (bb920b9)
- Series: RAG & agent finishing (slices 1–7; this card covers slice 3 only)
- Depends on: slice 1 (committed 3c38eac — `replaceSource`, the `source` stamp, `deleteDocuments`) and slice 2 (committed 9763389 — `readConf`, `buildEmbeddingFunction`, the threading S4 inherits).

## Outcome

An operator refreshes the company-context corpus with **one command**: `bun run db:docs:import [dir]`
mirrors the `db:ops:import` contract (positional arg → `DOCS_IMPORT_PATH` env → the package
script's default `../../data_example/company-context/`, which today exists with 8 `.md` files), scans
that directory top-level only, and ingests every supported file into the single collection
**`company-context`** — each file with `replaceSource: true`, so re-running is THE operator recovery
(now sequenced: **stop the server, import, start the server** — DuckDB is single-writer) and an
edited file leaves no stale chunks behind. Every chunk is stamped with
`embedding_model`, the identity of the EF actually consumed (the conf's model, or the pinned
mechanism name `chroma-default` when the conf has no embeddings section) — S2's one-builder
guarantee is what makes that stamp honest. One bad file never aborts the run: good files import,
and the run **exits non-zero naming every offender** on stderr — with the sequencing pinned so
doomed runs cost zero engine init (target resolution and the scan precede `initialize()`), and
infra fails as **one** named `InitializationError` (mid-run chroma death, unwrapped, collects per
file — accepted and stated, not classified). The slice also closes the
three slice-1 reviewer follow-ups (F1/F2/F3 — small data-integration touches, scoped below).

Non-goals: no search tool (slice 4), no recursion into subdirectories, no `.env` support beyond the
one `DOCS_IMPORT_PATH` key, no partial-import flags (per-file replace makes plain re-runs
idempotent), no new dependencies, no report/prompt work.

## Scenarios

- Given `bun run db:docs:import` over a directory holding the 8 default `.md` files, when the run
  completes, then every supported file was ingested into `company-context` with the default chunking
  (1000/200 paragraph), the summary on stdout counts imports/skips/failures, and exit is 0.
- Given a file edited between runs, when the CLI re-imports it with `replaceSource: true`, then that
  file's previous chunks are deleted first (matched by the pipeline-stamped `source` = the file's
  **`path.resolve`d scan identity**) and only the new content is searchable — per-source replace,
  scoped by S1's ordering (extract → chunk → empty-chunk guard → delete → upsert), so a failed
  extraction leaves the previous chunks intact.
- Given the EF composition, when the CLI runs, then the EF is **one** `buildEmbeddingFunction
  (readConf(paths.root))` of the SAME conf root the serving process reads, threaded through the
  same `openDataLayer(config, ef)` seam, and **every** chunk's metadata carries
  `embedding_model`: the conf section's `model` when configured, otherwise the pinned literal
  `chroma-default` — the mechanism chroma actually falls back to, never a made-up model name and
  never a silently-absent key (see Alternatives for why absence was rejected).
- Given a run where one `.md` is whitespace-only (zero chunks → `IngestionError`) among good files
  and one file has an unsupported extension, when the run ends, then the good files imported, the
  bad one is collected (not aborted-at), unsupported ones are **skipped-and-reported**, stderr names
  every offender and skip, and `process.exitCode` is 1 — one full report per run, never fail-silent.
- Given no input resolvable at all (no positional arg, and running the script file directly with no
  `DOCS_IMPORT_PATH`, outside the package script), when the CLI resolves its input, then
  `resolveDocsImportTarget` **throws a named error naming `DOCS_IMPORT_PATH`** and the wrapper's
  catch exits non-zero with it — **there is no default in app code**, exactly the `db:ops:import`
  precedent (`data_example/` is untracked; a fresh clone has nothing to name; the default lives in
  the script).
- **A fresh clone's first run is the nonexistent-directory path, and it is pinned**: the package
  script ALWAYS supplies `DOCS_IMPORT_PATH`, so resolution succeeds on a fresh clone but names a
  directory that does not exist (untracked `data_example/`); given that, when the scan runs (before
  any engine is initialized), then it throws a named error stating **both** the offending path and
  the recovery (create the corpus or point `DOCS_IMPORT_PATH` at the company-context directory —
  no cwd-relative literal magic) — and no `bi.db` is fabricated by the doomed run.
- **Infra fails loudly, once — at the start**: given the compose stack down, when the CLI runs, then
  resolution and the directory scan already succeeded **with zero engine initialization**, and the
  throw is exactly **one** named `InitializationError` from the explicit `await data.initialize()`
  that precedes the per-file loop — never N files each re-failing initialization (the facade nulls
  `initializationPromise` on rejection, so a per-file loop would re-heartbeat chroma once per file
  and report every file as an offender with the same cause). The loop-abort classification is a
  **defense for core callers without the wrapper's pre-init** (the core is app-shared, and an
  `InitializationError` — initialize-time or uninitialized-facade — is the only error it is keyed
  to): it is unreachable through the wrapper, and the pin pins it as such.
- **Mid-run infra death is a per-file failure, and that is stated, not hidden**: `InitializationError`
  cannot recur inside the loop after successful initialization (engine early-return on a live
  client); a chroma transport or collection failure mid-run surfaces unwrapped from
  `addDocuments`/`deleteDocuments` — a RAW chromadb error — and the core collects it per file like
  any other failure (next files fail identically until the run ends). The accepted-severity story:
  the dominant operator failure is stack-down (one loud init error, above); a MID-RUN chroma death
  is rare, arrives after init proved infra alive, cannot be classified by type (the engine provides
  no transport taxonomy), and the operator gets a complete report — then re-runs against recovered
  infra with per-file replace making the re-run exact. Recorded as an accepted Risk, not claimed as
  classified.
- **The same file is the same stamp regardless of spelling**: given one run launched with the
  script's relative default path and another with the same directory passed **absolute**, when the
  second run re-imports, then the scanner's `path.resolve` at scan time makes both runs stamp the
  identical absolute path — the second import **replaces** (delete count > 0, no duplicates), it
  does not silently coexist with the first run's chunks under a different spelling.
- **F1** — Given a pathless source (inline `content`) whose caller passes
  `options.metadata.source: "caller-supplied"`, when the pipeline merges, then the chunk carries
  **no** `source` key: the strip is unconditional now (on a copy — the caller's options object is
  never mutated), so an inline blob can never adopt a file's replace identity.
- **F2/F3** — Given the env over the explicit chunk-size test, then it is strengthened to a real
  contrast (explicit size `5` against env-derived `3`, multi-token content, differing chunk counts
  asserted — today's half passes a single token with no explicit size, a tautology). Given
  `deleteDocuments(collection, {})`, then BOTH engines reject with `OperationError` before any
  store effect — empty-where is undefined semantics made illegal: on Memory an empty `where`
  vacuously matches every metadata-bearing document (**delete-all** hazard), while chromadb's own
  client already throws on it — `validateWhere` rejects a zero-key object (`ChromaValueError`,
  client-side, before the network) but only *after* our adapter has already resolved the collection
  and paid one `count()` round-trip, with an error outside the package's error taxonomy; the
  `OperationError` guard runs **before** collection resolution, so it makes the seam uniformly
  typed with zero wasted round-trips. The facade never passes an empty `where` (its replace `where`
  always carries the non-empty stamped path), so this is a fail-loud warranty, not a behavior
  change for any caller.

## Constraints

- `packages/data-integration` still knows nothing about agents, LLMs, conf, or `company-context` —
  the only package-side touches are S1-followup-sized: the F1 strip, the F3 rejection, the F2 test
  strengthening, and one doc line on the `deleteDocuments` port record. **No new runtime export, no
  new dependency; the closed surface test passes unmodified** (`OperationError` is already barreled).
- Collection name and corpus identity live app-side, **once**: `apps/server/src/company-context.ts`
  exports `COMPANY_CONTEXT_COLLECTION` and the failing-stamp constant — the CLI (this slice) and
  slice 4's `search_company_context` tool both import it. The constant is not restated anywhere;
  it is not in the data-integration package (app knowledge) and not inside `src/agents/` (the CLI
  must not depend on the agents layer for a name).
- The path's statement lives where paths live: `resolvePaths()` gains the fifth answer
  (`docs`, from `DOCS_IMPORT_PATH`) — the module's whole point is that import inputs have exactly
  one app-side statement of location (`apps/server/src/resolve-paths.ts` already owns the two ops
  paths) and, with it, **the slice's only `process.env` read site** for this input. The default
  `../../data_example/company-context/` lives **only** in the `db:docs:import` package script
  (mirror of `db:ops:import`'s `:-` env default), plus a root `package.json`
  passthrough. The core receives the resolver's **already-resolved answer** and never touches
  `process.env`. Error ownership is split by where the fact lives: no-value → the resolution helper
  throws naming `DOCS_IMPORT_PATH`; value-but-absent-directory → the scanner throws naming the
  path and the same recovery — both surface through the wrapper's catch as exit 1.
- Extensions: the allowlist is exactly what `extractDocument` supports — `.md`, `.txt`, `.pdf`,
  `.docx` — mapped to those source types verbatim. `.txt` rides free (extractor case exists) so the
  allowlist stays capability-parity rather than corpus-shaped. Unsupported extensions (including
  directories under the root, which are not descended) are skipped-and-reported, never errors.
- G-gates are load-bearing and unaffected by design: the CLI calls **`readConf(paths.root)`** and
  `buildEmbeddingFunction` — **zero** `new ConfigLoader` (G3's counter walks `apps/server/src`
  outside `__tests__`, `scripts/` included) and no `import.meta.` anywhere (G1 scans `src/scripts/`
  too); no test imports the wrapper (it runs at module top level like `import-ops-data.ts`, so all
  testable logic lives in `company-context.ts`).
- The CLI opens the layer through `openDataLayer` (`strictEngines: true`) — but `openDataLayer`
  **only constructs**; engine initialization defers to the first facade call. The wrapper's order
  is therefore pinned **resolve → scan → initialize → loop** (the `import-ops-data.ts` precedent
  of throwing missing-arg BEFORE `openDataLayer`, here carried further): doomed runs — a
  fresh-clone first run, an unset `DOCS_IMPORT_PATH` — name their error with **zero engine
  initialization and zero side effects** (no fabricated `bi.db`, no chroma heartbeat), and infra
  is a single named `InitializationError` from the pre-loop `initialize()`, never one re-failed
  initialization per file — the facade nulls its initialization promise on rejection
  (facade.ts:169-171), so an unpinned loop would re-heartbeat chroma once per file and misreport
  every file as its own offender. Report shape stays whole: a pre-loop throw (resolution, scan,
  initialize) produces **no report at all** — nothing was imported — and the report with its skips
  exists only for runs that reach the loop; the scan is deterministic, so a fixed-infra re-run
  re-derives it. Scripts are not REPL-pure: summary on `console.log`, offenders on `console.error`,
  `exitCode` over `process.exit`, matching the existing wrapper's discipline.
- Biome style (tabs, width 120, double quotes) even though enforcement is currently absent; strict
  TS with `noUncheckedIndexedAccess` on — directory scanning code is exactly where an unguarded
  index would hide.

## Delivery slices

1. **This card IS the series' slice 3**, in two independently observable steps:
   - a. **Data-integration hardening (F1 + F2 + F3)** — the strip, the strengthened test, the
     empty-where rejection on both engines + the ports doc line — verification:
     `bun --filter=data-integration run test:unit` (new pins; all existing suites green) and
     `bun run test` at the root (nothing in data-integration changes shape, so the root sweep must
     stay 4/4 green throughout).
   - b. **The CLI** — `company-context.ts` (collection constant, normalized scan whose result the
     core consumes, import core, stamp fallback, the InitializationError-only loop-abort defense),
     `resolvePaths().docs`, the thin wrapper (resolve → scan → initialize → loop,
     env-through-resolver, one catch), both package scripts — verification:
     `bun --filter=server run test` (new suite, offline over temp-dir fixtures + Memory-vector
     `DataIntegration` — S1's sanctioned injection seam), gates green (G1/G3 make the wrapper's
     composition auditable), and the root `bun run test`; the real-Chroma ingest is operator-run
     opt-in.

## Verification

- Profile: **local-real** (real files in a temp fixture, real scanner, real chunk pipeline over
  Memory-vector engines — offline) plus **opt-in live** (real ChromaDB + conf-configured ollama,
  operator-run; not a permanent automated suite).
- Evidence:
  - `bun --filter=data-integration run test:unit` — the F1 pin (pathless source + caller
    `metadata.source` → chunk has **no** `source` key, and the caller's options object comes out
    unmutated), the strengthened F2 case (env `INGESTION_CHUNK_SIZE=3`, explicit `5`, multi-token
    content, differing chunk counts asserted — the tautology is dead), and the F3 pins
    (`deleteDocuments(c, {})` rejects `OperationError` through BOTH `MemoryVectorStore` and
    `ChromaVectorEngine` — the chroma case rides the existing stub-client pattern at
    documents-vector.test.ts:421+).
  - `bun --filter=server run test` — new `src/__tests__/company-context.test.ts`, all offline:
    resolution (`resolveDocsImportTarget` takes argv against the **resolver's passed answer** —
    positional wins, else the passed value, else a named throw naming `DOCS_IMPORT_PATH`; `process.env`
    never enters a test); the nonexistent-directory throw (named path + DOCS_IMPORT_PATH recovery —
    the fresh-clone first-run contract, and by construction **pre-initialization**: both failing
    functions take no engine, so the doomed-run proofs need no infra); the scanner over a real
    temp fixture (supported extensions
    mapped to source types; `.xyz` and directories skipped-and-reported; top-level only; **paths
    `resolve`d at scan time** — the spelling-independence pin: the same file fed relative vs
    absolute yields the identical identity); `importCompanyContext` over an injected
    `DataIntegration({engines: {vector: new MemoryVectorStore(), structured: new
    MemoryStructuredStore()}})` (both barreled from data-integration — the S1-verified seam)
    ingesting real `.md` temp files with `replaceSource: true`, asserting per-file source-scoped
    replace on a re-run (relative-then-absolute runs replace, not duplicate), the `embedding_model`
    stamp on every chunk, and the offender/collection report shape (a whitespace-only `.md` fails
    without aborting the good files, and the caller's options objects never mutated); the
    `InitializationError` loop-abort pin is justified **as the defense it is**: the wrapper's
    pre-loop `initialize()` makes it unreachable there (a live client early-returns, and a mid-run
    chroma failure surfaces as a RAW chromadb `upsert`/`getCollection` error, not an
    `InitializationError`), so the pinned branch is the core's protection for any caller that
    imports it without the wrapper's pre-init; the `chroma-default` stamp fallback pinned against
    the
    report, not an internal constant import only.
  - The five gate cases stay green — G1 sees no `import.meta.` in the new script; G3 still counts
    exactly one `new ConfigLoader` (the CLI constructs none); G2 untouched (no test imports the
    wrapper — the doc-import logic is importable without running it, unlike the script).
  - `bun run test` (root, 4/4) and `bun run check-types` (root) green.
  - **Opt-in live (operator-run)**: `bun run infra:start`, then `bun run db:docs:import` (or with a
    path arg) against the real stack — observed summary counts, and a repeat run reporting the
    replace counts; when the conf names ollama with a pulled model, the stamp carries that model.
    This proves the EF composition end-to-end (the reach-through S2 flagged as pre-live
    unobservable); it is manual because the ingest path itself is already contract-tested against
    real Chroma in data-integration, and infra availability is the operator's.
- Rationale: everything the slice *owns* — scanning, per-file orchestration, stamps, offender
  reporting, resolution precedence — is provable offline against real files and the real facade,
  with embedding the one thing a fake genuinely cannot witness; the opt-in live run covers exactly
  that one seam, matching the S2 pattern's honesty budget.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| **F1** — the pipeline's unconditional `source` ownership | `packages/data-integration/src/v2/ingestion/documents/documents.ts:44-50` | `processDocumentSource` strips `source` from a **copy** of `options.metadata` before the merge (never mutating the caller's object), then applies the path-present-conditional stamp as the last writer — a pathless source can no longer inherit caller-supplied replace identity | — (pipeline-internal) | documents-vector suite: new pin (pathless + caller `source` → no `source` key; object unmutated); existing stamp-override and pathless pins stay green |
| **F2** — the env-vs-explicit test becomes evidence | `src/v2/__tests__/documents-vector.test.ts:291-296` | strengthened case: explicit `chunkSize: 5` against env-default `3`, multi-token content, **differing** chunk counts asserted | — | the strengthened test itself (the tautology is the bug) |
| **F3** — empty-where is illegal on both engines | `kernel/ports.ts` (doc line) + `engines/memory/vector-store.ts:95` + `engines/chroma/vector-engine.ts:227` | `deleteDocuments(collection, where)` throws `OperationError` when `where` has no own keys, BEFORE collection resolution and any store effect: on Memory it gates out today's **delete-all-with-metadata** vacuous match; on chroma it gates out the client's own `validateWhere` rejection (`ChromaValueError` on key count ≠ 1 — client-side but only after our adapter's `existingCollection` + one `count()` round-trip, and outside the error taxonomy). The guard buys a uniform `OperationError`, zero wasted round-trips, and no silent delete-all. No caller or test passes `{}` today (verified: facade.ts:628, lineage-vector-contracts.ts:181/191, documents-vector.test.ts:498-505 — all `{source: …}`), so the S1 suite is safe; the facade's only `where` remains `{source: <stamped path>}` | `kernel/errors` (exported already) | engine-level pins in the documents-vector suite's chroma-stub describe + a memory pin; ports doc line stating the rejection and the facade's single `{source}` where |
| The company-context slice's app-side knowledge | `apps/server/src/company-context.ts` (new) | `COMPANY_CONTEXT_COLLECTION` ("company-context") + `CHROMA_DEFAULT_EMBEDDING_MODEL` ("chroma-default", the mechanism name) + `resolveDocsImportTarget(argv, docsPath?: string)` + `scanCompanyContextFiles(dir): CompanyContextScan` + core `importCompanyContext(dataLayer, scan, {embeddingModel})` returning a `DocsImportReport` — resolution takes the resolver's already-resolved answer (positional wins, else the passed default; no value **throws** naming `DOCS_IMPORT_PATH`; no `process.env` access); scan **`resolve`s every file path at scan time** (spelling-independent identity) and **throws a named error on a nonexistent directory** (path + DOCS_IMPORT_PATH recovery) — both fail before any engine exists; the core consumes the **scan result**, not a directory (the scan's errors stay in the pre-init phase, and the pure result is shared instead of being re-derived post-init); import → per-file `ingestDocuments({type, path}, {collection, metadata: {embedding_model}, replaceSource: true})`, ordinary per-file failures **collected** (raw chromadb transport/collection errors included — mid-run infra collects per file, an accepted Risk, not a classification), `InitializationError` alone classified **loop-aborting** as a **defense for core callers without the wrapper's pre-loop init** (unreachable through the wrapper: initialize() precedes the loop, and mid-run chroma errors are raw, not `InitializationError` — verified vector-engine.ts:69/:98/:122/:158); the single authority the CLI (S3) and the S4 tool both import | `data-integration` types only (no conf/LLM/agent/env knowledge) | the new offline server suite over temp fixtures + Memory-vector injection, including the loop-abort defense pin and the spelling pin |
| The fifth path answer | `apps/server/src/resolve-paths.ts` | `ResolvedPaths` gains `docs?: string` from `DOCS_IMPORT_PATH` (the `configured()` empty-string discipline as the ops keys) — one app-side statement of where the input lives **and the slice's only env read site**; the value stays verbatim/unnormalized here (normalization is the scanner's job, at the point the scanned file becomes an identity) | — | `resolve-paths.test.ts`: configured / empty-string / absent cases |
| Composition + IO + the named-failure exit | `apps/server/src/scripts/import-docs-data.ts` (new, thin) | runs at module top level like `import-ops-data.ts`, with the ops precedent's ordering carried further: `resolvePaths()` → `readConf(paths.root)` → `buildEmbeddingFunction(conf)` → `openDataLayer({structured: {databasePath: paths.dataFile}}, ef)` (constructs only) → **`resolveDocsImportTarget` (throws none-value: zero engines) → `scanCompanyContextFiles` (throws nonexistent-dir: zero engines, zero side effects — no fabricated `bi.db`) → `await data.initialize()` — fail-fast, one `InitializationError` immediately before the per-file loop (the facade nulls its init promise per rejection, so per-file lazy init would instead re-heartbeat chroma and misreport every file)** → `importCompanyContext(dataLayer, scan, …)` with the resolver's answer as the only env wiring; every throw owns the same one catch: stderr names the thrown resolution/scan/init error or every collected offender/skip, `exitCode = 1`; `data.close()` in `finally`. **No `new ConfigLoader` (G3), no `import.meta.` (G1)** | `config` barrel (`readConf`), `src/embeddings`, `src/data-access`, `src/resolve-paths` | reviewed against gates.test; exercised end-to-end only in the opt-in live run (the wrapper is, by design, the one untested file in the slice — every decision it makes lives in the core) |
| The operator command surface | `apps/server/package.json` + root `package.json` | `db:docs:import`: `DOCS_IMPORT_PATH=${DOCS_IMPORT_PATH:-../../data_example/company-context/} bun run src/scripts/import-docs-data.ts` (the `:-` default mirroring `db:ops:import` — no default in app code), plus the root passthrough | — | script reviewed against the ops precedent; live-run evidence |

### Illustrative shape

```ts
// apps/server/src/company-context.ts — the slice's one app-side knowledge module
export const COMPANY_CONTEXT_COLLECTION = "company-context"; // S4's tool searches exactly this
export const CHROMA_DEFAULT_EMBEDDING_MODEL = "chroma-default"; // the mechanism name, not a model claim

const SUPPORTED_EXTENSIONS = { ".md": "md", ".txt": "txt", ".pdf": "pdf", ".docx": "docx" } as const;

/** positional > docsPath (the resolver's already-resolved answer) > a named THROW
 *  naming DOCS_IMPORT_PATH. Never returns undefined: a target either exists or the
 *  operation fails here. Env is read only by resolvePaths — never here. */
export function resolveDocsImportTarget(argv: string[], docsPath?: string): string;

/** Top-level scan: supported files with their source types + skipped-and-reported entries,
 *  returned as a pure result the core consumes. Every file path is path.resolve()d HERE,
 *  before it can become a stamped identity: relative default vs absolute arg produce one
 *  identical identity per file. A nonexistent dir throws a named error — the path + the
 *  DOCS_IMPORT_PATH recovery — so this check runs PRE-INIT at zero engine cost. */
export interface CompanyContextScan {
	files: { path: string; type: DocumentSourceType }[];
	skipped: { path: string; reason: string }[];
}
export function scanCompanyContextFiles(dir: string): CompanyContextScan;

export interface DocsImportReport extends CompanyContextScan {
	imported: { path: string; chunks: number }[];
	failed: { path: string; cause: string }[]; // collected, never aborted-at
}

/** Every file import is one facade call the operator cannot get half right: collection,
 *  replaceSource and the embedding_model stamp (the caller's computed identity string —
 *  the conf's model, or the pinned fallback) are fixed here. Takes the SCAN RESULT, not
 *  a directory — the scan (and its errors) belong to the cheap pre-init phase. */
export async function importCompanyContext(
	dataLayer: DataLayer,
	scan: CompanyContextScan,
	opts: { embeddingModel: string },
): Promise<DocsImportReport>;

// apps/server/src/scripts/import-docs-data.ts — the thin wrapper (runs via main(), like the ops script)
async function main(): Promise<void> {
	const paths = resolvePaths();
	const conf = readConf(paths.root); // the S2 reader — no second ConfigLoader (G3)
	const ef = buildEmbeddingFunction(conf); // the one builder, same conf root as the serving process
	const data = await openDataLayer({ structured: { databasePath: paths.dataFile } }, ef); // constructs only
	try {
		// Careful order — doomed runs cost ZERO engine init (the import-ops precedent of throwing
		// missing-arg before openDataLayer, carried further):
		const target = resolveDocsImportTarget(process.argv.slice(2), paths.docs); // throws naming DOCS_IMPORT_PATH
		const scan = scanCompanyContextFiles(target); // throws on nonexistent dir — no bi.db, no heartbeat
		// Fail-fast, BEFORE the loop: openDataLayer only constructs, so lazy engine init would
		// otherwise surface INSIDE the per-file loop — re-failing per file (the facade nulls its
		// init promise on rejection) and reporting infra as N file offenders. One explicit
		// InitializationError is the whole outage story.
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
		if (report.failed.length > 0) {
			process.exitCode = 1;
		}
	} catch (error) {
		// ONE catch owns the exit discipline (import-ops-data.ts's precedent): a thrown
		// resolution/scan/initialization error is a run that imported NOTHING — named on
		// stderr, non-zero exit, no report pretends otherwise.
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
```

### Design constraints

- Coordination hidden from callers: collection identity, per-file `replaceSource`, the stamp, the
  scan rules, and the collect-don't-abort policy are the core's — the wrapper only **sequences**
  the phases (resolve → scan → initialize → loop) and owns IO; S4's tool imports the same
  constant, so the two slices cannot fork a second `"company-context"` literal or a second
  `"chroma-default"`.
- Responsibilities deliberately separated: engine/pipeline warranty (F1/F2/F3) stays in
  data-integration where S1 put it; corpus directory knowledge and its defaults stay in the package
  script; the conf→EF→layer composition stays grep-shaped like `main.ts`'s; `resolvePaths` keeps its
  one-answer-per-path role. The stamp falls back to a **mechanism name**, deliberately not the
  default EF's internal model identifier — a claim about chroma's internals would rot in a line
  this slice does not own.
- Public surface justified by: data-integration gains **zero** exports (everything rides methods
  and already-exported types); the app gains one module whose exports are consumed across slices —
  sharing a constant is a caller-visible purpose, unlike a testing-convenience export.
- Existing capabilities evaluated: `facade.ingestDocuments` + `replaceSource` (S1, ordering
  load-bearing), `readConf` + `buildEmbeddingFunction` + `openDataLayer(config, ef)` (S2, all
  already composed in `main.ts`), the extractor's four-type map, bun's `readdirSync`/`statSync`
  for the scan, `DataIntegration({engines})` as the test seam. No capability build invented.

### Alternatives considered

- **All-or-nothing import** (first failure aborts, nothing changes): rejected — the repair loop
  costs an operator one run per bad file, while collect-and-report delivers the full offender list
  at once; per-file `replaceSource` makes partial success safe by construction (each completed
  file's replace already committed; the next run re-imports exactly the offenders). Silent
  skip-and-continue-only was rejected with it: a bad file must never exit 0.
- **Recursive directory scan**: rejected — the corpus is flat today, recursion multiplies the
  skip-report surface for nothing; loosening is one change to `scanCompanyContextFiles` only.
- **Collection constant elsewhere** (data-integration export, S4's tool file, or inline literals):
  rejected — the package boundary is app knowledge; the tool file does not exist yet; inline makes
  the exact fork the constant exists to prevent. `src/company-context.ts` is the module both
  consumers reach without cross-layer reach (the CLI stays out of `src/agents/`).
- **Stamp omitted when unconfigured / stamped "default"**: rejected — the stamp's purpose is
  making a collection's *vector identity* auditable, and absence on half the chunks is exactly the
  mixed-identity state it exists to expose, made invisible. The value names the mechanism
  (`chroma-default`), so no invented model name rots.
- **F3 as doc-only** (leave `{}` semantics divergent, document the asymmetry): rejected — memory
  `{}` today vacuously matches every metadata-bearing document (delete-all hazard), and chromadb's
  client already rejects it — `validateWhere` throws `ChromaValueError` on key count ≠ 1 inside
  `Collection.delete`, client-side but only after our adapter's collection resolution + `count()`,
  with an error outside the taxonomy; one uniform `OperationError` fired before all of that makes
  the hole loud without wasting round-trips. The rejection is keyed to empty where, not to
  `source`, so the port stays generic.
- **`ConfigLoader` in the CLI** (import its logic wholesale): rejected — G3-red by documented fact
  (the occurrence counter walks `scripts/`); S2's `readConf` was cut for exactly this caller.
- **Core reads `process.env` for `DOCS_IMPORT_PATH`** (a second read site beside `resolvePaths`):
  rejected — it ships the fifth `resolvePaths` field dead and splits "where the input lives"
  across two modules; the core takes the resolver's already-resolved answer and stays env-free
  (tests inject values, no `process.env` ever read in a suite).
- **Verbatim stamped paths, no normalization**: rejected — the script's default is relative and an
  operator's arg can be absolute: the same file would stamp two different `source` values, the
  replace delete would match nothing, old chunks would survive, and the run would exit 0 claiming
  a successful refresh — the stale-chunk bug S1 exists to kill, re-introduced by path spelling.
  `path.resolve` at scan time is the fix; the residual cwd-relative-base caveat is recorded in
  Risks, not hidden.

## Risks

- **The wrapper is the slice's one untested file** — deliberately: importing it executes the
  import (top-level main, like `import-ops-data.ts`, G2's same hazard shape), so everything below
  the argv slice lives in the tested core. The residual wrapper surface is composition + exit
  discipline; the named-failure exit is therefore pinned in the core's report contract and reviewed
  wrapper-side, not unit-tested.
- **Opt-in live is the only chroma-backed ingest evidence**: the offline suite proves orchestration
  over Memory — vector identity, embedding transport, and `source`-scoped replace on the real
  engine are S1's contract territory, but the CLI's actual EF threading (S2's pre-live
  unobservability) resolves only in the documented operator run; if that run were skipped, the
  slice would be unverified on exactly one axis.
- **F1 narrows a committed semantic**: a caller that relied on `options.metadata.source` surviving
  for a pathless source loses it. Verified there is no such caller today (zero production callers
  of `ingestDocuments` pre-slice — this CLI is the first); the existing S1 pins that must survive
  (stamp-override, pathless-no-stamp) stay green.
- **The `chroma-default` stamp is a convention, not a schema field**: it lives in one app-side
  constant; a future rename is one edit — but chunks already stamped keep the old value, which is
  fine (the stamp records the run's identity, not a live lookup).
- **`data_example/` is untracked, so the fresh-clone FIRST RUN is the nonexistent-directory error**,
  not the unset-env one: the package script always supplies `DOCS_IMPORT_PATH` (its `:-` default),
  so resolution succeeds but names a directory that does not exist; the scanner's named
  path-plus-recovery error is the fresh-clone contract (pinned in Scenarios) — and it fires with
  **zero engine initialization and zero side effects**, since resolution and the scan both precede
  `initialize()`. The unset-env resolution error is the direct-run contract only.
- **A docs-only import that actually RUNS creates the DuckDB file as a side effect** — the
  remaining true cases after the reorder (path errors no longer init anything): the facade's
  initialization opens BOTH engines (`strictEngines` always in this app), and the structured
  engine `mkdirSync` + `DuckDBInstance.create`s its path (`structured-engine.ts:70-77`), so a REAL
  import against an empty repo fabricates `apps/server/data/bi.db` (empty, no schema) with no
  operational import having ever run. Accepted here — `db:ops:import` has the same shape, the file
  is the declared `resolvePaths` location, and an empty structured store is inert — but it is
  named, so nobody "fixes" it ad hoc elsewhere. Doomed runs no longer pay it: exit-by
  resolution/scan error touches no engine.
- **The docs CLI cannot run while `bun run start` is serving**: DuckDB is single-writer; the
  second opener fails `initialize()` with the named `InitializationError` (the fail-fast line makes
  it one clean failure before the per-file loop). The recovery is operator sequencing — **stop the
  server, run the import, start the server** — which is also the honest form of "re-run is the
  recovery": a refresh is effective only after restart anyway.
- **Mid-run chroma death is raw and is collected per file — an accepted risk**: after a successful
  `initialize()`, an `InitializationError` cannot recur (live client early-returns,
  vector-engine.ts:68-71), so a chroma transport or collection failure mid-run surfaces unwrapped
  from `addDocuments`/`deleteDocuments` — a RAW chromadb error the core collects like any other
  failure; subsequent files fail identically until the run ends. Accepted because the dominant
  operator failure (stack-down) is the one loud init error, the mid-run shape exists only after
  init proved infra alive, the engine offers no transport taxonomy to classify against, and the
  per-file report plus exact re-run against recovered infra is the recovery. It is NOT swept under
  the loop-abort classification, which stays keyed to `InitializationError` alone.
- **`openDataLayer` does NOT initialize** — the corrected statement of the standing trade-off:
  it only constructs (`strictEngines` decides the engine set at construction); engines initialize
  at the first facade call, or here at the slice's explicit pre-loop `initialize()`. The compose
  stack must be up (as with `db:ops:import`); infra-down is one loud `InitializationError`, never
  a per-file pile-up — the pile-up shape is what the explicit call exists to prevent.
- **The normalized identity is cwd-anchored, and a RELATIVE operator-env value can still shift
  it**: `path.resolve` pins identity against the process's cwd (the script runs at
  `apps/server/`, where the relative `../../data_example/…` default is stable under the documented
  run forms — filter and root passthrough both land there). But an operator-supplied **relative**
  `DOCS_IMPORT_PATH` resolves against whatever cwd the invocation used, so if cwd changes between
  runs the same corpus at a *different resolved base* re-stamps everything as new sources — the
  old chunks then survive as silent duplicates under the old spelling. The recorded guidance:
  operator-supplied values should be absolute; the default is safe precisely because the script
  fixes the cwd-side input.
- **`openDataLayer` does NOT initialize** — the corrected statement of the standing trade-off:
  it only constructs (`strictEngines` decides the engine set at construction); engines initialize
  at the first facade call, or here at the slice's explicit pre-loop `initialize()`. The compose
  stack must be up (as with `db:ops:import`); infra-down is one loud `InitializationError`, never
  a per-file pile-up — the pile-up shape is what the explicit call exists to prevent.
