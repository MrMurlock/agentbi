# ADR-0002: Configuration-driven KPI layer with parameterized SQL and explicit visualization types

- Status: **Superseded in part** — see *What reversed this* below
- Date: 2026-09-08
- Superseded in part by: ADR-0004 (2026-09-16, itself now superseded)

## What reversed this, and what did not

**Reversed — do not follow these clauses:**

- The monolithic `apps/server/config/kpis/kpi-config.yaml` (line 12). Superseded by ADR-0004's
  multi-file layout, and that layout is now owned by `packages/config`: `domains/<id>.yaml` plus
  `kpis/<id>.yaml`, one file per domain and per KPI. The file named at line 12 no longer exists.
- `KPILoader` with `visualization-mapping.ts` (line 16) and a default-path lookup. `KPILoader` is
  deleted. The reader is `ConfigLoader` in `packages/config`: `get()` and `write()`, memoized with
  **no `reload`, no singleton, no default path and no eleven accessors** — a caller constructs it
  with the root it owns. `visualization-mapping.ts` is deleted, and with it the `VisualizationValidator`
  block; visualization types are still declared per KPI and still never inferred, so the *decision*
  survives even though the validator does not.
- `parameter-substitution.ts` (line 43) as the safe execution path. **Deleted, not moved.** Nothing in
  the repository validates or substitutes KPI parameters today. The invariant it protected — every
  query parameterized, validated and injected-safely — is still the intent, and is currently
  **unenforced in code**; it must be rebuilt with the KPI tool surface.

**Still authoritative — this ADR remains the reason for the system's shape:**

- The runtime **selects and parameterizes a vetted KPI**; it never writes SQL at query time. This is
  the core safety claim and nothing in ADR-0004 or its successor reverses it.
- Visualization type comes from configuration and is never inferred or auto-recommended (line 14,
  and the *Auto-recommended visualization types* alternative at line 29). The generator writes these
  values; it does not decide them.
- A KPI change is a configuration change, not a code change (line 17).
- KPIs the operational schema cannot support rigorously stay out of the layer (line 35).

**Why this note rather than a bare "superseded":** ADR-0004 superseded ADR-0002's file format and
loader, and then the extraction superseded ADR-0004 entirely. A reader who found only the word
"superseded" would be right to discard the runtime-selection model and the visualization decision with
it, and both are still the reason the project is shaped this way.

## Context

The agent must answer BI questions reliably. Deciding per-question how to compute a metric (via LLM-generated SQL) is unsafe and irreproducible, and choosing chart types on the fly produces inconsistent output. The operational schema is fixed and supports exactly 15 rigorously computable KPIs across 6 domains (comercial, rentabilidad, inventario, abastecimiento, fulfillment, devoluciones).

## Decision

Define all KPIs declaratively in `apps/server/config/kpis/kpi-config.yaml`:

- Each KPI has an id, name, description, **parameterized SQL** (`:param` placeholders), typed parameters, an `outputFormat` (value, timeSeries, ranking, distribution, breakdown, comparison, matrix, table), and an **explicit** `visualizationType`.
- KPIs are grouped under exactly one owning **subagent** per domain.
- `KPILoader` validates the YAML with zod and syntax-checks the SQL at startup; visualization types are validated/mapped (`visualization-mapping.ts`), never inferred.
- Adding or changing a KPI is a YAML-only change; no code edits.

## Alternatives considered

### Hardcoded KPI tools per subagent

Rejected: every metric change is a code change; no single auditable artifact of the metric layer.

### LLM-generated SQL per question

Rejected: non-reproducible, unsafe, un-auditable; conflicts with the vetted-metric-layer concept.

### Auto-recommended visualization types

Rejected (explicit user preference for the thesis): visualization choice must be deterministic and traceable to configuration.

## Rationale

A fixed, validated metric layer makes agent behavior evaluable — the thesis can later assess whether the agent selects the correct KPI, parameters, and evidence. Startup validation (zod + SQL syntax) catches config drift before the agent runs. The KPI set deliberately excludes indicators the schema cannot support rigorously (Inventory Accuracy, Service Level, satisfaction/loyalty).

## Consequences

### Positive

- Auditable, reproducible metric definitions in one file.
- Extension by configuration only.
- Safe execution path: parameters validated and substituted with injection prevention (`parameter-substitution.ts`).

### Negative / trade-offs

- Questions outside the 15 KPIs cannot be answered exactly (mitigated by planned aggregation tooling over references).
- YAML complexity grows with parameters; mitigated by schema validation and tests.
- SQL is bound to the fixed operational schema; schema changes require KPI review.

## Related

- `docs (deprecated)/kpi.md` (KPI/report design rationale)
- ADR-0001 (reference-based data layer)
- ADR-0004 (auto-discovered KPI layer) — superseded in turn; the current state is recorded in `docs/research/server-adoption-blockers.md` and the change itself in `docs/stories/kpi-generation-package.md`
