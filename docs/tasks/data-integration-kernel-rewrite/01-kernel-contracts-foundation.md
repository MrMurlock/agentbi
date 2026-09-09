# Task 01: Kernel contracts & foundation

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: None

## Objective

Establish the new kernel skeleton of the rewritten package: reference and input/result types, engine and lineage ports, error taxonomy, configuration, deterministic id derivation, and in-memory test adapters — all compiling under the repository's strict TypeScript settings, coexisting with the untouched legacy implementation (expansion phase of expand–migrate–contract).

## Requirements covered

- FR-01 (surface shape — types only at this stage)
- FR-02 (ports + in-memory test adapters)
- FR-17 (error taxonomy)
- FR-18 (configuration)
- Constraint: strict TS for the new tree; Bun-only

## Scope

### In scope

- Kernel type contracts: base/derived `DataReference`, `DocumentReference`, lineage node shape (parents, operation kind, canonical parameters, provenance tag, session key, creation time, ephemeral marker for bases), operation input/result types, read result (rows + schema + rowCount).
- Ports: `StructuredStore`, `VectorStore`, `LineageStore`, parser registry contract (registered by source type).
- Error taxonomy: initialization, ingestion, operation, resolution (missing dependency / unknown reference), resource — all preserving the original cause.
- Configuration: defaults + environment variables + explicit overrides, validated at construction; the legacy unused embeddings section is NOT carried over.
- Deterministic id derivation for derived references: canonical parameter serialization + content hash; documented canonicalization rules.
- In-memory test adapters for all three ports (vector, lineage, structured) — the structured fake must record executed SQL and bound parameters (it is the SQL-inspecting adapter later tasks rely on).
- Per-port contract test suites (shared suites that both memory fakes and, later, real engines must pass).
- New tree type-checked under strict settings (strict + noUncheckedIndexedAccess); the legacy tree is excluded from check-types temporarily (documented) and remains importable untouched.

### Out of scope

- Any facade behavior wiring (facade comes with the ingestion slice).
- Real DuckDB/Chroma adapters.
- Typed operations, resolution, purge.
- Server-side changes.
- Deleting any legacy code.

## Implementation constraints

- Bun-only runtime; Bun file APIs allowed.
- Follow repo Biome conventions (tabs, width 120, double quotes, semicolons, trailing commas); `useImportType` errors.
- Existing dependencies only: `@duckdb/node-api`, `chromadb`, `xlsx`, `pdf-parse` (type-safe wrappers where the current code uses `any`).
- Legacy package surface must remain fully functional throughout this task (single consumer still imports it).

## Acceptance criteria

- [ ] AC-01: The new kernel tree type-checks under strict settings; the package's check-types script passes for the new tree while the legacy tree still runs under Bun.
- [ ] AC-02: Deriving an id twice from identical (parents, operation, canonical parameters) yields identical ids; any material difference in parameters yields a different id (property test with varied inputs, incl. parameter ordering equivalence under canonicalization).
- [ ] AC-03: Each in-memory adapter passes its port's shared contract suite; the structured fake exposes recorded SQL text and bound parameters for inspection.
- [ ] AC-04: Configuration rejects invalid values at construction, merges env overrides over defaults, and contains no embeddings section.
- [ ] AC-05: Each error category can be constructed and is distinguishable; original causes are preserved (cause chain observable).

## Verification

- Unit tests: id determinism property tests, config merge/validation, error taxonomy.
- Contract tests: shared per-port suites against in-memory adapters.
- Static: `bun --filter=data-integration run check-types` (new tree strict) and biome format/lint on the new tree.

## Affected areas

- Kernel type contracts (new)
- Port layer (new)
- In-memory test adapters (new)
- Package configuration (new tree; legacy untouched)
- Build/type-check setup (temporary exclusion of legacy tree)

## Notes

- This is the "make the change easy" prerequisite: every later task builds against these contracts.
- The canonicalization rules for id hashing are part of the architectural contract (spec AD-5) — implement and document them here so later tasks cannot drift.
- Do not resolve spec unresolved decisions here (none block this task).
