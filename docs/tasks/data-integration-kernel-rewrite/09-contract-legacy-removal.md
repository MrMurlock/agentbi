# Task 09: Contract — final surface, legacy removal, whole-package strictness

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 08

## Objective

Flip the package's public entry to the new facade and delete the legacy implementation tree, closing the expand–migrate–contract cycle: the public surface enumerates exactly the facade, configuration, reference types, and input/result types; the whole package type-checks under strict settings with the historical exception removed.

## Requirements covered

- FR-01 (full public surface)
- AC-12 (public-surface test)
- Constraint: strict TypeScript across the package (end the legacy exception)

## Scope

### In scope

- Root public entry re-exported from the new kernel surface; subpath exports for engines/adapters per the internal-split decision (AD-1).
- Deletion of the legacy implementation (legacy facade, managers, operations, query builder, reference manager, old ingestion pipeline, old config sections) — nothing imports it anymore after Task 08.
- Removal of the temporary check-types exclusion; whole-package strict type-checking.
- Public-surface test: enumerate the package's exports and assert the exact allowed set (facade class + config + reference/input/result types).
- tsconfig/package manifest cleanup reflecting the final structure.

### Out of scope

- Documentation rewrite (Task 10).
- Any behavior change — this task is structural only; all behavior tests must remain green untouched.

## Implementation constraints

- The server must not require changes in this task (Task 08 already migrated it); if the flip breaks the server, the flip is wrong.
- Public surface set must match the spec's interface sketch (facade methods incl. resolve/executeScript/purge; no grouped accessors, no leaked internals).

## Acceptance criteria

- [ ] AC-01: Importing the package exposes exactly the allowed surface; the enumeration test passes (AC-12).
- [ ] AC-02: No legacy implementation code remains in the package; a repo-wide search finds no imports of removed symbols.
- [ ] AC-03: The whole package type-checks under strict settings (strict + noUncheckedIndexedAccess) with no temporary exclusions left.
- [ ] AC-04: All kernel test suites from Tasks 01–07 remain green after the flip (no behavior change).

## Verification

- Public-surface enumeration test (unit).
- Whole-package check-types + biome.
- Full package test suite run.
- Server targeted tests re-run to confirm no consumer breakage.

## Affected areas

- Package public API (entry flip)
- Legacy implementation tree (deleted)
- Build/type-check configuration (finalized)

## Notes

- This is the "contract" step: expand (Tasks 01–07), migrate (Task 08), contract (here).
- Keep the subpath export list minimal and intentional; subpaths are a structural contract per AD-1.
- Implementation decisions recorded: (1) the package gained an `exports` map (`.`, `./*`) plus a `types` field — the legacy root import never type-resolved under tsc (part of the pre-existing server errors); (2) the root barrel exports the facade, config, references/types, errors, parser registry, and in-memory test adapters; engine adapters live behind subpaths per AD-1 and internal SQL/id helpers no longer leak (enforced by the surface test); (3) the misleading `--target=node` build script and the package-level `db:ops:import` script were removed (Bun-only decision; import lives in the server); (4) whole-package strict type-checking is active with no legacy exclusions.
