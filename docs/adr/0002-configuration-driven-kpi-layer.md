# ADR-0002: Configuration-driven KPI layer with parameterized SQL and explicit visualization types

- Status: Accepted
- Date: 2026-09-08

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
