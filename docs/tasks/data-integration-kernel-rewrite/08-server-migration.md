# Task 08: Server migration to the new surface

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 02, Task 03, Task 04, Task 05, Task 06, Task 07

## Objective

Migrate the server's consumers to the rewritten package surface: update the service factory/context wiring, move the operational-DB import out of the package into server-side composition (fixing the known path mismatch), and reshape the KPI query flow to resolve operational bases by id and use a single read call.

## Requirements covered

- FR-01 (consumer side of the narrow surface)
- Spec affected areas: server service wiring (modified), operational DB import (moved out, recomposed), KPI query tooling (call boundary only)
- AC-09, AC-13 (consumer benefits indirectly; verified in Task 11)

## Scope

### In scope

- Service factory/context: construct the new facade with DuckDB + Chroma engines and default lineage store from env config; initialize/close/healthCheck wiring preserved; public accessors adjusted to the new surface (facade-first; typed slices only where the server needs them).
- Operational-DB import recomposition (server-side): execute the operational schema script via the facade's script capability, then ingest each sheet of the XLSX export with caller-provided base ids matching the schema table names (durable by default — no session key, no ephemeral flag); fix the hardcoded path mismatch to the actual data location.
- KPI query tool: replace the two-step query-then-get-data flow with resolve(operational base id) → query(kpi SQL, params) → read; parameter substitution and result formatting remain server-owned and unchanged; no per-call agentId/operationId.
- Test-data importer: drop the documented getData workaround — use read; construct flows via resolve/ingest instead of hand-built reference objects.
- Server type-checks and its existing passing tests remain green.

### Out of scope

- Dynamic config layer (file-per-subagent/file-per-KPI) — separate effort.
- HTTP routes, orchestration, subagent generation.
- Package-internal changes beyond what migration exposes as missing (gaps go back to their kernel tasks, not patched ad hoc here).
- Removing legacy package code (Task 09).

## Implementation constraints

- The server must pass no config overrides it doesn't have (env-driven defaults stand); provenance tags/subagent mapping at this stage: pass the subagent identifier where the flow knows it, otherwise omit (optional by design).
- Keep the diff at the call boundary: no rewrites of KPI config loading, parameter substitution, or formatting logic.
- The server's env keys for the package (duckdb path, chroma host/port) must keep working through the new config (FR-18 merge semantics).

## Acceptance criteria

- [ ] AC-01: The server package type-checks against the new surface; no import of removed legacy symbols remains.
- [ ] AC-02: The recomposed operational import creates the schema's tables and ingests all export sheets as durable base references with schema-matching base ids; running it twice overwrites (id-stable), not duplicates.
- [ ] AC-03: The KPI query flow resolves an operational base by id, executes a parameterized KPI SQL, and returns formatted results via a single read call; results match the pre-migration formatting contract.
- [ ] AC-04: The test-data importer's previously-worked-around method now returns actual table data via read.
- [ ] AC-05: Server startup health check reports both engines; shutdown closes them cleanly (existing main.ts lifecycle unchanged).

## Verification

- Type check: `bun --filter=server run check-types` (or the package's script) — noting the pre-existing root-level cross-package tsc issue is out of scope.
- Server unit tests that don't require infra remain green (per AGENTS.md: run targeted files; avoid the known-hanging suites).
- Manual: run the recomposed import against a temp DuckDB file, execute one KPI end-to-end via the tool layer.

## Affected areas

- Server service wiring (factory, service context)
- KPI query tool (call boundary)
- Test-data importer
- Operational import composition (new, server-side)
- Environment/config bridging (unchanged keys)

## Notes

- This task completes the "migrate" phase; the package's legacy tree is deleted only in Task 09 after this lands.
- If migration exposes a kernel gap (e.g. a missing facade capability), fix it in the owning kernel task's scope and re-run its tests — do not hack around it server-side.
- The operational import is the first real consumer of resolve-by-id + query + read together — treat its manual run as an early integration probe (full infra verification is Task 11).
- Implementation decisions recorded: (1) the kernel `query` operation now accepts an **undefined parent** — a root lineage node per spec FR-12 ("root SQL query" origin), with the provenance tag supplied via options; the KPI tool uses this flow (the legacy fake `"temp"` reference is gone); (2) during T08 the server imports the package via the `data-integration/src/v2` subpath because the legacy barrel still owns the root — Task 09 flips these imports back to `data-integration`; (3) the server factory runs in `strictEngines` mode (both engines eager, Chroma required at startup — legacy parity); (4) the recomposed import defaults to `data_example/` paths, fixing the known path-mismatch housekeeping item; (5) `xlsx` was added to the server's dependencies (the import composition reads workbooks); (6) server `check-types` had 90 pre-existing errors before this task (untracked `tools/` with long-standing issues + the documented cross-package tsc problem) — after migration the count is 42 and all migrated files are error-free; the pre-existing errors are out of scope.
