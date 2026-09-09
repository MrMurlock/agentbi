# Project

> This file is the durable high-level definition of the project. It is intentionally concise.

## Name

AgentBI (AgentBIv4)

## One-sentence objective

Build an AI agent (thesis project) that answers business-intelligence questions and produces reports over an operational dataset by selecting and executing pre-defined, configuration-driven KPIs instead of free-form SQL generation.

## Problem

Non-analysts cannot query operational systems directly, and an LLM writing arbitrary SQL is unreliable and unsafe. AgentBI constrains the LLM to a curated metric layer: 15 KPIs with fixed, parameterized SQL owned by 6 domain subagents, so answers are grounded in vetted queries and results carry visualization metadata.

## Users / stakeholders

- Thesis author (developer/maintainer of this repo).
- Thesis supervisor / evaluation committee (assesses design and results).
- End users (implicit): business users asking BI questions in natural language.

## Scope

### In scope

- KPI metric layer: 15 KPIs across 6 subagents (comercial, rentabilidad, inventario, abastecimiento, fulfillment, devoluciones), defined in `apps/server/config/kpis/kpi-config.yaml`.
- Configuration infrastructure: YAML loader, zod validation, SQL syntax validation, visualization mapping (explicit types only, no auto-recommendation).
- Data layer (`packages/data-integration`): DuckDB (structured) + ChromaDB (documents) with a reference-based API.
- KPI query tooling: parameter substitution, result formatting, tool schemas for agent integration.
- Agent orchestration via deepagents/LangGraph (subagent tool generation, orchestration) — designed, partially pending.
- Report layer: Executive (5 windows), Anomaly, and Analysis reports per the KPI×report design in `docs (deprecated)/kpi.md`.
- Observability infra (otel-collector, Zipkin) and local LLM serving (Ollama).

### Out of scope

- Free-form natural-language-to-SQL generation by the LLM.
- Frontend/dashboard application (visualization metadata is exported; no UI in this repo).
- Production deployment, multi-tenancy, auth beyond the basic `Session` model.
- KPIs the operational schema cannot compute rigorously (e.g. Inventory Accuracy, Service Level, satisfaction/loyalty metrics).

## Constraints

- Operational schema is fixed (`data_example/schema.sql`); KPIs must be derivable from it.
- Answers must come from the vetted KPI layer, not ad-hoc SQL (safety + reliability constraint).
- Visualization types are explicitly configured per KPI, never inferred.
- Local-first LLM default (`ollama:qwen3:4b`); cloud providers (OpenAI/Anthropic/Google) configured via env as alternates.
- Bun 1.3.x toolchain; single-machine dev setup with docker compose infra; Ollama requires an NVIDIA GPU.

## Success criteria

- The agent answers BI questions over the operational DB by selecting and executing the correct KPIs (correct subagent → KPI → parameters), returning data references with metadata.
- The agent can produce the three report classes (Executive, Anomaly, Analysis) combining KPIs from multiple subagents.
- All 15 KPIs are queryable end-to-end; new KPIs can be added by editing YAML only (no code changes).
- Evaluation can later verify KPI/evidence selection correctness (per the report architecture rationale).

## Current status

Prototype / thesis iteration. Milestones 1–3 of the integration plan are implemented (config infra, service wiring, KPI query tool). Milestones 4–8 (aggregation tools, dynamic subagent generation, visualization services, Hono API routes, orchestration, full test/docs) are designed but not yet built; `main.ts` initializes services but serves no HTTP.

## Current priorities

- Milestone 4: aggregation tooling over dataset references.
- Milestone 5: dynamic subagent tool/prompt generation and registration with deepagents.
- Milestones 6–7: visualization services, Hono API routes, subagent orchestration.
- Housekeeping: fix `biome.json` (Biome 1.x keys on Biome 2.x) and the root `check-types` cross-package `@/*` resolution; reconcile `db:ops:import` paths with `data_example/`.

## Related documentation

- `docs/CONTEXT.md` — domain vocabulary, architecture, boundaries, invariants.
- `docs/adr/` — durable architectural decisions.
- `AGENTS.md` — agent-facing repo instructions (commands, gotchas).
- `packages/data-integration/README.md` / `ARCHITECTURE.md` / `EXAMPLES.md` — data layer reference.
- `docs (deprecated)/kpi.md` — KPI/report design rationale (superseded as living docs, still the design source of truth).
- `docs (deprecated)/DATA_INTEGRATION_TOOLS_PLAN.md` — milestone plan being followed.
