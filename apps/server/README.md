# server

The AgentBI app: a BI question-answering agent over operational data, entered
through a **REPL** — one interactive session over the terminal, or one
`--ask "<question>"` one-shot (stdout = the answer, exit 0/1). There is no HTTP
server; a hono `POST /ask` wrap over the same contract is a future slice.

## Run

```bash
bun install
bun run infra:start        # postgres + chromadb (+ ollama with an NVIDIA GPU)

# The metric layer — conf.yaml included — ships TRACKED at
# ../../data/config/kpis/ on a fresh clone; use the example under
# config.example/ as the copy source for NEW installs. The guard reads the
# conf before creating anything, so a missing copy still fails loud.
# The env is ONE root file; from apps/server it is loaded through the symlink:
cp ../../.example_env ../../.env && $EDITOR ../../.env   # keys: OPENCODE_API_KEY (zen),
                                                         # GOOGLE_API_KEY (google); ollama needs no key;
                                                         # CONFIG_ROOT names the CONFIG FOLDER
                                                         # (layer = <CONFIG_ROOT>/kpis), PROMPTS_PATH/
                                                         # SKILLS_PATH mount data/config/{prompts,skills}
ln -s ../../.env .env                                    # one-time dev setup (untracked)

# Operational data (optional; defaults to ../../data/import/, untracked):
bun run db:ops:import       # ingests the ops schema + xlsx into DuckDB

bun run start                       # interactive REPL session
bun run start -- --ask "how many orders?"   # one question, then exit
bun run start -- --force-kpi-gen    # re-run KPI generation (rung 2 only)
bun run start -- --force-domain-gen # cascade: archive the layer, regenerate all
```

## How boot works

`boot()` runs a **two-rung ladder**, once, at startup:

1. **Rung 1 — the catalogue fallback.** The domain catalogue is tracked,
   hand-authored YAML (`../../data/config/kpis/domains/*.yaml`, six thesis
   domains), so a
   fresh clone skips this rung entirely. It runs only on a cold start (a root
   with neither domains nor KPIs) or a cascade, seeding from `conf.yaml`'s
   `domains.count` (1..9).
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
  main.ts         # composition: resolve → open data layer → boot → runtime → REPL
  boot.ts         # the two-rung ladder (guard → publish → rungs → serve)
  resolve-paths.ts# where the layer root, the DuckDB file and the import inputs live
  data-access.ts  # openDataLayer(): the data layer's server-mode lifecycle
  services.ts     # the process-wide instance registry (boot publishes here)
  import-ops.ts   # the operational import (src/scripts/ is its CLI)
  agents/
    agent-runtime.ts   # createAgentRuntime: deepagents orchestrator + MemorySaver
    domain-subagents.ts# one SubAgent per committed domain, 7 tools each (keyed
                       # toolByName checked against DOMAIN_TOOL_NAMES)
    redactor.ts        # the report-writing subagent: write_report ONLY
    chat-model.ts      # conf llm roles → provider map (zen/google/ollama)
    tools/             # the six read-only reference-native KPI tools +
                       # search_company_context + write_report
    skills/            # tracked skill groups: analysis (domains), reporting (redactor),
                       # orchestrating (the orchestrator); SKILLS_PATH mounts data/config/skills
    prompts/           # tracked .md templates + the binding (prompts-binding.ts);
                       # PROMPTS_PATH mounts data/config/prompts (per-call read, fallback kept)
    repl.ts            # the interactive loop / --ask (injected IO)
    stdio.ts           # the real IO binding (readline over stdin)
```

`agents/tools/` executes KPIs reference-natively: `get_kpi` binds the KPI's
declared parameters through the data layer's one `bindNamedParameters`
(never as SQL text) and returns a derived, lineage-recorded reference with a
≤10-row sample. `ConfigLoader`, the generation loop and the data layer live in
their own packages (`config`, `kpi-generator`, `data-integration`).

## Testing

```bash
bun --filter=server run test  # 19 suites, no network; boot tests use a real
                              # DuckDB; the embeddings integration suite skips
                              # gracefully when ChromaDB is down
bun run check-types           # green for all four packages
```

Long form: `../../docs/CONTEXT.md`, `../../docs/stories/` (the agent-runtime
series S1–S4) and `../../docs/adr/`.


## Skills

```
Orquestador
   ├── Subagentes de dominio (comercial, inventario, …)
   │       └── usan bi-analysis → producen análisis
   │       └── pueden usar decision-support → producen evaluación de dominio
   │
   ├── decision-support (síntesis entre dominios, si aplica)
   │
   └── Subagente redactor
           ├── reporte-ejecutivo
           ├── reporte-anomalias
           └── reporte-bajo-demanda
```
