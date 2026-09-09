# Task 10: Package documentation rewrite

- Status: Done
- Spec: docs/specs/data-integration-kernel-rewrite.md
- Depends on: Task 09

## Objective

Rewrite the package's reference documentation to describe the final kernel surface and the dataset-checkpoint model — replacing documentation that describes the legacy architecture (including its now-incorrect claims about operations and lifecycle).

## Requirements covered

- Spec affected area: "Package documentation — rewritten (README, architecture reference, examples)"
- Terminology constraints: ingest (never absorb); deterministic (never idempotent) for references

## Scope

### In scope

- Package README: purpose, install/usage, quickstart (ingest → operate → read → resolve across restarts), config reference (env keys), public surface.
- Architecture reference: kernel/engine split, ports and adapters, lineage/checkpoint model (base vs derived, deterministic ids, reconstruction), session scoping and purge semantics, error taxonomy, testing approach (in-memory adapters, contract suites).
- Examples: updated end-to-end flows matching the real facade API — structured ingest + operate + read; restart/resume cycle; session purge with guard; document ingest + search; operational-import composition pattern (server-side).
- A cross-check that examples compile conceptually against the final surface (no legacy API shapes).

### Out of scope

- Project-level docs (CONTEXT.md vocabulary updates follow the implementation landing — tracked via ADR-0003's consequence note; do them only if explicitly requested here).
- Server-side documentation beyond the import composition example.
- The separate config-layer effort's docs.

## Implementation constraints

- English, matching repo docs conventions.
- Terminology per spec: "ingest" not "absorb"; "deterministic" not "idempotent" when describing references.
- Do not document unresolved/deferred items as features (lineage-depth mitigation, session listing API, embedding config shape).

## Acceptance criteria

- [ ] AC-01: All documented API usage matches the final public surface (every snippet's symbols exist post-Task 09).
- [ ] AC-02: The checkpoint model (base/derived, deterministic ids, reconstruction, purge guard, durability defaults) is documented accurately per spec and ADR-0003.
- [ ] AC-03: No stale claims from the legacy docs survive (e.g. getData on the operations interface, per-call agentId/operationId, temp-view-per-operation lifetime semantics).
- [ ] AC-04: Config/env reference lists exactly the implemented keys with defaults.

## Verification

- Manual review against the final surface and spec.
- Optional: extract code snippets into a throwaway type-check pass to catch drift (if cheap).

## Affected areas

- Package documentation (README, architecture reference, examples)

## Notes

- The legacy documentation is extensive (hundreds of lines); rewrite, don't patch — the architecture it describes no longer exists.
- CONTEXT.md vocabulary update is intentionally deferred to post-implementation housekeeping (it describes the live system, not plans).
