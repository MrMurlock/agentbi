# Project Context

> Shared language and compact project knowledge for agents. Keep this document concise.

## Ubiquitous language

**KPI**:
A vetted business metric defined declaratively (id, name, description, parameterized SQL, parameters, outputFormat, visualizationType) and owned by exactly one subagent. A KPI is never "just a number" — it resolves to a result with value/unit/period/dimensions/comparison/breakdown plus a visualization hint.
_Avoid_: metric (ambiguous with raw column aggregation), indicator, query.

**Subagent**:
A domain specialist (comercial, rentabilidad, inventario, abastecimiento, fulfillment, devoluciones) that owns a fixed set of KPIs and answers exactly one responsibility question (e.g. inventario: "do we have too much, too little, or the wrong inventory?"). Subagents are information providers, not report types.
_Avoid_: category, agent (ambiguous with the orchestrator).

**Report**:
A deliverable that combines KPIs from multiple subagents according to its purpose. Three classes exist: **Executive** (fixed structure, five windows: daily/weekly/monthly/quarterly/semester), **Anomaly** (fixed structure — anomaly, impact, evidence, possible cause, recommendation — triggered by a critical KPI event), and **Analysis** (fixed contract, user-defined objective, dynamic KPI selection).
_Avoid_: dashboard, category.

**Reference (DataReference / DocumentReference)**:
What data-integration operations return by default: a handle to a dataset or document, never raw rows. A **base** reference points to ingested data persisted in the DuckDB file (caller-named id, durable across sessions unless marked `ephemeral`); a **derived** reference is a recorded operation over other references and is reconstructible from lineage at any time. Agents operate on references; raw data is resolved deliberately via `read`.
_Avoid_: result set, table (it is not a schema table).

**Lineage (dataset checkpoint)**:
The persistent record of every derived reference: parents, operation, canonical parameters, provenance, session, schema. Derived results are never stored — resolving a reference replays one deterministic statement per lineage node over resolvable parents. Derived ids are deterministic (content hash), so identical derivations collapse and ids cited in old conversations always resolve to the same dataset.

**Origin provenance**:
The caller supplies an optional provenance tag (e.g. a subagent id) once, at ingest or at a root SQL query; every derived reference inherits it. There are no per-operation identifiers (`operationId` is gone); correlation comes from deterministic reference ids.

**Session key**:
An optional caller-supplied key recorded per lineage node — the performing context (e.g. a chat session id), not inherited. The lineage store indexes by session; purging a session deletes its derivations under a dependency guard and drops only explicitly `ephemeral` bases.

**Operational DB**:
The fixed e-commerce-style source schema (`data_example/schema.sql`, exported to `ops_db_export.xlsx`) imported into DuckDB by the server-side operational import (server composition over the package's public operations; the SQLite-dialect schema is translated, the XLSX export carries the data). All KPI SQL runs against those durable base references.

**MetricResult** (design term):
The presentation structure a KPI resolves to: metric, value, unit, period, dimensions, comparison, breakdown, visualization. Realized in code as `KPIQueryResult`/`FormattedKPIResult`; the name MetricResult comes from the design doc.

## Domain concepts

- Layer separation (design rationale in `docs (deprecated)/kpi.md`): the 15 KPIs are the **metric layer**, subagents are **domain specialization**, the three report classes are the **delivery layer**. Reports never own KPIs; they select them.
- The same KPI appears in all report classes with different roles: evidence (Anomaly), status/evolution (Executive), answer support (Analysis).
- An anomaly is not a KPI value alone: it is value + baseline + variation + persistence + impact + segmentation.
- A KPI's outputFormat (value, timeSeries, ranking, distribution, breakdown, comparison, matrix, table) determines its presentation, and its visualizationType (line, bar, heatmap, card, …) is configured explicitly.

## Architecture summary

- `apps/server` (Hono + LangChain/LangGraph/deepagents): entrypoint `src/main.ts` initializes services and loads KPI config; HTTP routes not wired yet.
  - `src/config/` — KPI YAML schema, `KPILoader` (zod + SQL validation, singleton), visualization mapping/validator.
  - `src/services/` — `ServiceContext` / `DataIntegrationFactory` singletons over data-integration.
  - `src/tools/` — KPI query tool (`KPIQueryTool`, tool schemas for agent integration), parameter substitution engine, result formatter.
  - `src/infra/` — env/config, Prisma (multi-file schema incl. LangGraph checkpoint tables).
  - Planned (Milestones 4–8): aggregation tools, dynamic subagent generation, visualization services, API routes, orchestrator.
- `packages/data-integration`: standalone data layer, agent-agnostic. Kernel (`DataIntegration` facade, types, ports), engines (DuckDB structured + Chroma vector + in-memory test adapters), ingestion (parser registry: CSV/Excel; document pipeline: PDF/TXT/MD → Chroma), and the lineage/checkpoint model (deterministic reference ids, lazy view reconstruction, session-scoped purge). See its `ARCHITECTURE.md` and `docs/adr/0003`.

## Boundaries

- `packages/data-integration` knows nothing about agents, LLMs, or KPIs. It is a generic reference-based data API; the server owns all BI semantics.
- KPI definitions live only in `apps/server/config/kpis/kpi-config.yaml`. Code reads and validates them; it never hardcodes a KPI.
- The LLM never writes SQL. It selects subagent → KPI → parameters; execution happens through the vetted tooling.
- Adding a KPI or subagent is a YAML change, not a code change.

## Invariants

- Every KPI query is parameterized (`:param` placeholders) and parameters are validated and substituted safely (injection prevention) before execution.
- Visualization type comes from configuration; the system never infers or recommends one.
- Data operations return references by default; raw data is resolved only deliberately.
- All 15 KPIs must be computable from the fixed operational schema — a KPI that cannot be rigorously computed is excluded, not approximated.
- A KPI belongs to exactly one subagent; reports may combine across subagents.
- No automatic data import at server startup; imports are explicit (`db:ops:import`, future API endpoints).

## Conventions

- Bun workspaces + Turborepo; package deps use `workspace:*`; `@/*` alias resolves only inside `packages/data-integration`.
- Biome: tabs, width 120, double quotes, semicolons, trailing commas; `useImportType` and unused imports/variables are errors.
- Docs are English; historical design docs in `docs (deprecated)/` are Spanish.
- Tests are colocated `__tests__` dirs, run with `bun test`.

## Operational notes

See `AGENTS.md` at the repo root for commands, test quirks (which suites hang), env/infra requirements, and known-broken tooling.

## Known constraints / traps

- `docs (deprecated)/` is superseded as a living-docs location but remains the source of truth for KPI/report design rationale — do not delete it.
- `data_example/` holds the operational schema + export used by the import script (script paths still point at `docs/` — see `AGENTS.md`).
- `docs/` is git-tracked as of 2026-09-08 (the bare `docs` ignore was removed intentionally).

## Decision index

See `docs/adr/` for rationale and alternatives.
