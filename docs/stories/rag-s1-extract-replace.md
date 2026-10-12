# S1 — The data layer ingests .md / .pdf / .docx and re-import replaces one source's chunks

- Status: Done (3c38eac)
- Series: RAG & agent finishing (slices 1–7; this card covers slice 1 only)

## Outcome

`data-integration`'s document pipeline extracts **.docx** (alongside .md/.txt/.pdf), honors its own
`ingestion` config (`INGESTION_*` env) for chunking defaults, and exposes source-scoped replace:
re-importing the same source file deletes that file's previous chunks before upserting, so an edited
file leaves no stale chunks behind. The vector-search contract gains engine parity: searching an
unknown collection **rejects on both engines** — Chroma stops silently creating an empty one. The
repo-wide `bun run check-types` becomes green because the pdf-parse ambient declaration is
referenced from the importing module. This slice has **zero callers by design** — the import CLI
(slice 3) and the agent tool (slice 4) are later slices.

Non-goal: no CLI, no agent tool, no conf changes, no server wiring — the package boundary (no
LLM/agent/KPI knowledge in data-integration) is untouched.

## Scenarios

- Given a `.docx` file (committed tiny fixture), when `facade.ingestDocuments({type:"docx", path}, …)` runs,
  then chunks arrive from the extracted text (real mammoth under Bun — this test is the smoke).
- Given a file is ingested twice with `replaceSource: true` and the file's content changed between runs,
  then the old chunks are gone and only the new content is searchable; the delete does **not**
  consult old chunk ids — it matches by the `source` metadata the pipeline stamps from the source's path.
- Given a re-import whose extraction fails or yields zero chunks (empty/whitespace/corrupt file) with
  `replaceSource: true`, then the previous chunks are **left intact** — the delete runs only after
  extraction, chunking and the empty-chunk guard all succeed.
- Given a file is ingested with `replaceSource: false` (default), then behavior is exactly today's:
  deterministic upsert, no deletion.
- Given `INGESTION_CHUNK_SIZE=250`, when a document is ingested without explicit options,
  then chunking uses 250 (config wins as the default; explicit options still override it).
- Given `search` on a collection that was never `ensureCollection`d, then it **rejects on BOTH
  engines** (Memory already did; Chroma now resolves via `getCollection` and throws, ending the
  create-empty side effect — verified nothing pinned the old behavior).
- Given `deleteDocuments` on an unknown collection, then Memory returns `0` outright (its miss is
  total and local), and Chroma maps **ONLY** `ChromaNotFoundError` to `0` — every other failure
  (transient connection, auth, server error) **propagates**, so a transport outage can never read
  as "0 deleted" and silently leave stale chunks. Search rejects on missing on BOTH engines; the
  delete asymmetry is 0-on-not-found only, which is what makes a first `replaceSource` import need
  no existence pre-check.
- Given the contract suites, then the shared `vectorStoreContractSuite` runs unmodified-in-spirit
  against BOTH engines, with the delete-by-source case asserting the **actual deleted count**.
- Given `bun run check-types` at the repo root, then it passes for all 4 packages (TS7016 dead).
- Given `replaceSource: true` on a pathless source (inline `content`), then it throws `IngestionError`
  naming the rule BEFORE any store call — the guard is hoisted to the top of `facade.ingestDocuments`,
  before `ensureCollection`/`ensureVector` — replace identity is source.path, and an inline blob has
  no replaceable identity.

## Constraints

- `packages/data-integration` knows nothing about agents, LLMs, or KPIs (docs/CONTEXT.md). No new
  dependency direction: `mammoth` joins this package; nothing else changes the graph.
- **Public surface: no runtime export changes.** Two type-level changes to ALREADY-exported types:
  `IngestDocumentsOptions` gains `replaceSource?`, `DocumentMetadata` gains `source?`. The closed
  surface test (`src/v2/__tests__/surface.test.ts`) passes **unmodified** — both fields ride
  exported types, and `deleteDocuments` is a port method, not an export. Adding any new barrel
  export is a violation, not a fix.
- Chroma collection ops stay `getOrCreateCollection`-based for creation; `search`/delete resolve
  existing collections via `client.getCollection`, which chromadb documents as throwing on missing.
- G-gates are app-side (server) and cannot be touched from here; this slice adds no app code.
- Biome style (tabs, width 120, double quotes) even though enforcement is currently absent.

## Delivery slices

1. **This card IS slice 1.** — verification: `bun --filter=data-integration run test:unit`,
   the opt-in real-Chroma run of the same suite, and green `bun run check-types` + `bun run test`
   at the root.

## Verification

- Profile: **local-real** (real files, real mammoth-under-Bun, real DuckDB where the suites already
  use it; real ChromaDB only where the compose stack is up).
- Evidence:
  - `bun --filter=data-integration run test:unit` — extended document/vector suites + binder-export
    surface group still passing.
  - Opt-in real-Chroma contract run: `bun run infra:start` then
    `bun --filter=data-integration run test:integration` (the repo's **first** `*.integration.test.ts`).
    The file MUST probe before touching the service — `GET /api/v2/heartbeat` with 400 ms timeout,
    bailing before any engine construction when down. This matters because data-integration's
    `"scripts.test"` is bare `bun test`, which **sweeps `*.integration.test.ts` into the root
    `bun run test`**: without a probe, root tests hard-fail whenever compose is down.
    The probe precedent lives inline in `documents-vector.test.ts:196-205`; the integration file
    also injects a **deterministic embedding function** (token-hash bag into a fixed-dim vector —
    see Design constraints) so the suite's ranking case is meaningful and NO test in this run
    downloads `DefaultEmbeddingFunction` (~86 MB, HF network) — the pre-existing opt-in round-trip
    in `documents-vector.test.ts:202-217` keeps using the default when infra is up, and that is
    the only place it may.
  - `bun run check-types` (root) passes — the first time it can, ending the pre-existing TS7016 trip.
  - `bun run test` (root, all 4 packages) passes with Chromium down AND up.
- Rationale: extraction and replace run against real stores; a fake would not prove mammoth-under-Bun
  or chroma `delete(where)` behavior. The real-Chroma pass is opt-in because infra availability is
  the operator's, and the same contract suite already pins semantics on the memory store for every run.

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| Document extraction per type | `ingestion/documents/text-extractor.ts` | `extractDocument(source): ExtractedDocument`; new `case "docx"` via mammoth; owns the pdf-parse ambient `/// <reference path>` here (the importing module) — that is the TS7016 fix | mammoth (new dep) | unit suite incl. .docx fixture |
| Chunk pipeline + config-sourced defaults + `source` stamping | `ingestion/documents/documents.ts` + onward call in `facade.ingestDocuments` | `processDocumentSource(source, options, collection)` — ingest-config values (`config.ingestion`) become the fallback half of the `??` chains; the pipeline now stamps `metadata.source` from `source.path` VERBATIM as the **LAST** step of the merge chain (after `options.metadata`, per documents.ts:32-37 where caller metadata currently wins): a caller-supplied `options.metadata.source` is **overridden, silently ignored** — the stamp is authoritative, not co-owned (see Alternatives for why caller-ownership was rejected); callers may still add other metadata freely | extraction, chunker | documents-vector suite: stamp pinned on every chunk; override pinned on a conflicting caller value |
| Generic chunk delete by metadata | `kernel/ports.ts` port + both engines | NEW `VectorStore.deleteDocuments(collection, where: Record<string, primitive>): Promise<number>` — flat **equality** on scalar-storage metadata values; missing-collection behavior is **0-on-not-found only**: Memory returns `0` outright; Chroma resolves via `getCollection` and maps **ONLY** `ChromaNotFoundError` to `0`, propagating every other failure (a transient connection error must surface, never read as "0 deleted"); **Chroma computes the return as the ARITHMETIC DELTA of `collection.count()` before/after the delete** — adapter-computed, because the deployed compose server is chroma **1.0.0**, whose `/delete` returns `{}` with no count on the wire, so chromadb 3.5.0's client-side `deleted ?? 0` ALWAYS reports 0 even on real deletions (verified live: count 3→1, response `{"deleted":0}`); the count is the uniform, honest contract on BOTH engines and the suite asserts its actual value; races only under concurrent writers — none in this single-operator architecture | chromadb types (`chromadb.d.ts:1624/1865` `count()`, `ChromaNotFoundError` d.ts:2177; live server 1.0.0 finding) | contract suite, both stores |
| Source-scoped replace | `facade.ingestDocuments` | NEW option `replaceSource?: boolean` on `IngestDocumentsOptions`: **GUARD FIRST** — the `replaceSource && source.path` check is hoisted to the TOP of `facade.ingestDocuments`, BEFORE `ensureCollection`/`ensureVector` (facade.ts orders those at :605-607 today), so the pathless refusal truly happens before the store is touched; then ORDER IS LOAD-BEARING — extract → chunk → empty-chunk guard → **then** delete-then-upsert in one call; `where` uses the pipeline-stamped `source`; default false = today's behavior | VectorStore.deleteDocuments | facade tests incl. the failed-extraction scenario |
| Engine search parity | `engines/chroma/vector-engine.ts` | `search` resolves via `client.getCollection` and rejects `OperationError` on missing (parity with Memory); `deleteDocuments` also resolves via `getCollection`, but maps ONLY `ChromaNotFoundError` → `0` and propagates every other error; `addDocuments` keeps `getOrCreateCollection` via `ensureCollection`. This deliberately deletes the search-creates-empty side effect (nothing pins it; the slice-4 tool depends on its absence) | chromadb | suite's unknown-collection case, now shared; contract's propagated-failure case |
| Deployed test adapters | `engines/*` implementations of the new port member | Both `ChromaVectorEngine` and `MemoryVectorStore` implement `deleteDocuments` | chromadb / in-memory | contract suite |
| Contract + opt-in integration | `testing/lineage-vector-contracts.ts` + new `v2/__tests__/chroma.integration.test.ts` | the SAME `vectorStoreContractSuite` runs against both engines; the delete-by-source case's fixture gives **EVERY** document the `source` key on both engines — the reason is the **ADAPTER's** own all-or-nothing metadata handling (`vector-engine.ts:126-140` omits `metadatas` for the whole batch when any document lacks one, NOT a chroma-server behavior), and under the exact-count rule a mixed fixture would FAIL LOUDLY on Chroma (0 deleted ≠ N) — tautologically passing only on Memory, which is exactly the divergence the fixture rule prevents; the integration file owns probe + deterministic EF | suite | test:unit (memory) + test:integration (real) |
| Dead option removal | `kernel/types.ts` | delete `IngestDocumentsOptions.extractMetadata` (never read; interface, no callers) | — | check-types proves no consumer |

### Illustrative shape

```ts
// kernel/ports.ts
export interface VectorStore {
	// …existing five…
	/** Deletes chunks whose metadata matches ALL `where` entries — flat equality on
	 *  SCALAR-STORAGE fields only: keys whose values were string/number/boolean at
	 *  ingest time. STATED LIMITATION (stale across engines): keys that stored an
	 *  array or object at ingest (DocumentMetadata.tags[], customFields{} —
	 *  types.ts:30-31) are sanitized by chroma (array→joined string, object→JSON)
	 *  while Memory keeps them raw, so even a primitive-valued where on THOSE keys
	 *  matches on Chroma and never on Memory (`{tags:"a,b"}`); this slice's only
	 *  filter, {source: string}, is excluded from the limitation.
	 *  Returns the REAL number deleted: Memory counts removals directly; Chroma
	 *  computes an adapter-side ARITHMETIC DELTA of collection.count() before vs
	 *  after (the deployed compose server is chroma 1.0.0 — its `/delete` returns
	 *  `{}` with no count on the wire, so the client's own `deleted ?? 0` always
	 *  reports 0; the delta is the only honest source of the number, at the cost
	 *  of one extra round-trip and a race only under concurrent writers, none in
	 *  this single-operator CLI architecture). MISSING-COLLECTION mapping is
	 *  0-on-not-found ONLY: Memory
	 *  returns 0 outright; Chroma maps ONLY ChromaNotFoundError (404-mapped) to 0
	 *  and PROPAGATES every other failure — a transient connection error must
	 *  never masquerade as "0 deleted" (silent stale chunks). */
	deleteDocuments(collection: string, where: Record<string, string | number | boolean>): Promise<number>;
}

// kernel/types.ts
export interface DocumentMetadata {
	// …existing…
	/** The caller's replace identity, stamped by the documents pipeline verbatim from
	 *  DocumentSource.path (pathless sources have none), applied LAST in the merge
	 *  chain — after options.metadata — so the stamp is authoritative and a
	 *  caller-supplied options.metadata.source is overridden, silently ignored.
	 *  Distinct from `filename` (the extracted basename) so replace-by-path cannot
	 *  collide with extraction. */
	source?: string;
}

export interface IngestDocumentsOptions {
	// …existing…
	/** When true, all prior chunks stamped with this source's path are deleted after
	 *  extraction/chunking succeed (edit-in-place semantics). */
	replaceSource?: boolean;
}
```

### Design constraints

- Coordination hidden from callers: replace is one facade call; ordering (delete only after a
  successful, non-empty extraction), the "0 deleted is fine (first import)" case, and the
  pathless-source refusal never leak into the caller's judgment.
- Deliberately separated: engine translation of `where` (chroma's structure vs memory's maps) stays
  inside each engine; the port stays flat and scalar-storage-scoped — a caller cannot construct
  filters that rely on chroma's sanitization (arrays→joined strings, objects→JSON) and thereby
  diverge from Memory's raw storage; the array/object asymmetry is a stated port limitation, not a
  supported surface.
- Public surface justified by: **no new exports** — options and port methods ride existing types;
  the two type-level additions change no runtime surface, so the surface test passes unmodified.
- Existing capabilities evaluated: chroma `collection.delete({where})` and `getCollection`
  (throws-on-missing) already exist in chromadb — port adapters, not capability builds.
  `DecompressionStream("deflate-raw")` could unzip a docx, but reimplementing OOXML word/document.xml
  parsing is a stack-capability reimplementation mammoth makes unnecessary.
- Deterministic EF for the contract run: constant vectors cannot express ranking; a token-hash bag
  (each token hashed into a fixed-dim vector with a saturating weight) makes exact-match text rank
  first without network — the ranking case becomes a real assertion on real Chroma, not tautology.
  Suite fixtures may keep mixing metadata-present/absent docs for the NON-delete cases; ONLY the
  delete-by-source case pins every document's `source`.

### Alternatives considered

- Separate facade verb `replaceDocumentSource(...)`: rejected — a second ingest verb with the same
  inputs invites divergent defaults; `replaceSource` keeps one path.
- Delete-by-explicit-ids at the port: rejected — content-derived ids change on edit; the "what
  belonged to the source" question is exactly a metadata-where question, and ids would require
  callers to reconstitute the old FNV-1a hash (re-implementing it app-side).
- Caller-owned `source` key: rejected. Not for type reasons — once `DocumentMetadata.source` exists,
  a caller passing it type-checks fine (the old TS2353 argument dies with the field). The real
  reasons are discipline and divergence: an unpinned, per-caller key invites two importers to stamp
  TWO DIFFERENT source values for the same file (basename vs path vs basename-derived slug), and a
  mismatched value makes replace silently delete 0 while upserting new chunks — the stale-chunk bug
  this slice exists to kill, re-introduced by convention instead of missed stamping. The pipeline
  stamps ONE identity, verified by the merge-chain test.
- Gate the unknown-collection cases per engine in the suite: rejected once engine parity is chosen —
  a parameterized suite invites each engine drifting into its own truth. Decision: parity for SEARCH
  (both reject), and for DELETE a precisely mapped asymmetry — 0-on-not-found only, with chroma's
  `ChromaNotFoundError` named as the sole silent case and all other failures propagating — pinned by
  the contract's count assertions rather than by engine-specific gates.
- docx via raw unzip + XML: rejected (see above). Decision: mammoth, pure JS, smoked under Bun by
  the unit test before commit.
- Effect-only delete assertion (verify survivors via search, ignore the count; port keeps the client's
  value): rejected — it turns `Promise<number>` into a lie-shaped contract ("best-effort
  client-reported count, possibly 0 on servers that omit it") that slice 3's replace path would later
  have to distrust, and it demotes the count pin from uniform to Memory-only.
- Infra bump to a server that reports counts on the wire: non-viable — the compose pin is
  chroma 1.0.0 (`chromadb/chroma:latest`) and no target version is known; the adapter-side delta
  (Option B) is the honest fix at one extra round-trip, and stays correct if a future server starts
  reporting counts. Decision: (B), with the not-found→0/propagate mapping (unchanged) applied at the
  getCollection resolution step, before any count is taken — so an unknown collection is release-0
  with no `count()` call at all.

## Risks

- **mammoth under Bun**: pure JS, but the locked decision is to smoke-test before commit — the
  .docx unit test IS that smoke; if it regresses, extraction returns a per-file `IngestionError`
  and nothing else breaks (pdf path untouched).
- **DefaultEmbeddingFunction (~86 MB, HF) download**: fires only on the *pre-existing* opt-in
  round-trip in `documents-vector.test.ts:202-217` when Chroma is up (accepted, opt-in), and on any
  production ingest/search until slice 2/3 make ollama embeddings conf-driven. The replace semantics
  themselves are embedding-agnostic (Memory never embeds; the contract run injects the deterministic EF).
- **Chroma server 1.0.0 delete semantics (recorded finding, verified live against the deployed
  compose stack)**: `/delete` returns HTTP 200 with body `{}` — no count on the wire, so chromadb
  3.5.0's `deleted ?? 0` always reports 0 even on real deletions. The adapter therefore does not
  trust the wire and computes count-before/count-after; the root `bun run test` red on the exact
  count assertion under the original `?? 0` mapping (count 3→1 reporting `{"deleted":0}`) is the
  recorded incident. A future server release that starts reporting counts stays correct under (B)
  — the delta remains the truth; the untrustworthy-wire adapter value simply stops being read.
- **The adapter-computed delta races only under concurrent writers** (a record inserted between the
  two counts): none exist in the single-operator CLI architecture of slices 1–7, and a future
  concurrent writer would surface it as flaky replace counts, not as data loss.
- **The deliberate search-parity change**: any currently-served consumer of facade.search on a
  not-yet-created collection would now throw. Verified: zero production callers, so the blast
  radius is this package's own tests.
- Stale `generate`d prose claims (already in the audit list) belong to slice 7's docs pass, not here —
  do not broaden this slice with server/docs edits.
