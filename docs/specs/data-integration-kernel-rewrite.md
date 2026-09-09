# Feature Specification: Data-integration kernel rewrite (dataset checkpoints)

- Status: Ready
- Date: 2026-09-08

## Problem

The current `packages/data-integration` reference model is fragile and latent-broken:

- Materialized dataset results live in DuckDB temp views, which are session-scoped, while the storage layer opens and closes a new connection per operation and mixes instance-level and connection-level execution. A reference materialized by one operation may not resolve in the next. Because storage internals are untyped, the type system cannot detect this.
- References live only in memory. Chat sessions persisted via LangGraph checkpoints outlive the process: on resume, the conversation references datasets that no longer exist, and all derived work (filters, aggregations performed over an ingested base) is lost.
- The operations interface is incomplete: data-reading methods exist only on the concrete implementation, so consumers call them through structural typing and one consumer already contains a documented workaround returning empty data.
- The public surface is wide (27 exported symbols) with dead exports, dead fields in public types, an unused configuration section, and an internal detail (a raw view-name parameter) leaked through the facade.
- The facade mixes four responsibilities: service lifecycle, structured ingestion, document ingestion, and an application-specific operational-DB import that contradicts the package's declared boundary (no app knowledge).
- SQL construction interpolates identifiers and pagination values directly into strings, creating an injection surface; a declared filter logical operator is silently ignored.
- Insertion is row-by-row, adding O(n) round trips per ingest.
- The core (facade, storage managers, operations, reference registry) has no automated tests; only ingestion utilities are tested.

## Goal

A rewritten package organized as a kernel plus engine adapters, where:

- Structured operations return references backed by a persistent **lineage** ("dataset checkpoints"): ingested base data is immutable and persists in the database file; every derived reference is a recorded operation that can be **deterministically reconstructed** after a process restart.
- The kernel is testable without docker infrastructure through in-memory test adapters.
- Both engines exist from day one: DuckDB for structured data, Chroma for documents.
- Raw data is resolved deliberately through a single read operation that returns rows, schema, and row count in one call.
- The public surface is small: the facade, configuration, reference types, and operation input/result types.

## Non-goals

- Redesign of the dynamic subagent/KPI configuration layer (separate effort; this spec does not touch config file formats).
- Persistent storage of derived data (derived results are never duplicated; only lineage is recorded).
- Multi-process or multi-writer access to the DuckDB database file.
- Parquet or other artifact export.
- Node.js runtime support.
- Postgres lineage adapter implementation (the port exists; the adapter is deferred).
- New ingestion formats beyond CSV, XLSX, PDF, TXT, MD (extensibility is designed; additional formats are not committed).
- HTTP API routes, orchestration, or visualization services (server milestones, unaffected).
- Performance benchmarking beyond eliminating per-row insert round trips.

## User stories

1. As a subagent, I want to ingest a CSV or Excel source once and get a persistent base reference, so that ingested base data survives restarts and is never re-ingested by mistake.
2. As a subagent, I want to filter, aggregate, join, and sample over an existing reference and receive a new reference, so that I can answer questions over scoped data without ever handling raw rows.
3. As an orchestrator, I want references from a previous process run to resolve again after a restart, so that resumed conversations continue dataset work instead of redoing it.
4. As an orchestrator, I want every reference to carry provenance about which subagent originated its lineage, so that I can attribute data to subagents when coordinating answers.
5. As a KPI tool author, I want one call that executes parameterized SQL and returns small row sets together with schema, so that a KPI result resolves in a single round trip.
6. As a maintainer, I want the kernel's tests to run without docker infrastructure, so that iteration and CI stay fast.
7. As a maintainer, I want to add a new source format by registering a parser, so that ingestion grows without modifying the facade.

## Behavior

### Structured ingestion

- Input: source type (csv, xlsx, xls), path or content, a caller-provided base id (required, supplied in the ingest input — not extracted from file contents), optional sheet name, optional target table name, ingestion options (type detection on/off, custom column mapping), optional provenance tag, optional session key, optional session-bound (ephemeral) flag.
- Output: a **base** DataReference whose id is the caller-provided base id, plus column schema (name and type), row count, provenance, and the fact that it is a base dataset.
- Base tables are persisted in the DuckDB database file and are never mutated by derived operations. The only way base content changes is an explicit re-ingest with the same base id, which **overwrites** the stored table; the base reference id stays the same.
- Consequence of overwrite: derived references keep their deterministic ids and resolve against the current base content after a re-ingest. Reference ids identify operations, not data snapshots — this is accepted behavior.
- The package is schema-agnostic: ingestion accepts any tabular structure and typed operations validate field names against the reference's own schema. Compatibility with the operational schema is owned by the server's KPI layer; by convention, user-defined KPI SQL targets durable (non-ephemeral) bases, and the KPI layer validates that convention at config load (server-side, separate effort).
- Default table naming derives from the source file name (normalized); an explicit target table name overrides it.
- Failure: empty source, parse failure, or failed type detection produces an error preserving the original cause and naming the offending source or column.

### Document ingestion

- Input: PDF, TXT, or MD source, target collection name, chunking options (size, overlap, strategy), metadata options.
- Behavior: the source is text-extracted, chunked, and stored in the vector engine; the collection is created if missing.
- Output: document references for the stored chunks.
- Failure: unextractable file or unreachable vector engine produces an error preserving the cause; the vector engine being down is reflected in the health check.

### Structured operations

- Typed operations — filter, aggregate, join, sample, describe — take one or two references plus typed inputs and return a new **derived** DataReference. Every operation records a lineage node: parent reference ids, operation kind, canonical parameters, provenance, creation time.
- Sampling is deterministic per reference: pseudo-random ordering derives from row content and an optional seed, so repeated reads of the same reference (and reconstruction after a restart) return the same rows.
- A query operation executes caller-provided, parameter-bound SQL scoped to the reference's relation and returns a derived reference. This is the designed escape hatch for user-defined KPI SQL; the package does not sandbox it — validation of KPI SQL is owned by the server's KPI layer.
- Describe returns per-field statistics (count, null count, unique count, min, max, mean, median, standard deviation) for the reference, optionally restricted to named fields.
- Filter conditions support the declared logical operator between conditions; an operator declared in the type must be honored, not ignored.

### Reading raw data

- A read operation returns rows, schema, and row count for a reference in one call, with optional limit and offset. It is the only deliberate path to raw data; all other operations return references.
- Unbounded reads are the caller's responsibility; the caller chooses limits to keep agent context bounded.

### Resolution and dataset checkpoints

- Resolving a reference yields a queryable relation. Base references resolve to their persisted table, which always exists unless purged. Derived references resolve to a lazily materialized view defined by their lineage node.
- References are re-obtainable from their persisted id: resolution accepts a reference id string as well as a reference handle. This is the entry point for resumed sessions (an id cited in chat history) and for consumers looking up operational bases by their caller-provided id.
- When a derived reference's relation does not exist in the current session, resolution rebuilds it: a single deterministic statement per lineage node, executed against parents that are themselves resolved recursively.
- View naming is internal; callers use reference ids only.
- Derived reference ids are **deterministic**: derived from parent ids, operation kind, and canonical parameters. The same derivation always yields the same id, and repeating an identical derivation collapses onto the existing reference rather than creating a duplicate.
- After a restart, references recorded in lineage resolve again via reconstruction; no manual re-ingest or re-query is needed.
- A reference whose lineage exists but whose dependency is unresolvable (for example, its base table was purged) fails resolution with an error naming the missing parent reference.
- A reference whose lineage is unknown (never existed, or purged) fails with an unknown-reference error.

### Lifecycle

- Initialization opens the configured engines and the lineage store; repeated calls have no additional effect. Health check reports per-engine status and overall status.
- Close releases engines; base tables and lineage persist.
- Purge always requires explicit criteria: a session key, an age threshold, or an explicit all flag. There is no automatic eviction and no automatic import at startup.
- **Base data is durable by default.** Ingested bases persist across sessions regardless of which session created them. A session purge deletes base data only when the base was explicitly marked session-bound (ephemeral) at ingest time — and even then only if no other session's lineage depends on it (kept and reported otherwise).
- **Session purge** deletes every derived lineage node owned by the given session, except nodes that live lineage in other sessions still depend on; those are kept and reported in the purge result with the reason. When the purge deletes a session-bound base with no external dependents, the base table it owns is dropped with it. Bases ingested without the session-bound flag are never touched by a session purge.
- Purge outside a session (age or all) removes bases and their lineage roots; dependents of removed bases remain recorded but become unresolvable, failing with the missing-dependency error above, which preserves diagnostics.
- The purge result reports what was deleted, which base tables were dropped, and what was kept with reasons.

### Provenance

- Provenance is supplied once at the origin: ingesting a base dataset or creating a root reference via user-defined SQL accepts an optional tag (for example, a subagent identifier).
- The tag is recorded in lineage and inherited by every derived reference; derived references can name the subagent that originated their data without any per-operation identifier repetition.
- Separately, every operation may carry a **session key** (for example, a chat session identifier). Unlike the provenance tag, the session key records the performing context, not the data's origin: it is written on each lineage node as supplied and is not inherited. The lineage store indexes nodes by session key, so a session's references can be enumerated and purged together.
- Operations without a session key produce un-owned (global) nodes that survive session purges.
- There are no per-operation correlation identifiers; correlation and naming derive from reference ids and lineage.

### Documents and lineage asymmetry

- Dataset checkpoints apply to the structured side. Document references resolve directly against the vector store, which owns persistence; no document lineage is recorded.

## Functional requirements

- FR-01: The package exposes a single facade through which all structured and document operations occur; the public surface is limited to the facade, configuration, reference types, and operation input/result types.
- FR-02: The structured store, vector store, and lineage store sit behind ports; the package ships default adapters (DuckDB, Chroma) and in-memory test adapters.
- FR-03: A lineage store port persists the operation history of structured references; the default implementation stores lineage in the same DuckDB database file as the data.
- FR-04: Ingested base structured data persists in the DuckDB database file and is never mutated by derived operations; the only content change is an explicit re-ingest with the same base id, which overwrites it.
- FR-05: Every structured operation that produces a reference (typed operations and user-defined SQL) records a lineage node with parent ids, operation kind, canonical parameters, provenance, and creation time.
- FR-06: Derived reference ids are deterministic — derived from parents, operation, and parameters — so identical derivations yield the same id and collapse instead of duplicating.
- FR-07: Resolving a reference makes its data queryable: base references map to their persisted table; derived references are reconstructed from lineage when their relation is absent from the current session.
- FR-08: Reconstruction resolves parents recursively and rebuilds each node with a single deterministic statement; a reference with an unresolvable dependency fails with an error identifying the missing parent; an unknown reference fails with an unknown-reference error.
- FR-09: A read operation returns rows, schema, and row count for a reference in one call, with optional limit and offset.
- FR-10: Typed operations validate field names against the reference's schema and quote all identifiers. Values embedded in materialized view definitions are canonically escaped literals (view definitions cannot hold parameter placeholders; escaping makes them injection-safe by construction). Values in direct executions (reads, user-defined SQL) are bound as parameters. Pagination and sampling quantities are validated integers.
- FR-11: The query operation executes caller-provided SQL with parameter binding against the reference's relation; it is a documented trust boundary, with KPI SQL validation owned by the server.
- FR-12: Provenance is an optional tag supplied at the origin (ingest or root SQL query), recorded in lineage, and inherited by derived references; per-operation correlation identifiers do not exist in the new interface.
- FR-13: Document ingestion chunks PDF/TXT/MD sources into the vector engine and returns document references; document search returns matched chunks with scores and metadata.
- FR-14: Structured parsers are registered by source type; adding a format does not modify the facade.
- FR-15: Ingested data is inserted in bulk (single or batched statements) over a single persistent engine connection per service lifetime; per-operation connection churn is eliminated.
- FR-16: Purge is explicit-only and criteria-based (session key, age threshold, or explicit all flag); it never runs automatically and requires criteria — an unqualified purge call is rejected.
- FR-17: Errors preserve the original cause and fall into distinct categories: initialization, ingestion, operation, resolution (missing dependency / unknown reference), and resource.
- FR-18: Configuration merges defaults, environment variables, and explicit overrides and is validated at construction; the unused embeddings section is removed.
- FR-19: Every structured operation accepts an optional session key recorded on its lineage node and indexed by the lineage store; nodes without a session key are global and survive session purges. The session key is not inherited — each node records the session that performed its operation.
- FR-20: Session purge deletes the session's derived lineage nodes under a dependency guard: nodes that live lineage in other sessions depend on are kept and reported. Ingested bases are durable by default and never deleted by a session purge; only bases explicitly marked session-bound (ephemeral) at ingest time are eligible for deletion, and only when no other session depends on them (kept and reported otherwise). The purge result reports deleted references, dropped base tables, and kept references with reasons.
- FR-21: Ingestion requires a caller-provided base id; ingesting again with the same base id overwrites the stored base table and keeps the base reference id stable.
- FR-22: The vector adapter accepts an optional custom embedding function; when none is provided, the engine's default embedding is used.

## Acceptance criteria

- AC-01: Given a CSV source ingested with a provenance tag, the returned reference exposes schema, row count, and the tag; after a full close-and-reopen cycle against the same database file, resolving and reading the reference returns the same data without re-ingesting.
- AC-02: Given a base reference, performing the identical typed operation twice (same parent, same parameters) yields the same derived reference id and a single lineage node — no duplicate.
- AC-03: Given a derived reference created in a previous run (lineage persisted, no live view), resolving it after a restart and reading rows returns the same data as before the restart.
- AC-04: Given a derived reference whose base table was purged, resolving it fails with an error naming the missing base reference.
- AC-05: Given a filter condition whose field is not present in the reference's schema, the operation is rejected before any SQL executes.
- AC-06: Given a read call with a limit, the result contains rows, the reference's schema, and the row count in one call, and rows honor the limit.
- AC-07: Given an aggregate with grouping and multiple aggregation functions over a known fixture, read results match DuckDB's own query semantics for the same computation.
- AC-08: Given a PDF source ingested into a collection, document search returns matched chunks with scores; after a service restart, search against the same collection still returns results.
- AC-09: The kernel test suite passes with no docker infrastructure running (in-memory adapters for vector and lineage, DuckDB in-memory or temp-file for structured).
- AC-10: Given typed operation inputs, a SQL-inspecting test adapter observes validated and quoted field identifiers, canonically escaped literal values in view definitions (injection attempts remain data and never break out of their literal), and bound parameters for direct executions.
- AC-11: Given an Excel workbook with multiple sheets, ingesting per sheet produces one base reference per sheet with the sheet's data.
- AC-12: Importing the package exposes only the facade, configuration, reference types, and input/result types; a public-surface test enumerating exports passes.
- AC-13: Given a source ingested with base id B, re-ingesting a different source with the same base id B yields the same base reference id with replaced content; derived references created before the re-ingest still resolve, now over the replaced content.
- AC-14: Given two sessions that both derive from a shared base, purging one session deletes its derived nodes, keeps the shared base (reported as kept with the external-dependents reason), and leaves the other session's references fully resolvable. Given a base ingested without the session-bound flag, a session purge never deletes it or its data; given a base ingested with the flag and no external dependents, purging the owning session drops the base together with its table.
- AC-15: Document ingest and search succeed with no embedding configuration (engine default embedding); when a custom embedding function is provided, the vector adapter uses it (observable through a recording test adapter).

## Constraints

- Bun-only runtime; Bun file APIs are acceptable inside the package.
- The package knows nothing about agents, LLMs, or KPIs (project boundary). Provenance is an opaque tag string.
- Operations return references by default; raw data is resolved only deliberately (project invariant, preserved).
- The DuckDB database file is single-writer, single-process; the design does not target concurrent server processes.
- The Chroma adapter requires the Chroma service to be running; health check reflects it. The kernel tests do not.
- The rewritten package compiles under the repository's strict TypeScript settings, ending the package's historical strict-mode exception.
- The operational DB import (schema script plus XLSX export) moves out of the package; it is recomposed on the server side from public operations. The package retains a general capability to execute a SQL script against the structured store, since base schema creation is a legitimate kernel operation.
- Existing repo conventions apply (Biome style, workspace tooling, colocated tests).

## Architectural decisions

- **AD-1 — One rewritten package with an internal kernel/engine split.** The kernel (facade, types, ports) is the external seam; engine adapters (DuckDB, Chroma, in-memory fakes) and the parser registry are internal modules reachable via subpath exports. Rationale: a single consumer with a tiny import list makes workspace fragmentation pure overhead. Consequence: the internal split is not a package boundary; subpath exports are the only structural contract.
- **AD-2 — Dataset checkpoints via lineage; derived references are stored operations.** Supersedes ADR-0001's "no query reconstruction" for derived references. Base data is immutable and persisted; derived results are never stored — only their lineage is. Rationale: resumed sessions must resolve references; duplication of derived data is unnecessary because every node replays as one statement over resolvable parents. Consequence: ADR-0001 requires an amendment or successor ADR (see Unresolved decisions); context usage per resolution grows with lineage depth (bounded in practice; chains are short).
- **AD-3 — Provenance as an origin tag; per-operation identifiers removed.** Amends ADR-0001's caller-owned semantics: the tag is caller-supplied once at the origin and inherited through lineage; operationId is eliminated. Rationale: provenance must answer "which subagent produced this reference" without per-call repetition. Consequence: project context vocabulary ("caller-owned semantics") must be updated alongside ADR-0001.
- **AD-4 — Ports and in-memory test adapters.** StructuredStore, VectorStore, and LineageStore are ports; the package ships DuckDB, Chroma, and in-memory adapters. Rationale: two real adapters per port (production engine + test fake) make each seam real, and the currently untested core becomes testable without infrastructure. Consequence: fake adapters are maintained in-package and must track the ports.
- **AD-5 — Deterministic content-hash ids for derived references.** Id = hash of canonical(parents, operation, parameters). Rationale: identical derivations dedupe; ids are stable across replays, so references cited in old conversations always resolve to the same dataset. Consequence: the canonicalization (parameter ordering, type normalization) is part of the contract and must be covered by tests (AC-02).
- **AD-6 — Read returns rows plus metadata in one call.** Rationale: KPI-style small results need one round trip; large-result contexts stay bounded because callers choose limits. Consequence: none on other operations, which still return references.
- **AD-7 — Keep-plus-explicit-purge retention.** Nothing evicts automatically; purge is explicit with criteria. Rationale: base data volume is bounded in practice and diagnostics of unresolvable dependents are preferable to silent cascades.
- **AD-8 — LineageStore port with DuckDB-file default.** Rationale: one durable artifact holds data and lineage, transactionally; a Postgres adapter can be added later without kernel changes. Consequence: lineage schema lives with the data; cross-store consistency questions are deferred, not solved.
- **AD-9 — User-defined SQL is a designed escape hatch.** The query operation binds parameters and runs caller SQL; the package does not sandbox it. Rationale: user-defined KPI SQL is a project requirement (ADR-0002); typed operations cover the safe agent-facing surface. Consequence: the trust boundary is documented; injection prevention obligations differ per surface (FR-10 vs FR-11).
- **AD-10 — Flat facade.** All operations are methods on the facade; no grouped accessor objects and no internal builders leak through the seam. Rationale: the seam is the facade; slicing it for consumers is wiring done on the server side. Consequence: the facade is the single place where engine ports are wired.
- **AD-11 — Caller-owned base ids with overwrite semantics.** Base datasets are named by the caller in the ingest input (required); ingesting again with the same id overwrites the stored table and keeps the id stable. Rationale: ingested datasets are domain entities the caller names (consistent with the caller-owned-semantics spirit of ADR-0001, narrowed to origins); overwrite honors the explicit-import philosophy with no hidden versioning. Consequence: reference ids identify operations, not data snapshots — after a re-ingest, existing derived references resolve against the new content (accepted).
- **AD-12 — Durable-by-default bases; session-scoped lineage with guarded session purge.** Every operation accepts an optional session key recorded per lineage node; ingested bases are durable across sessions by default and become session-purgeable only via an explicit session-bound (ephemeral) flag at ingest time. Purging by session deletes the session's derived nodes except those other sessions still depend on, and drops session-bound bases with no external dependents. Rationale: deleting a chat session must delete its references but never the operational data other sessions rely on; genuinely temporal uploads opt into cascade deletion. Consequence: the lineage store indexes by session; purge returns a deletion report; key-less (global) lineage is unaffected by session purges.

Interface shape agreed in conversation (smallest decision-rich representation; signatures indicative, not exhaustive):

```typescript
const data = new DataIntegration({ engines: { structured, vector }, lineageStore });
await data.initialize();

const base = await data.ingest(source, { id: "orders", tag, session, ephemeral }); // base DataReference (durable unless ephemeral)
const filtered = await data.filter(ref, conditions);       // derived DataReference (lineage-recorded)
const kpi = await data.aggregate(ref, aggregations);
const rows = await data.read(ref, { limit });              // { rows, schema, rowCount }
const derived = await data.query(ref, userSql, params);    // parameterized user SQL
const docs = await data.ingestDocuments(source, { collection });
const hits = await data.search(collection, text, { nResults });
await data.resolve(refOrId);                               // deterministic reconstruction (handle or id)
await data.executeScript(sql);                             // power feature: DDL/script against the structured store
await data.purge({ session });                             // guarded deletion of a session's references
await data.close();
```

## Affected areas

- **Package public API surface** — rewritten (narrowed to facade, config, reference types, input/result types).
- **Structured query execution** — rewritten (persistent base tables, lazy lineage materialization, single connection).
- **Reference and lineage management** — newly introduced (lineage store port, deterministic ids, reconstruction, purge).
- **Structured ingestion pipeline** — rewritten (parser registry, bulk insert, provenance origin tag).
- **Document ingestion and vector adapter** — rewritten behind the VectorStore port (extract, chunk, store, search).
- **Configuration** — modified (dead sections removed; engine and lineage options surfaced).
- **Operational DB import** — moved out of the package; recomposed on the server from public operations (fixes the current path mismatch as a side effect of relocation).
- **Server service wiring** — modified (factory and service context keep their roles; import lists and call shapes update: read instead of the two-step query-then-get-data, no per-call identifiers).
- **KPI query tooling** — modified at the call boundary only (one read call; parameter substitution and result formatting remain server-owned).
- **Test suite** — newly introduced for the kernel (in-memory adapters, SQL-inspecting fake, restart-cycle tests); existing parser tests carry over.
- **Package documentation** — rewritten (README, architecture reference, examples) to match the new seam and the checkpoint model.

## Testing decisions

- Highest useful seam: the facade, exercised against in-memory adapters for vector and lineage and DuckDB in-memory or a temp file for structured — the same seam consumers use. No lower seam is tested directly except parser units.
- A SQL-inspecting fake structured adapter captures executed SQL to verify parameter binding and absence of interpolation (AC-10).
- Checkpoint-cycle tests: create lineage, close, reopen, resolve, read (AC-01, AC-03); missing-base and unknown-reference failure tests (AC-04).
- Deterministic-id tests: identical re-derivation produces the same id and one lineage node (AC-02).
- Schema-validation tests: filter with unknown field rejected pre-execution (AC-05).
- Existing CSV parser, Excel parser, schema-mapping, and chunker tests carry over with the new types.
- Not tested (implementation details): internal class structure, the default lineage table schema, view-name generation.

## Verification

- Package unit tests (`bun test` inside the package): kernel suite per AC-01..AC-10, AC-12; parser suites for AC-11.
- Type checking per package under strict settings (`bun --filter=data-integration run check-types`); the repository root check-types failure is pre-existing and out of scope.
- Consumer compilation: the server package type-checks against the new surface with its updated wiring.
- Integration verification against real infra (docker compose up): one KPI end-to-end — ingest operational export via the relocated import composition, run a KPI's parameterized SQL through the facade, read results; and one document ingest + search cycle (AC-08).
- Manual verification: purge criteria behavior and health check output.
- Public-surface test (AC-12) runs in the package's unit suite.

## Decisions / references

- ADR-0001 (reference-based data layer) — partially superseded by ADR-0003; the amendment is written (see below).
- ADR-0003 (dataset checkpoints — lineage-backed references and session-scoped retention) — records AD-2, AD-3, AD-11, AD-12 and the durability model; authored before implementation start.
- ADR-0002 (configuration-driven KPI layer) — unaffected; its user-defined parameterized SQL requirement is preserved by FR-11.
- Project context document — boundaries and invariants preserved except "caller-owned semantics", updated by AD-3; reference definition extends to lineage-backed derived references.
- Conversation decisions (this session): rewrite direction and topology, ports with test fakes, read-path reshape, provenance model, dataset-checkpoint durability model, deterministic ids, retention, both engines day one, Bun-only, config layer deferred.
- Prior art consulted: current package architecture reference and examples; server KPI query tool and parameter substitution engine; operational DB import script.

## Unresolved decisions

1. **Lineage depth growth.** Long agent chains could grow lineage depth and resolution cost. Mitigation (occasional materialization of deep branches) is deferred until measured; no action in this effort.
2. **Session reference listing API.** The facade exposes purge by session, and the lineage store indexes by session; a facade method to enumerate a session's references is deferred until the orchestration effort needs it.
3. **Embedding configuration shape.** Custom embedding functions are accepted with a default fallback (FR-22); the configuration surface for embedding parameters (model, dimension) is left to implementation and may revisit the removed config section in scoped form.

Resolved during specification review (recorded for traceability): re-ingest collision = overwrite with stable caller-provided base id (AD-11); session-scoped purge with dependency guard, refined to durable-by-default bases with an opt-in session-bound (ephemeral) ingest flag (AD-12); custom embedding with default fallback (FR-22); ADR-0003 authored before implementation.

## Out of scope

- Dynamic configuration layer (file-per-subagent, file-per-KPI, id references, user SQL validation flow) — separate effort per decision.
- Postgres lineage adapter implementation (port only).
- Parquet/artifact export.
- Any hot-reload or file-watching capability.
- HTTP API routes and orchestration (server milestones).
- New ingestion formats (registry is built; additional formats are follow-ups).
- Multi-writer or multi-process DuckDB access.
- Free-form LLM SQL generation (permanently out of project scope).
