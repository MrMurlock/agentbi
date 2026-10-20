# Project

> This file is the durable high-level definition of the project. It is intentionally concise.

## Name

AgentBI (AgentBIv4)

## One-sentence objective

Build an AI agent (thesis project) that answers business-intelligence questions and produces reports over an operational dataset by selecting and executing pre-defined, configuration-driven KPIs instead of free-form SQL generation.

## Problem

Non-analysts cannot query operational systems directly, and an LLM writing arbitrary SQL at query time is unreliable and unsafe. AgentBI constrains the LLM to a vetted metric layer: domain-organized KPIs with fixed, parameterized SQL, so answers are grounded in vetted queries and results carry visualization metadata. The metric layer itself is produced by the system: at boot an LLM proposes the domain catalogue from the imported data, then proposes KPIs against exactly that catalogue, each proposal's SQL is executed against the data, and only what returns rows is committed — so no KPI/SQL expertise is required per dataset. **The layer is machine-written and ships tracked** (`data/config/kpis/`: the hand-authored domain catalogue, the 27 KPI files and the generation log; the boot conf sits one level up, in the config folder `data/config/conf.yaml` — CONFIG_ROOT names the folder, all committed since 73f6306), so the first boot on a fresh clone **serves**; regeneration runs only through the two `--force-*` flags. **CONFIG_ROOT names the CONFIG FOLDER** (`data/config`); the layer is its derived `kpis/` subfolder and the conf reads from the folder, not the layer.

## Users / stakeholders

- Thesis author (developer/maintainer of this repo).
- Thesis supervisor / evaluation committee (assesses design and results).
- End users (implicit): business users asking BI questions in natural language.

## Scope

### In scope

- KPI metric layer: per-domain/per-KPI configuration under `data/config/kpis/` (6 fixed, committed domain files; **one machine-written file per KPI, and no hand-written KPI set**), owned by `packages/config`.
- Autonomous KPI generation: data context (relations, columns, statistics, observed value sets), LLM proposal per domain, execution-validated against the real data, targeted retry on the engine's own error text, committed through `ConfigLoader.write` (`packages/kpi-generator`). See `docs/adr/0004` (superseded) and `docs/research/server-adoption-blockers.md`.
- Configuration infrastructure: YAML layout reader/writer, zod validation, SQL syntax validation, explicit visualization types only (no auto-recommendation).
- Data layer (`packages/data-integration`): DuckDB (structured) + ChromaDB (documents) with a reference-based API.
- Agent orchestration via deepagents/LangGraph — **delivered**: the deepagents orchestrator, one subagent per catalogue domain keyed over the registry constant, and the redactor. **KPI query tooling is built and live:** the reference-native surface (`get_kpi`, `describe_reference`, `read_reference`, `filter_reference`, `aggregate_reference`, `join_reference`, `sample_reference`, `describe_database`, `list_kpis`, plus `search_company_context` and the redactor's `write_report`) executes through validated parameter binding.
- Report layer: Executive (5 windows), Anomaly, and Analysis reports per the KPI×report design in `docs (deprecated)/kpi.md`.
- Observability infra (otel-collector, Zipkin) and local LLM serving (Ollama).

### Out of scope

- Free-form natural-language-to-SQL generation by the LLM.
- Frontend/dashboard application — the repo DOES now carry `apps/frontend`, a SvelteKit SPA (mockup views + the real API client, served same-origin by the hono server in prod, Vite-proxy dev; see `docs/stories/frontend-01-mockup-views-and-seam.md` → `frontend-02-real-api-client.md` → `frontend-03-served-spa.md`), but building out the dashboard itself stays outside this project's scope (visualization metadata is exported).
- Production deployment, multi-tenancy, auth beyond the basic `Session` model.
- KPIs the operational schema cannot compute rigorously (e.g. Inventory Accuracy, Service Level, satisfaction/loyalty metrics).

## Constraints

- Operational schema is fixed (`data/import/schema.sql`); KPIs must be derivable from it.
- Answers must come from the vetted KPI layer, not ad-hoc SQL (safety + reliability constraint): the runtime LLM selects and parameterizes KPIs; it never writes SQL at query time. At generation time it may propose SQL, but a proposal reaches the config only after executing against the real data and returning rows. **This is a weaker bar than it looks**: DuckDB does not validate enum membership on a `VARCHAR` column, so a wrong `IN` list returns a plausible row count and passes. The generation parameters are most of the bar too — a pre-data date window rejected 16 of 21 candidates for a reason unrelated to the model.
- Visualization types are explicitly configured per KPI, never inferred.
- Cloud LLM for generation (OpenCode Zen endpoint, `OPENCODE_API_KEY`, model id a parameter); local-first via Ollama remains a configured alternate for the runtime. **The LLM runs at query time now** — every `ask()` is an orchestrator call plus per-delegation subagent calls (conf `llm.*`); generation-time SQL execution stays as described above.
- Bun 1.3.x toolchain; single-machine dev setup with docker compose infra; Ollama requires an NVIDIA GPU.

## Success criteria

- The agent answers BI questions over the operational DB by selecting and executing the correct KPIs (correct subagent → KPI → parameters), returning data references with metadata: **the reference-native tool surface does this** (`src/agents/tools/`, reachable through the REPL).
- The agent can produce the three report classes (Executive, Anomaly, Analysis) combining KPIs from multiple subagents: **partially delivered** — the redactor subagent + `write_report` and the tracked reporting skills exist; classes are request-driven end to end, no endpoints asserted.
- All KPIs in the deployed metric layer are queryable end-to-end; new KPIs enter via configuration files (no code changes), and the metric layer regenerates for a fresh dataset without human KPI/SQL expertise.
- Evaluation can later verify KPI/evidence selection correctness (per the report architecture rationale).

## Current status

Working prototype / thesis iteration. The metric layer is a two-package subsystem: `packages/config` (contract, reader, writer) and `packages/kpi-generator` (context, prompt, execution probe, retry, generation loop), with `apps/server` composing it and holding no metric-layer logic of its own. `bun run db:ops:import` performs the operational import and nothing else (generation lives in boot's two-rung ladder). The REPL (`bun run start -- --ask …`) serves answers end to end: orchestrator → domain subagent → the KPI surface's `get_kpi` → the layer's vetted SQL executed through bound parameters on the dataset-checkpoint data layer.

**A KPI's SQL now executes at generation time and at query time.** The generator's probe (`packages/kpi-generator/src/probe.ts`) binds real parameters to the candidate's `sqlQuery` and runs it through `data-integration`'s `probeQuery`, admitting it on `rowCount > 0`; every later `get_kpi` call executes the same vetted SQL again through `bindNamedParameters` (the one named→positional binder). And that admission bar is *weaker than it looks*: it cannot detect a filter that matches the wrong subset, because DuckDB does not validate enum membership on a `VARCHAR` column and returns a plausible wrong row count instead of an error. Generated ≠ verified — do not read "generated" as "verified".

`docs/specs/auto-kpi-discovery.md`, `docs/tasks/auto-kpi-discovery/`, the discovery pipeline itself, the knowledge map, the certifier and the manual verification script are all deleted; `docs/adr/0004` is superseded.

## Current priorities

- The two acceptance-bar questions generation cannot decide for itself remain: whether any check for the wrong-subset filter is worth adding, and how the query surface constrains parameters toward the data's real range.
- Milestones 8–9: visualization services and Hono API routes. The earlier milestones on this list are delivered — the KPI tool surface (agent-runtime-s2, `8cbb589`), aggregation tooling over dataset references (now the four flat derivation tools of the tool-surface swap), and subagent tool/prompt generation + registration with deepagents (agent-runtime-s3, `1d32acf`).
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
