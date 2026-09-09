# Task 03: Typed operations — deterministic ids, lineage recording, injection safety

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 02

## Objective

Filter, aggregate, join, and sample over references through the facade, producing derived references with deterministic content-hash ids recorded as lineage nodes — with field-name validation against the reference schema, parameter-bound values, honored logical operators, and duplicate-derivation collapse.

## Requirements covered

- FR-05 (derived lineage nodes: parents, operation, canonical parameters, provenance inheritance, session key)
- FR-06 (deterministic ids; collapse on identical derivation)
- FR-10 (field allowlist + parameter binding; no interpolation of identifiers/values/pagination)
- FR-12 (provenance tag inherited by derived references; no per-operation correlation ids)
- FR-19 (session key recorded per node, not inherited, indexed)
- AC-02, AC-05, AC-10

## Scope

### In scope

- Facade operations: `filter`, `aggregate` (grouping + multi-aggregation incl. count/sum/avg/min/max/stddev, orderBy, limit), `join` (inner/left/right/full, multi-condition), `sample` (random/first/last, seed).
- SQL construction through the structured store port with bound parameters; field names validated against the parent reference's schema before any SQL executes; declared logical operators between filter conditions honored.
- Deterministic id derivation using Task 01's canonicalization + hash; identical re-derivation returns the existing reference (collapse, single lineage node).
- Lineage node recording per operation: parents, operation kind, canonical parameters, inherited provenance tag, per-node session key.
- View materialization for derived results within the session (view naming internal; deterministic per reference id).
- Provenance inheritance: derived tag = origin tag from parent lineage.

### Out of scope

- `describe`, `query` (user SQL), `read` on derived references — Task 04 (read already works for base refs).
- Resolution/reconstruction after restart — Task 05.
- Purge/session deletion — Task 07.
- Vector/document work — Task 06.

## Implementation constraints

- The SQL-inspecting structured fake from Task 01 is the primary safety verification seam: assert bound parameters and absence of caller-supplied values/unvalidated identifiers in SQL text.
- DuckDB engine must also pass the same operation tests with real execution (contract symmetry).
- Joins produce lineage nodes with two parents; id canonicalization must be order-stable for parent sets.

## Acceptance criteria

- [ ] AC-01: Each typed operation on a base reference returns a derived reference with correct schema and row count, verified against DuckDB's own semantics for the same computation on a known fixture.
- [ ] AC-02: Performing the identical operation twice (same parent, same parameters) yields the same derived reference id and exactly one lineage node.
- [ ] AC-03: A filter condition whose field is absent from the parent reference's schema is rejected before any SQL executes (asserted via the SQL-inspecting fake: no execution attempt).
- [ ] AC-04: The SQL-inspecting fake observes bound parameters for all values and no caller-supplied values, pagination numbers, or unvalidated identifiers interpolated into SQL text, across every typed operation and operator (incl. in/notIn lists, contains/startsWith/endsWith patterns, and both logical operators).
- [ ] AC-05: Derived references inherit the origin provenance tag; a supplied session key is recorded on the derived node itself (not inherited from parents).
- [ ] AC-06: Joins compose two parent references into a derived node with both parents recorded; join type variants produce correct row sets on a fixture.

## Verification

- Unit tests via the facade against the SQL-inspecting fake (safety/id/lineage assertions) and against the real DuckDB engine (semantic correctness on fixtures).
- Contract suite: operation behavior runs against both adapters through the shared suites.
- Static: check-types, biome.

## Affected areas

- Facade (typed operations)
- Query construction layer (rewritten: parameter-bound, validated)
- Lineage recording path
- Deterministic id derivation (consumes Task 01 contract)

## Notes

- This task retires the legacy QueryBuilder's string-concatenation approach entirely for the new tree; the legacy tree still exists until Task 09.
- tdd is a strong fit here: the fake-adapter SQL assertions and id-collapse behavior are precise red/green targets.
- Implementation discoveries recorded against the spec: (1) DuckDB view definitions cannot hold parameter placeholders — view materialization inlines canonically escaped literals (spec FR-10/AC-10 amended); (2) `random()` inside a view re-evaluates per read — sampling uses deterministic `hash()` ordering over a stable column + optional seed, making sample reads repeatable across reads and sessions; (3) derived schemas are introspected from materialized views where the engine supports it, with a static fallback; (4) `TABLESAMPLE`/`USING SAMPLE`/view `rowid` are unusable on views in this DuckDB version — "last" sampling is count+offset, "first"/"random" use bound/validated limits.
