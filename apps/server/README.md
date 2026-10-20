# AgentBI server

The AgentBI app: a BI question-answering agent over operational data. The
**default entry is the API server** — hono over `Bun.serve`, authenticated
REST for sessions and messages, one SSE stream per run, reports/plots serving,
on `PORT` (default 3000) behind the `AGENTBI_API_TOKEN` bearer token
(`src/server/serve.ts`; `/api/health` needs no token). `bun run start --
--cli` is the REPL, and `--ask "<question>"` is its one-shot shape; both
entries run the same composition in `src/main.ts`.

## Run

```bash
bun install
bun run infra:start        # postgres + chromadb (+ ollama with an NVIDIA GPU)

# The metric layer ships TRACKED: conf.yaml at ../../data/config/conf.yaml
# (the CONFIG FOLDER, required for boot) and the derived layer at
# ../../data/config/kpis/; config.example/ is the copy source for NEW
# installs, and the guard reads the conf before creating anything. For the
# full per-entry-mode required-key table see the root README (§Configuración).
cp ../../.example_env ../../.env && $EDITOR ../../.env
ln -s ../../.env .env   # one-time dev setup (untracked; the symlink makes
                        # Bun's cwd load in apps/server reach the root file)

# Operational data (optional; defaults to ../../data/import/, untracked):
bun run db:ops:import       # ingests the ops schema + xlsx into DuckDB

bun run start                       # API + SSE server (the default)
bun run start -- --cli              # interactive REPL session
bun run start -- --ask "how many orders?"   # one question, then exit
bun run start -- --force-kpi-gen    # re-run KPI generation (rung 2 only)
bun run start -- --force-domain-gen # cascade: archive the layer, regenerate all
```

## How boot works

`boot()` runs a **two-rung ladder**, once, at startup:

1. **Rung 1 — the catalogue fallback.** The domain catalogue is tracked,
   hand-authored YAML (`../../data/config/kpis/domains/*.yaml`, six thesis
   domains), so a fresh clone skips this rung entirely. It runs only on a
   cold start (a root with neither domains nor KPIs) or a cascade, seeding
   from `conf.yaml`'s `domains.count` (1..9).
2. **Rung 2 — KPI generation (Stage B).** A populated layer serves; KPIs are
   machine-written by an LLM run that commits through `ConfigLoader`, gated by
   the presence flag `generated.log` (existence only; contents never parsed).
   A layer holding the log beside **zero KPIs** hard-fails the boot naming the
   recoveries — an empty layer is never served silently.

Also read before the first boot: `config.example/conf.example.yaml` (the
`llm:` section with its four roles — orchestrator, subagents, kpiGenerator
(zen-only), reportWriter) and `../../docs/CONTEXT.md` (the project's language).

## Layout

```
src/
  main.ts            # composition: resolve → data layer → boot → runtime → entry
  boot.ts            # the two-rung ladder (guard → publish → rungs)
  resolve-paths.ts   # where the layer root, the DuckDB file and the import inputs live
  data-access.ts     # openDataLayer(): the data layer's lifecycle
  embeddings.ts      # the ONE app-side embedding-function builder (conf-driven)
  company-context.ts # the RAG corpus: ingest + search over the Chroma collection
  services.ts        # the process-wide instance registry (boot publishes here)
  import-ops.ts      # the operational import (src/scripts/ is its CLI)
  persistence/       # ONE pg pool, two consumers: Prisma app data + the
                     # langgraph checkpointer (injected into the runtime)
  server/            # hono app + serve bootstrap: sessions REST, the SSE run
                     # route, static SPA serving, graceful stop
  agents/
    agent-runtime.ts    # deepagents orchestrator, subagents and redactor;
                        # the checkpointer is INJECTED
    domain-subagents.ts # one SubAgent per committed domain, 11 tools each
                        # (keyed toolByName checked against DOMAIN_TOOL_NAMES)
    redactor.ts         # the report-writing subagent: write_report ONLY
    chat-model.ts       # conf llm roles → provider map (zen/google/ollama)
    tools/              # the KPI, context-search, plot and report tool factories
    skills/             # tracked skill groups: analysis (domains), reporting
                        # (redactor), orchestrating (orchestrator); SKILLS_PATH
                        # mounts data/config/skills
    prompts/            # tracked .md templates + the binding; PROMPTS_PATH
                        # mounts data/config/prompts (fallback kept)
    repl.ts / stdio.ts  # the interactive loop / --ask over injected IO
```

`agents/tools/` executes KPIs reference-natively: `get_kpi` binds the KPI's
declared parameters through the data layer's one `bindNamedParameters` (never
as SQL text) and returns a derived, lineage-recorded reference with a
≤10-row sample. `ConfigLoader`, the generation loop and the data layer live
in their own packages (`config`, `kpi-generator`, `data-integration`).

## Testing

```bash
bun --filter=server run test  # suites under src/__tests__/, src/server/
                              # __tests__/ and src/agents/**/__tests__/; no
                              # network; a real DuckDB in the boot tests;
                              # the embeddings suite skips without ChromaDB
bun run check-types           # green for all four packages
```

## Agent flow

```mermaid
flowchart TD
    Q[question] --> O[Orchestrator<br/>/orchestrating/]
    O -->|delegates per domain| D[Domain subagents<br/>/analysis/]
    D --> T[KPI + context + plot tools]
    O -->|final draft| R[Redactor<br/>/reporting/]
    R --> W[write_report]
```

Long form: `../../docs/CONTEXT.md`, `../../docs/stories/` and
`../../docs/adr/`. Deploy steps: root `README.md` and `manual/DEPLOY.md`.
