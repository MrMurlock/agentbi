# agentbiv4

AgentBI: an AI agent that answers BI questions over operational data. The
metric layer — the KPI catalogue and their definitions — is declarative YAML
validated by `packages/config`, produced where absent by paid LLM generation
(`packages/kpi-generator`), and executed over a dataset-checkpoint data layer
(`packages/data-integration`). The agent that serves questions is the server
app's REPL.

## What it is

- **The metric layer** (`apps/server/config/kpis/`): a tracked, hand-authored
  domain catalogue over machine-written KPI files, one per KPI, parameterized
  SQL per KPI.
- **The agent layer** (`apps/server/src/agents/`): a `deepagents` orchestrator
  plus one subagent per catalogue domain, each carrying the six read-only
  reference-native KPI tools plus `search_company_context`; a redactor subagent
  writes reports (`write_report`). Skills: tracked `skills/{analysis,reporting}`
  groups. Prompts are tracked `.md` templates.
- **The entry point**: the server's REPL (`bun run start`), or a one-shot
  `bun run start -- --ask "<question>"`. No HTTP server yet.

## Quickstart

```bash
bun install
bun run infra:start                       # postgres + chromadb (+ ollama, NVIDIA GPU)

# Configure the boot config (REQUIRED; ships tracked on a fresh clone — the
# example is the copy source for NEW installs; its guard fails before mkdir):
cp apps/server/config.example/conf.example.yaml apps/server/config/kpis/conf.yaml
$EDITOR apps/server/config/kpis/conf.yaml
cp apps/server/.example_env apps/server/.env && $EDITOR apps/server/.env

bun run db:ops:import                     # operational data into DuckDB (optional)
bun run db:docs:import                    # company-context docs into Chroma (RAG)

cd apps/server
bun run start                             # interactive REPL session
bun run start -- --ask "how many orders?" # one question, answer on stdout
```

Layer regeneration overrides: `--force-kpi-gen` (re-run KPI generation) and
`--force-domain-gen` (cascade: archive both directories pre-clear and
regenerate the whole layer). Both are `bun run start --` flags.

## Layout

- `apps/server/` — the server app: boot's two-rung layer ladder, the agent
  runtime + tools + prompts + REPL. See its [README](apps/server/README.md).
- `packages/config/` — the metric layer's contract, reader and writer.
- `packages/kpi-generator/` — the metric layer's LLM half (Stage A catalogue
  fallback + Stage B KPI generation).
- `packages/data-integration/` — the agent-agnostic dataset-checkpoint data
  layer (DuckDB + ChromaDB), incl. the company-context RAG import.
- `docs/` — project knowledge: `CONTEXT.md`, `adr/`, `specs/`, `stories/`
  (delivery cards incl. the agent-runtime series S1–S4), `research/`.

## Tests

```bash
bun run test                    # all four workspace packages, no CI, no linter
bun --filter=<pkg> run test     # one package (always write `run`)
```

Requirements: Bun 1.3.x (never npm/pnpm); `.env` from
`apps/server/.example_env`; `bun run infra:start` before anything that opens
the data layer. See [AGENTS.md](AGENTS.md) for the agent-facing deep guide and
the known-broken tooling (`format`/`lint` are no-ops or broken).
