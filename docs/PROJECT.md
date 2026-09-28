# Project

> This file is the durable high-level definition of the project. It is intentionally concise.

## Name

AgentBI (AgentBIv4)

## One-sentence objective

Build an AI agent (thesis project) that answers business-intelligence questions and produces reports over an operational dataset by selecting and executing pre-defined, configuration-driven KPIs instead of free-form SQL generation.

## Problem

Non-analysts cannot query operational systems directly, and an LLM writing arbitrary SQL at query time is unreliable and unsafe. AgentBI constrains the LLM to a vetted metric layer: domain-organized KPIs with fixed, parameterized SQL, so answers are grounded in vetted queries and results carry visualization metadata. The metric layer itself is produced by the system: at boot an LLM proposes the domain catalogue from the imported data, then proposes KPIs against exactly that catalogue, each proposal's SQL is executed against the data, and only what returns rows is committed — so no KPI/SQL expertise is required per dataset. **The layer is machine-only, generated, and untracked** — nothing in it is committed and the whole root arrives empty, so the first boot is a paid generation run and every boot after it skips.

## Users / stakeholders

- Thesis author (developer/maintainer of this repo).
- Thesis supervisor / evaluation committee (assesses design and results).
- End users (implicit): business users asking BI questions in natural language.

## Scope

### In scope

- KPI metric layer: per-domain/per-KPI configuration under `apps/server/config/kpis/` (6 fixed, committed domain files; **one machine-written file per KPI, and no hand-written KPI set**), owned by `packages/config`.
- Autonomous KPI generation: data context (relations, columns, statistics, observed value sets), LLM proposal per domain, execution-validated against the real data, targeted retry on the engine's own error text, committed through `ConfigLoader.write` (`packages/kpi-generator`). See `docs/adr/0004` (superseded) and `docs/research/server-adoption-blockers.md`.
- Configuration infrastructure: YAML layout reader/writer, zod validation, SQL syntax validation, explicit visualization types only (no auto-recommendation).
- Data layer (`packages/data-integration`): DuckDB (structured) + ChromaDB (documents) with a reference-based API.
- Agent orchestration via deepagents/LangGraph (subagent tool generation, orchestration) — designed, pending. **KPI query tooling is absent:** the tool surface (KPI query tool, parameter substitution, result formatting) was deleted and must be rebuilt, not ported.
- Report layer: Executive (5 windows), Anomaly, and Analysis reports per the KPI×report design in `docs (deprecated)/kpi.md`.
- Observability infra (otel-collector, Zipkin) and local LLM serving (Ollama).

### Out of scope

- Free-form natural-language-to-SQL generation by the LLM.
- Frontend/dashboard application (visualization metadata is exported; no UI in this repo).
- Production deployment, multi-tenancy, auth beyond the basic `Session` model.
- KPIs the operational schema cannot compute rigorously (e.g. Inventory Accuracy, Service Level, satisfaction/loyalty metrics).

## Constraints

- Operational schema is fixed (`data_example/schema.sql`); KPIs must be derivable from it.
- Answers must come from the vetted KPI layer, not ad-hoc SQL (safety + reliability constraint): the runtime LLM selects and parameterizes KPIs; it never writes SQL at query time. At generation time it may propose SQL, but a proposal reaches the config only after executing against the real data and returning rows. **This is a weaker bar than it looks**: DuckDB does not validate enum membership on a `VARCHAR` column, so a wrong `IN` list returns a plausible row count and passes. The generation parameters are most of the bar too — a pre-data date window rejected 16 of 21 candidates for a reason unrelated to the model.
- Visualization types are explicitly configured per KPI, never inferred.
- Cloud LLM for generation (OpenCode Zen endpoint, `OPENCODE_API_KEY`, model id a parameter); local-first via Ollama remains a configured alternate for the runtime. The LLM is contacted only at generation time, never at query time.
- Bun 1.3.x toolchain; single-machine dev setup with docker compose infra; Ollama requires an NVIDIA GPU.

## Success criteria

- The agent answers BI questions over the operational DB by selecting and executing the correct KPIs (correct subagent → KPI → parameters), returning data references with metadata. **Not yet buildable: the tool surface that selects and executes KPIs was deleted.**
- The agent can produce the three report classes (Executive, Anomaly, Analysis) combining KPIs from multiple subagents.
- All KPIs in the deployed metric layer are queryable end-to-end; new KPIs enter via configuration files (no code changes), and the metric layer regenerates for a fresh dataset without human KPI/SQL expertise.
- Evaluation can later verify KPI/evidence selection correctness (per the report architecture rationale).

## Current status

Prototype / thesis iteration. The metric layer is a two-package subsystem: `packages/config` (contract, reader, writer) and `packages/kpi-generator` (context, prompt, execution probe, retry, generation loop), with `apps/server` composing it and holding no metric-layer logic. `bun run db:ops:import` performs the operational import and then generates KPIs; `main.ts` reads the layer and serves nothing yet.

**`apps/server` contains no code path that executes a KPI, and nothing serves one.** The query tool, the parameter-substitution engine (the injection-prevention and type-validation layer) and the result formatter (7 output formats) were deleted, not unwired, because their only implementation lived in the app being replaced. The tool surface must be rebuilt; the specification is the *Next delivery* section of `docs/stories/kpi-generation-package.md`, and the current state — including the type-error baseline, the repository's broken tooling, and the decisions the rebuild must make — is recorded in `docs/research/server-adoption-blockers.md`.

**The narrower claim matters, so it is stated rather than left to the wider one above.** A KPI is executed exactly once in its life, and by the *generator*, not by a server: `packages/kpi-generator/src/probe.ts` binds real parameters to the candidate's `sqlQuery` and runs it through `data-integration`'s `probeQuery`, which wraps it in an outer `COUNT(*)`, admitting it on `rowCount > 0`. So every KPI in the layer has been executed once and passed that bar — and that bar is *weaker than it looks*: it cannot detect a filter that matches the wrong subset, because DuckDB does not validate enum membership on a `VARCHAR` column and returns a plausible wrong row count instead of an error. A rebuild must not read "generated" as "verified".

`docs/specs/auto-kpi-discovery.md`, `docs/tasks/auto-kpi-discovery/`, the discovery pipeline itself, the knowledge map, the certifier and the manual verification script are all deleted; `docs/adr/0004` is superseded.

## Current priorities

- **Rebuild the KPI tool surface** (query tool, parameter validation, result formatting) on top of `ConfigLoader`. This is the blocking gap: nothing can answer a question until it exists.
- Decide the two acceptance-bar questions that generation cannot decide for itself: whether any check for the wrong-subset filter is worth adding, and how a query surface constrains parameters toward the data's real range.
- Milestone 6: aggregation tooling over dataset references.
- Milestone 7: subagent tool/prompt generation and registration with deepagents, from the committed domain catalogue.
- Milestones 8–9: visualization services, Hono API routes, subagent orchestration.
- Housekeeping: migrate `biome.json` (1.9.4 keys on a 2.5.8 CLI — nothing is currently linted or format-checked), and delete the vacuous `@/*` alias from `packages/data-integration/tsconfig.json`.

## Related documentation

- `docs/CONTEXT.md` — domain vocabulary, architecture, boundaries, invariants.
- `docs/adr/` — durable architectural decisions. `0002` and `0004` are both superseded; each mark names what reversed it.
- `docs/stories/` — delivery cards for structural changes.
- `docs/research/` — time-bounded research notes; `server-adoption-blockers.md` is the state record for the metric layer's server adoption.
- `AGENTS.md` — agent-facing repo instructions (commands, gotchas).
- `packages/data-integration/README.md` / `ARCHITECTURE.md` / `EXAMPLES.md` — data layer reference.
- `docs (deprecated)/kpi.md` — KPI/report design rationale (superseded as living docs, still the design source of truth).
- `docs (deprecated)/DATA_INTEGRATION_TOOLS_PLAN.md` — milestone plan being followed.
