# Task 02: Structured ingestion slice — DuckDB engine, base references, read

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 01

## Objective

Ingest structured sources (CSV, Excel) through the new facade into persistent base tables via the DuckDB engine, returning base references with caller-provided ids, provenance tag, session key, and ephemeral marker — with overwrite-on-re-ingest semantics, bulk insertion, a single persistent connection, and a deliberate read operation for base references.

## Requirements covered

- FR-03 (lineage store port default: metadata tables inside the DuckDB file — implemented here as the storage backbone; base lineage nodes recorded at ingest)
- FR-04 (base persistence, immutable under derived ops)
- FR-05 (base lineage nodes: id, provenance, session, creation, ephemeral marker)
- FR-09 (read returns rows + schema + rowCount — base references; derived-reference coverage completes in Tasks 03/04)
- FR-14 (parser registry used for csv/xlsx dispatch)
- FR-15 (bulk insert, single persistent connection)
- FR-21 (caller-provided base id required; same id overwrites, id stable)
- FR-12 (partial: origin tag recorded at ingest)
- FR-19 (partial: session key recorded on base nodes)
- Spec constraint: retained SQL-script execution capability (facade method + engine support) for later operational import
- AC-11, AC-13, AC-09 (kernel tests without infra)

## Scope

### In scope

- DuckDB engine adapter implementing the structured store port: instance creation from config, single persistent connection for the service lifetime, bulk insert (single or batched statements — not per-row), table creation from detected schema, schema introspection, SQL script execution, base table persistence to the configured database file.
- Default lineage store implementation: metadata tables inside the same DuckDB database file; base-node recording at ingest (parents empty).
- Facade slice: `initialize`, `ingest` (structured sources via parser registry: CSV + Excel incl. multi-sheet), `read` (base refs, limit/offset), `executeScript`, `close`; type detection on/off, custom column mapping, default table naming from source file name.
- Overwrite semantics: re-ingest with the same base id replaces table content, keeps the reference id.
- Provenance tag, session key, and ephemeral flag recorded on base lineage nodes.
- Error handling per taxonomy (empty source, parse failure, type detection failure — cause preserved).

### Out of scope

- Derived operations (filter/aggregate/join/sample/describe/query) — Task 03/04.
- Reconstruction of derived references, resolve, purge.
- Document/vector pipeline.
- Legacy code removal.
- Server-side changes.

## Implementation constraints

- Schema-agnostic: any tabular structure is ingestible; no operational-schema knowledge.
- Parser registry: adding a format must not require facade changes (dispatch by registered source type).
- The legacy surface stays untouched and functional (expansion phase).
- Tests run against the real DuckDB engine in `:memory:` or a temp file — no docker needed; Chroma is not initialized by this slice's facade wiring (vector engine optional/injectable).

## Acceptance criteria

- [ ] AC-01: Ingesting a CSV fixture with base id B and a provenance tag returns a base reference with B, correct schema (names + types), row count, and the tag; `read` returns the fixture rows honoring limit/offset in one call.
- [ ] AC-02: Re-ingesting a different source with the same base id B overwrites the stored content; the returned reference id is still B; a read reflects the new content.
- [ ] AC-03: An Excel workbook ingested per sheet produces one base reference per sheet with that sheet's data.
- [ ] AC-04: After close and reopen against the same database file, base tables and lineage nodes persist (observable via a store-level query and re-ingest collision behavior).
- [ ] AC-05: Ingesting N rows issues a single (or minimal batched) insert statement per the store's execution seam — not N statements; one connection serves the service lifetime (spy-verified).
- [ ] AC-06: Ingestion without a caller-provided base id is rejected; empty source, parse failure, and undetectable-type failure raise categorized errors preserving the cause.
- [ ] AC-07: Registered parsers dispatch by source type; a test-only parser registration demonstrates facade-independent extension.
- [ ] AC-08: The SQL-script capability creates tables from a multi-statement script and is idempotent-safe to call again per DuckDB semantics (or fails loudly on invalid script).

## Verification

- Unit/integration tests against DuckDB in-memory or temp-file engine + default lineage store (no infra): ingestion, overwrite, multi-sheet, read, persistence-across-reopen, batch-insert assertion via execution seam spy, parser registry extension.
- Contract suite: DuckDB adapter passes the structured-store shared contract suite from Task 01.
- Static: check-types (new tree), biome.

## Affected areas

- DuckDB engine adapter (new)
- Default lineage store (new)
- Structured ingestion pipeline (rewritten: registry dispatch, bulk insert)
- Facade (initial slice)
- Parser registry implementations (CSV, Excel — carried over/adapted from legacy with new types)

## Notes

- Legacy parsers contain the value-coercion duplication (CSV parser vs schema mapper double-parsing) — consolidate into one coercion path in the registry/parser layer here.
- Use tdd where it fits: overwrite and id-stability behavior are cheap to test first.
- The base id is the reference id verbatim — no transformation, no generation.
