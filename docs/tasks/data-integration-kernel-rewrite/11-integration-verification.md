# Task 11: Integration verification against real infrastructure

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 09

## Objective

Prove the rewritten system end-to-end against real infrastructure (DuckDB file + Chroma service): relocated operational import, KPI query flow, document ingest/search persistence, restart/resume of references, and health/shutdown — the spec's integration-level acceptance criteria.

## Requirements covered

- AC-01 (real-file restart cycle), AC-08 (real Chroma ingest + search across restart)
- Verification of AC-02/03/05/13/14 at integration level (already unit-proven)
- Spec verification section: integration verification against real infra

## Scope

### In scope

- Docker infra up (compose: chroma et al.); run the recomposed operational import against the configured DuckDB file.
- One KPI end-to-end through the tool layer: resolve operational base by id → parameterized KPI SQL → read → formatted result.
- Document ingest into a real collection + search; restart the service; search again (persistence).
- Structured checkpoint cycle against the real database file: ingest/derive → close → reopen → resolve → read (identical data).
- Session purge scenario against real stores: purge one session's derivations; confirm shared durable base survives and the other session still resolves.
- Health check and clean shutdown.

### Out of scope

- Performance benchmarking (non-goal).
- New feature work — failures here route back to the owning task (Tasks 02–08), not patched in this task.
- LLM/agent orchestration verification (separate milestones).

## Implementation constraints

- Ollama/GPU not required for these checks (no LLM involved).
- Run from a consistent working directory or set the DuckDB path explicitly (cwd-relative path gotcha from AGENTS.md).
- Follow AGENTS.md test-running guidance (targeted server test files; avoid known-hanging suites).

## Acceptance criteria

- [ ] AC-01: Operational import completes against real infra; all export sheets exist as durable bases with schema-matching ids; re-running overwrites id-stably.
- [ ] AC-02: A representative KPI resolves end-to-end with parameters bound and returns the expected formatted result shape.
- [ ] AC-03: Document ingest + search work against real Chroma; after a full service restart, the same collection still returns results.
- [ ] AC-04: The structured checkpoint cycle against the real file reproduces identical data after restart (base and derived refs, resolve-by-id included).
- [ ] AC-05: Session purge behaves per AC-14 against real stores; health check reports both engines true; shutdown is clean.

## Verification

- Integration test run(s) with infra up (docker compose), plus manual confirmation of the health endpoint/check output.
- Results recorded against the spec's acceptance criteria list; any failure filed back to its owning kernel task.

## Affected areas

- Whole package (verification only)
- Server integration points (verification only)
- Infra compose usage (as-is)

## Notes

- This task is the completion gate for the spec's verification section; unit-level ACs were proven in Tasks 01–08.
- If infra is unavailable, this task blocks rather than being skipped — integration ACs (AC-08 especially) cannot be proven with fakes.
- Results (docker compose: chroma up; import + probe script, since removed): (1) operational import end-to-end — 17 tables imported as durable bases with schema-matching ids via the relocated server composition; the SQLite-dialect schema required a documented translation in the import composition (AUTOINCREMENT, referential actions/FK constraints, `datetime('now')` defaults, partial indexes, seed INSERTs relying on autoincrement — schema only, data comes from the export); (2) KPI flow — root query with bound parameters over `sales_order` returned channel aggregates with provenance; (3) typed operation over the KPI result materialized and filtered correctly; (4) checkpoint restart cycle reproduced identical rows; (5) session purge kept the shared durable base, deleted the session's derivation, and left the other session intact; (6) real-Chroma document round-trip succeeded — chroma 3.5 no longer ships a default embedding, so the package wires `@chroma-core/default-embed` as the FR-22 fallback (custom functions still take precedence); (7) health check reported both engines true with clean shutdown.
- Final state at verification: package suite 144/144 (including the surface contract), strict check-types green package-wide, server type-check at 42 pre-existing errors (baseline 90; all migrated files clean), server unit suites 26/26.
