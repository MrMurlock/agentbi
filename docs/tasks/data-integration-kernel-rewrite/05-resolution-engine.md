# Task 05: Resolution engine — dataset checkpoints across restarts

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 02, Task 03

## Objective

Make references resolvable by handle or by persisted id, reconstructing derived views from lineage when absent from the current session — so references cited in a resumed session resolve again after a full restart, with precise failure modes for unknown references and purged dependencies.

## Requirements covered

- FR-07 (resolution semantics: base → persisted table; derived → lazily materialized from lineage)
- FR-08 (recursive parent resolution, single deterministic statement per node, missing-dependency and unknown-reference errors)
- AC-01 (full restart cycle), AC-03, AC-04

## Scope

### In scope

- Facade `resolve(ref | id)`: returns a reference with schema/rowCount/provenance populated; for derived refs absent from the session, rebuilds the view from its lineage node (one deterministic statement) over parents resolved recursively; caches the session view.
- Resolution by id string for both base and derived references (lineage-store lookup by id) — the entry point for resumed sessions and for consumers looking up operational bases by caller-provided id.
- Failure modes: unknown id → unknown-reference error; lineage present but parent unresolvable (e.g. purged base) → missing-dependency error naming the missing parent reference.
- Restart-cycle behavior: create lineage → close → reopen → resolve → read returns identical data.
- Integration with Task 04's delegation hook (view-absent path).

### Out of scope

- Purge (Task 07) — but resolution must surface purge-created missing dependencies with the named error.
- Deep-lineage materialization optimizations (spec unresolved: deferred until measured).
- Vector/document side (lineage-free by design).

## Implementation constraints

- Reconstruction executes one statement per node against already-resolvable parents; no data copying, no derived persistence.
- Resolution must not mutate lineage (reconstruction is read-side).
- Lineage store must support id lookup efficiently (index by id; Task 02's default store provides it).

## Acceptance criteria

- [ ] AC-01: A reference created in a prior run (lineage persisted, no live view) resolves after a full close/reopen cycle and reads back identical data — for chains of depth ≥ 3 (base → filter → aggregate → filter).
- [ ] AC-02: Resolving by id string alone (no handle in memory) returns the reference with schema, row count, and inherited provenance; works for base ids and derived ids alike.
- [ ] AC-03: Resolving an id absent from lineage raises the unknown-reference error.
- [ ] AC-04: Resolving a derived reference whose base table was removed (simulated by direct store deletion, pending Task 07's purge) raises the missing-dependency error naming the missing parent id.
- [ ] AC-05: Reconstruction of an already-materialized session view is a no-op reuse (observable: no SQL executed for the node on second resolve within a session).

## Verification

- Unit/integration tests against DuckDB temp-file engine + default lineage store: the close/reopen cycle is the core test (real persistence, no mocks for the cycle).
- SQL-inspecting fake: confirms reconstruction issues exactly one statement per missing node.
- Static: check-types, biome.

## Affected areas

- Resolution engine (new)
- Facade (resolve)
- Lineage store lookup path (id index)
- Structured store (view materialization support)

## Notes

- This is the payoff task for the whole checkpoint model (ADR-0003) — the close/reopen/read-back test suite is its centerpiece.
- Keep reconstruction deterministic: identical lineage + identical base data → identical result (that determinism is what makes old chat-message ids trustworthy).
