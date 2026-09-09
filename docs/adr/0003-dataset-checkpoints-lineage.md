# ADR-0003: Dataset checkpoints — lineage-backed references and session-scoped retention

- Status: Accepted
- Date: 2026-09-08
- Amends: ADR-0001 (partially supersedes "no query reconstruction" and redefines caller-owned semantics)

## Context

References in `packages/data-integration` were in-memory handles to DuckDB temp views. Temp views are session-scoped while the storage layer opens a new connection per operation, so a reference materialized by one operation was not guaranteed to resolve in the next. Worse for the product: chat sessions persisted via LangGraph checkpoints outlive the server process — on resume, a conversation holds references to datasets that no longer exist, and all derived work (filters, aggregations over an ingested base) is lost. Retention of stored data was unspecified.

The design goal: a reference that tracks the operations that produced it, so any reference can be rebuilt after a restart without duplicating data — "a checkpoint for datasets". Absorbed (ingested) base data must not change; derived data should never be stored twice.

## Decision

1. **Derived references are stored lineage records (dataset checkpoints), not materialized state.** Every structured operation that produces a reference records a lineage node: parent reference ids, operation kind, canonical parameters, provenance, session key, creation time. Derived results are never stored.
2. **Deterministic reference ids.** A derived reference's id is derived from its parents, operation, and parameters, so the same derivation always yields the same id and collapses onto the existing reference. Ids are stable across replays: a reference cited in an old conversation always resolves to the same dataset.
3. **Resolution is reconstruction.** Resolving a derived reference materializes a temp view from its lineage node — one deterministic statement per node, over parents resolved recursively — when the relation is absent from the current session. Base references resolve directly to their persisted tables.
4. **Base data: caller-owned id, persisted, overwrite on re-ingest.** Ingestion requires a caller-provided base id. Re-ingesting with the same id overwrites the stored table and keeps the reference id stable; derived references then resolve against the new content (ids identify operations, not data snapshots — accepted).
5. **Provenance redefined.** The caller supplies an optional provenance tag (e.g. subagent id) once at the origin; it is recorded in lineage and inherited by derived references. The per-operation `agentId`/`operationId` pair is removed (`operationId` eliminated entirely). This redefines ADR-0001's "caller-owned semantics": caller-owned now means the origin tag and base ids, not per-operation identifiers.
6. **Session-scoped retention with a dependency guard; bases durable by default.** Every operation accepts an optional session key recorded per lineage node (the performing context, not inherited). Ingested bases persist across sessions by default; a base becomes session-purgeable only via an explicit session-bound (ephemeral) flag at ingest time. Purge always requires explicit criteria: by session (deletes the session's derived nodes except those other sessions still depend on; drops ephemeral bases with no external dependents, tables included), by age, or explicitly all. Nothing evicts or imports automatically.
7. **Lineage store is a port.** Default implementation: metadata tables inside the same DuckDB database file as the data (one durable artifact, transactional). A Postgres adapter (alongside LangGraph checkpoints) can be added later without kernel changes.
8. **Both engines remain day one; the kernel gains in-memory test adapters**, making the core testable without docker infrastructure.

## Alternatives considered

- **Persistent materialized result per operation (hybrid tables):** rejected — duplicates derived data on disk and needs its own GC; lineage gives reconstruction without storage.
- **Lineage-only replay without persistent bases:** rejected — ingested bases must persist anyway for reconstruction to work; replay-only saves nothing and adds resume latency.
- **Parquet artifact per reference:** rejected as the core model (per-op file I/O, separate metadata store); portable export can be added later as a feature.
- **Ephemeral references (status quo, fixed connections):** rejected — resumed sessions lose references, the original pain.
- **Session purge without a dependency guard:** rejected — references shared across sessions (bases, refs handed between subagent sessions) would silently break other sessions.

## Consequences

### Positive

- Resumed chat sessions resolve references via reconstruction; no manual re-ingest or re-query.
- No derived-data duplication; disk holds only ingested bases and tiny lineage rows.
- Deterministic ids make references stable identifiers for agents, configs, and chat history.
- Lineage doubles as audit: the orchestrator can answer "which subagent produced what, from which base, in which session".
- Kernel testability without infrastructure.

### Negative / trade-offs

- Reference ids identify operations, not snapshots: overwriting a base changes what existing derived references resolve to.
- First access after a restart pays reconstruction (one statement per lineage node, recursive; chains are short in practice).
- Lineage depth growth in long agent chains is accepted until measured (mitigation deferred).
- The document/vector side stays lineage-free: the vector store owns persistence; dataset checkpoints apply to the structured side only.
- Project context vocabulary must be updated when the rewrite lands (Reference definition, caller-owned semantics entry, session key term).

## Related

- ADR-0001 (reference-based data layer — amended by this decision)
- ADR-0002 (configuration-driven KPI layer — user-defined parameterized SQL preserved as the `query` escape hatch)
- `docs/specs/data-integration-kernel-rewrite.md` — implementation contract
