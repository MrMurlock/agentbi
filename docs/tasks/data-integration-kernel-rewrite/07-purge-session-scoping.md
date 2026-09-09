# Task 07: Purge & session scoping

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 02, Task 03

## Objective

Implement explicit, criteria-based purge with session scoping: purge by session deletes the session's derived nodes under a dependency guard, deletes only explicitly session-bound (ephemeral) bases, drops their tables, and returns a full deletion report; purge by age or all cleans globally; unqualified purge calls are rejected.

## Requirements covered

- FR-16 (explicit criteria only; unqualified rejected; never automatic)
- FR-20 (session purge guard; durable-by-default bases; ephemeral eligibility; deletion report)
- AC-14

## Scope

### In scope

- Facade `purge(criteria)`: criteria = session key | age threshold | explicit all; unqualified calls rejected.
- Session purge: deletes the session's derived lineage nodes except nodes that live lineage in other sessions depend on (kept + reported with reason); deletes ephemeral-marked bases owned by the session only when no external dependents exist — dropping their tables with them; never touches unmarked (durable) bases regardless of session key.
- Global purge (age/all): removes bases and their lineage roots; dependents remain recorded and become unresolvable with the named missing-dependency error (Task 05's error path — verify interplay).
- Lineage store session indexing (completes FR-19's index requirement): enumerate nodes by session; dependency queries (which live nodes reference a candidate node).
- Purge result report: deleted references, dropped base tables, kept references with reasons.

### Out of scope

- Automatic eviction or startup hooks (forbidden by spec).
- Cascade option beyond the session guard semantics (spec: non-cascading outside session guard).
- Listing a session's references as a facade read API (spec unresolved #2 — deferred).
- Vector side (documents have no lineage).

## Implementation constraints

- Purge mutates only the lineage store and structured store's base tables — no view/session bookkeeping beyond that.
- Guard correctness is the crux: a kept node must be reported with the external-dependents reason; tests must cover shared-base, shared-derived, and self-owned cases.
- Purge during an active session with materialized views: after purging a base, in-session views derived from it become unresolvable on next resolution — acceptable and must surface the named error, not stale data.

## Acceptance criteria

- [ ] AC-01: Purge without criteria is rejected with an explicit error.
- [ ] AC-02: Given two sessions deriving from a shared durable base, purging session A deletes A's derived nodes, keeps the shared base (reported: external dependents), and session B's references remain fully resolvable.
- [ ] AC-03: A durable base ingested with a session key but without the ephemeral flag survives that session's purge (data + lineage intact).
- [ ] AC-04: An ephemeral-flagged base solely owned by session A is dropped — table and lineage node — when A is purged; A's derived nodes referencing it are deleted in the same purge; no missing-dependency orphans remain from A's own subgraph.
- [ ] AC-05: An ephemeral-flagged base that another session still depends on is kept and reported with the reason; the dependent session continues to resolve it.
- [ ] AC-06: Global purge by age removes expired bases and their lineage roots; a dependent derived reference then fails resolution with the missing-dependency error naming the purged base.
- [ ] AC-07: The purge result report enumerates deleted/dropped/kept with reasons, matching the actual store state (assert via store-level checks).

## Verification

- Unit tests against the real DuckDB engine + default lineage store (temp file) exercising multi-session scenarios; store-level assertions for actual deletion.
- Contract suite additions for the lineage store's session-index and dependency-query methods (both default store and memory fake must satisfy).
- Static: check-types, biome.

## Affected areas

- Facade (purge)
- Lineage store (session index, dependency queries, deletion)
- Structured store (base table drop)
- Session/provenance recording paths (consume existing fields; no new recording semantics)

## Notes

- The dependency guard is the safety-critical piece: prefer keeping-and-reporting over deleting when in doubt.
- Coordinate error taxonomy with Task 05's missing-dependency error (same class, same message contract).
