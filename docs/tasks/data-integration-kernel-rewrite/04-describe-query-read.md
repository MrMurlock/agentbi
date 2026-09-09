# Task 04: Describe, user-defined SQL query, and full read

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 03

## Objective

Complete the structured operation set: per-field statistics (`describe`), parameter-bound user-defined SQL scoped to a reference (`query`) returning a derived reference, and `read` extended to derived references — one round trip for rows, schema, and row count.

## Requirements covered

- FR-09 (read on any reference, limit/offset — completes Task 02's partial coverage)
- FR-11 (user SQL with parameter binding; documented trust boundary; KPI SQL validation owned by the server)
- AC-06, AC-07

## Scope

### In scope

- `describe`: per-field statistics (count, null count, unique count, min, max, mean, median, stddev), optionally restricted to named fields; fields validated against the reference schema; returns statistics keyed by field alongside the reference.
- `query`: executes caller-provided SQL with parameter binding against the reference's relation; records a derived lineage node (operation kind: user SQL, canonical SQL + params); deterministic id per Task 01 canonicalization.
- `read` on derived references (in-session: view exists from Task 03 materialization).
- Trust-boundary documentation: query does not sandbox SQL (design decision AD-9).

### Out of scope

- Cross-session reconstruction of derived views — Task 05 (read of derived refs here assumes in-session materialization; where a view is absent, behavior defers to Task 05's resolution path — implement the delegation hook, not the engine).
- Purge, vector pipeline, server changes.

## Implementation constraints

- Same safety seam as Task 03 for parameter binding on `query` (values bound, never interpolated; the SQL text itself is caller-provided by design).
- Describe must not materialize full data through the facade path beyond what the store executes internally.

## Acceptance criteria

- [ ] AC-01: Describe on a known fixture returns per-field statistics matching DuckDB's own aggregate computations (count, null count, unique, min, max, mean, median, stddev); field restriction works; unknown fields rejected.
- [ ] AC-02: Query with parameters against a reference returns a derived reference; the SQL-inspecting fake confirms parameters were bound, and re-running the identical query+params collapses to the same reference id.
- [ ] AC-03: Read on a derived reference returns rows, its schema, and row count in one call; limit/offset honored; limit 0 returns zero rows without error.
- [ ] AC-04: Query SQL referencing a non-existent column fails with an operation error preserving DuckDB's message (no swallowing), and the failed operation records no lineage node.

## Verification

- Unit tests against the SQL-inspecting fake (binding, collapse) and the real DuckDB engine (semantic correctness on fixtures).
- Contract suite additions for describe/query/read where the port surface requires.
- Static: check-types, biome.

## Affected areas

- Facade (operation completion)
- Query construction layer (user-SQL path)
- Lineage recording path (user-SQL nodes)

## Notes

- The KPI tool's eventual flow (Task 08) is: resolve operational base by id → query with KPI SQL → read. Keep `query`'s lineage node shape amenable to that (sql + params in canonical parameters).
- Implement the "view absent → delegate to resolution" hook as a seam Task 05 fills; do not build reconstruction here.
