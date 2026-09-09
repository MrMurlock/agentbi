# Task 06: Document pipeline & vector engine

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 01

## Objective

Ingest PDF/TXT/MD sources into the vector engine as chunked, embedded documents and search them — behind the VectorStore port, with a Chroma adapter and an optional custom embedding function falling back to the engine default. Independent of the structured-side tasks; executable in parallel with Tasks 02–05.

## Requirements covered

- FR-02 (VectorStore port + Chroma adapter + in-memory fake)
- FR-13 (document ingestion → document references; search → matched chunks with scores and metadata)
- FR-22 (optional custom embedding function; default fallback)
- AC-15 (default-embedding path works; custom function is used)
- AC-08 (real-Chroma persistence — verified at integration level here; full infra verification in Task 11)

## Scope

### In scope

- VectorStore port implementation: Chroma adapter (collection create-if-missing, add documents, query, document lookup/metadata, delete if the port requires it for purge symmetry), configured host/port/TLS from the new config.
- In-memory vector fake passing the port's shared contract suite (Task 01).
- Document pipeline: text extraction (PDF/TXT/MD) and chunking strategies (paragraph/sentence/token/fixed) with chunk-size/overlap options from config and per-call overrides; metadata extraction; collection naming.
- Facade slice: `ingestDocuments` (returns document references), `search` (matched chunks with scores + metadata, nResults option), collection auto-creation.
- Optional custom embedding function accepted by the Chroma adapter; engine default used when absent.

### Out of scope

- Any lineage for documents (vector store owns persistence; dataset checkpoints apply to the structured side only).
- Chroma service provisioning/infra scripts.
- Server-side wiring (Task 08 consumes this slice).
- Legacy code removal.

## Implementation constraints

- Bun-only; existing deps only (chromadb, pdf-parse).
- Unit tests run against the in-memory vector fake — no Chroma service required (AC-09 constraint); a minimal opt-in integration test against real Chroma verifies persistence (skippable when infra is absent, asserted in Task 11).
- Consolidate/replace legacy text extraction and chunking under the new types (legacy Chunker tests carry over adapted).

## Acceptance criteria

- [ ] AC-01: Ingesting a text fixture through the facade against the vector fake stores chunks and returns document references carrying document id, collection, and chunk metadata.
- [ ] AC-02: Search returns the expected top-n chunks with scores and metadata for a fixture where the matching content is known (fake semantics).
- [ ] AC-03: A missing collection is created on ingest; ingesting into an existing collection appends.
- [ ] AC-04: Without embedding configuration, ingest+search succeed with the engine default; with a custom embedding function provided, the adapter uses it (fake records the function's use).
- [ ] AC-05: PDF extraction works on a small fixture PDF (text + metadata); TXT/MD extraction is exact.
- [ ] AC-06: Chunking strategies produce expected chunk boundaries and metadata (chunkIndex/totalChunks) for known inputs; carry over legacy chunker expectations.

## Verification

- Unit tests via the facade against the vector fake (all criteria except AC-05's PDF fixture, which is a pure extraction test).
- Contract suite: Chroma adapter passes the vector-store shared suite when a Chroma service is available (opt-in integration; Task 11 asserts it with infra up).
- Static: check-types, biome.

## Affected areas

- Vector engine adapter (new: Chroma)
- Document ingestion pipeline (rewritten: extraction, chunking, metadata)
- Facade (document slice)
- In-memory vector fake (from Task 01, completed here if stubbed)

## Notes

- Keep the embedding-function contract narrow (function in → vectors out); do not design a model-management system.
- The facade's health check includes vector engine status — wire it here so Task 11's health verification is complete.
- Implementation decisions recorded: (1) the default vector engine is **lazy** — created and initialized on first document use, preserving the "kernel tests require no infra" guarantee; injected engines and a `strictEngines` facade option (server mode) initialize eagerly; (2) document chunk ids are content-derived, so re-ingesting the same source upserts deterministically instead of duplicating (uses chroma `upsert`); (3) the DuckDB engine creates the parent directory of the configured database path on init (fresh-checkout robustness); (4) real-Chroma round-trip is an opt-in test that skips gracefully without infra and is asserted in Task 11.
