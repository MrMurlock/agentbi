# AGENTS.md

Bun + Turborepo monorepo for AgentBI: an AI agent that answers BI questions over operational data.

## Structure

- `apps/server` — LangChain/LangGraph/deepagents server whose entry point is the **API server** by default (`bun run start` serves REST + SSE on `PORT` behind `AGENTBI_API_TOKEN` bearer auth — `src/server/`: hono core over `Bun.serve`, sessions/titles REST, one SSE run stream with `: ping` heartbeats, reports/plots serving, SIGINT/SIGTERM graceful stop); `bun run start -- --cli` is the REPL (`--ask` one-shot inherited by it). `src/main.ts` (`bun run start`): resolves the paths, opens the data layer, calls `boot()` (the two-rung ladder), builds the agent runtime from the boot-published instances, and ends in the consumer the argv names — default → `src/server/serve.ts`, `--cli`/`--ask` → `src/agents/repl.ts` — interactive loop, or one `--ask "<question>"` one-shot (stdout carries ONLY what a consumer asked for: one-shot answers, SSE frames — boot's own log lines, `Metric layer root:` / `Serving N KPI(s)`, go to STDERR in every entry mode; exit 0/1). `src/boot.ts` owns the two-rung ladder. The **agent layer** lives under `src/agents/`: `chat-model.ts` (the conf roles → provider map: zen / google / ollama, keys from `.env`), `tools/` (the nine read-only reference-native KPI tools: `list_kpis` (domain-scoped factory), `get_kpi`, `describe_reference`, `read_reference`, `filter_reference`, `aggregate_reference`, `join_reference`, `sample_reference`, `describe_database`; `search_company_context` (rag-s4) and `create_plot` (the SVG plot renderer that writes under the conf `plots:` dir — `data/assets/plots` via the tracked conf) are the tenth and eleventh tools on every domain subagent, and `write_report` (rag-s6, which embeds plots by id) is the redactor's ONLY tool — it exists on no other agent; plus the guarded `nativeSql` seam, registered only under `allowNativeSql: true`), `agent-runtime.ts` (`createAgentRuntime`: deepagents orchestrator + one `SubAgent` per domain + the redactor; the checkpointer is injected — `src/persistence/` composes the ONE pg pool behind Prisma Session rows and langgraph's `PostgresSaver`), `run-stream.ts` + `run-events.ts` (card 2's public streaming face the server consumes), `domain-subagents.ts` (the subagent registry: tools map over `DOMAIN_TOOL_NAMES` through a keyed `toolByName` map that is compile-checked for completeness), `skills/{analysis,reporting,orchestrating}` (**tracked** skill-group tree — analysis→domain subagents, reporting→redactor, orchestrating→the orchestrator; the mounted tree at `data/config/skills` mirrors it, `SKILLS_PATH`-adresseable + `redactor.ts` — the seam below), `prompts/*.md` (**tracked** template files + `prompts-binding.ts`; `PROMPTS_PATH` mounts the `data/config/prompts` copy, per-call, fallback preserved), `repl.ts` (injected io) and `stdio.ts` (readline over stdin/stdout/stderr). The app still owns **composition** of the metric layer: `src/services.ts` (the process-wide instance registry), `src/resolve-paths.ts`, `src/data-access.ts` (`openDataLayer()`), `src/embeddings.ts` (`buildEmbeddingFunction` — below), `src/company-context.ts` (below), `src/import-ops.ts` + `src/scripts/import-ops-data.ts` (its CLI), `src/scripts/import-docs-data.ts` (`db:docs:import`, below), and `src/persistence/` (`openPersistence`: one pool, two consumers — Prisma app data + agent checkpoints).
- `packages/config` — the metric layer's contract, reader and writer: `ConfigLoader` (`get` / `write` / `writeDomains`), the KPI + domain zod schemas, `conf.yaml`, SQL safety validation, `CONFIG_FORMAT_VERSION`, and the module-level `readConf(root)` reader (`getConf()` delegates to it; conf carries optional `embeddings: { provider, model }`, `reports: { path }` and `run: { slowTimeoutSec }` sections). Consumes nothing.
- `packages/kpi-generator` — the metric layer's LLM half: data context, proposal prompts, execute-validate probe, retry grounding, the shared `CallBudget`, and the two generators — `generateDomains` (Stage A, the catalogue) and `generateKPIs` (Stage B, the KPIs) — which write through `ConfigLoader`. Consumes `config` + `data-integration` only; its `surface.test.ts` holds that line and **fails any `node:fs` or `js-yaml` import**.
- `packages/data-integration` — standalone data layer: DuckDB (structured) + ChromaDB (documents), reference-based API. Its surface test holds a closed allowed export list plus **two sanctioned component exports for the server's tool surface**: `bindNamedParameters` (the one named→positional binder) and `assertSelectStatement` (the SELECT guard); internal SQL/id helpers (`quoteIdentifier`, `formatLiteral`, …) stay unexported. See its own `README.md` / `ARCHITECTURE.md`.
- `docs/` — project knowledge layer: `PROJECT.md`, `CONTEXT.md` (glossary/invariants), `adr/`, `specs/`, `tasks/`, `stories/` (delivery cards), `research/`. Tracked in git.
- `docs (deprecated)/` — Spanish design docs (KPI/report rationale, milestone plan); superseded as a location but still the design source of truth. Untracked; do not delete.

## Commands (from repo root; packageManager is `bun@1.3.10`, never npm/pnpm)

- `bun run test` — Turbo `test` task, **4/4** packages: `config`, `data-integration`, `kpi-generator`, `server`. `apps/server` runs `bun test src`, so its suites and its structural gate suite are part of the root run — and with no linter, no formatter and no CI, that run is the only automated tripwire in this repository.
- `bun --filter=<pkg> run <script>` — the form that works. **Always write `run`**: `bun --filter=config test` (no `run`) invokes Bun's *builtin* test runner at the repo root and sweeps every workspace test file (currently 612 across 45 files), not the package's script.
- `bun run db:generate` / `db:migrate:prod` / `db:migrate:dev` — Prisma, filtered to apps/server. The Postgres schema is provisioned by **Prisma migrations** (`migrate deploy` = `db:migrate:prod`, run BEFORE first boot; `db push`/`db pull` are RETIRED — see docs/stories/persistence-prisma-migrations.md).
- `bun run db:ops:import [schema.sql] [ops_db_export.xlsx]` — the operational import, and **nothing else**: KPI generation happens at boot, so this script has no trigger and no override. The two layer-regeneration overrides are `bun run start -- --force-kpi-gen` (rung 2 only: back up + clear `kpis/`, re-run Stage B) and `bun run start -- --force-domain-gen` (the cascade: both dirs archived **pre-clear** to `layer.bak`, everything regenerated, the layer never read first); see *KPI config* below.
- `bun run db:docs:import [company_context_dir]` — the company-context (RAG) import: scans the directory top-level and ingests every supported file (md/txt/pdf/docx) into the single `company-context` Chroma collection, `replaceSource: true` per file (plain re-running is THE recovery; an edited file leaves no stale chunks). Inputs in precedence order: first positional arg → `DOCS_IMPORT_PATH` → `resolvePaths().docs`; the package script defaults to `../../data/import/company-context/`, no default in app code. Same **stop-the-server-first** DuckDB single-writer note as the ops import: sequence stop → import → start.
- `bun run infra:start` / `infra:stop` / `infra:down` / `infra:reset` — docker compose: postgres:18, chromadb, ollama (requires NVIDIA GPU), otel-collector, zipkin.
- `bun run lint` is a **no-op**: no package defines it, so Turbo resolves 4 packages, matches 0 tasks, warns, and **exits 0**. There is no linter in this repository. `bun run dev` is NOT a no-op: `apps/server` defines `dev: bun run src/main.ts` — the same thing `start` runs, without any watch or reload (a live-smoke lesson: Turbo resolves 1 task here, not 0).
- `bun run check-types` is **green for all four packages** (since the rag series' first slice): the pre-existing TS7016 error (`pdf-parse` ambient reference, once the early blocker) is gone, and with it the "server:check-types is never reached" story. The per-package form still works; `bun --filter=data-integration run check-types` is that package's own gate.
- `bun run format` / `format:check` **fail repo-wide**: `biome.json` targets schema **1.9.4** while the installed CLI is **2.5.8**, and Biome exits on config errors before reading a file (`files.ignore`, `organizeImports`, `noConsoleLog` are 1.x spellings). **Nothing in this repository is format-checked or linted.** Pre-existing; `biome migrate` is a separate change.

## Tests

- apps/server has a `test` script — `bun test src`, reached from the root through Turbo or as `bun --filter=server run test`. **Every suite green, 0 skips**; the exact case/file counts drift with every slice, so the only honest pin is that the run is green (counts are read off the run, never stated here) — offline: boot tests use a **real** DuckDB on temp roots (no network) and the one Chroma-dependent suite, `embeddings.integration.test.ts` in `src/__tests__/`, probes the heartbeat and `describe.skip`s when Chroma is down (run `bun run infra:start` for it). An individual suite runs the same way, e.g. `bun test src/__tests__/boot.test.ts`. The gate suite (`src/__tests__/gates.test.ts`) holds the structural gates in five cases — **all four gates are green**, plus one that asserts G3's own counter is sound (it counts *occurrences*, so two `publish` calls on one line cannot hide behind a single line match): no `import.meta.` in production code, no test reaching `src/main.ts`, one `new ConfigLoader` and one `publish` call site, and no global test reset. The top-of-src suites: `boot.test.ts` (the two-rung ladder, both flags, the conf guard, the shared budget), `resolve-paths.test.ts`, `services-registry.test.ts`, `data-access.test.ts`, `chat-model.test.ts` (conf roles → provider construction, missing-key throws, no network), and the rag-era additions `embeddings.test.ts` (+ the `embeddings.integration.test.ts` real-Chroma contract, which probes the heartbeat and `describe.skip`s when Chroma is down), `reports-dir.test.ts` and `company-context.test.ts`. The **agent layer's suites live under `src/agents/**/__tests__/`**: `agent-runtime.test.ts` (offline deepagents runs on scripted `BaseChatModel` fakes — delegation, prompt fidelity, thread continuity), `prompts-binding.test.ts`, `redactor.test.ts`, `skills-wiring.test.ts`, `repl.test.ts` (fake io + fake runtime: exit codes, channel split, `--ask`), and `tools/` (the KPI, context-search and report surfaces offline over Memory adapters). The **server module's suites live under `src/server/__tests__/`**: `app`-level and route suites (sessions REST, the SSE run route + pump + route-level heartbeats, files path-safety over real temp dirs, titling, the serve/bootstrap decisions, plus the shared fakes `memory-session-store.ts` / `streamless-runtime.ts`). Two of the gates are **text** bans rather than behaviour checks and they include this app's own prose: G1 bans the module-accessor spelling anywhere in production code, and G4 bans the global-reset identifier (stated in full only in `docs/`).
- The metric layer's tests live in the package that owns them: `packages/config/src/__tests__/config-loader.test.ts` (70 tests, including the required `llm:` section group) against **committed fixtures**, never against the live config root.
- data-integration: `test` (all), `test:unit` (unit suites, no infra, 183 tests across 18 files including the binder-export surface group), `test:integration` (`*.integration.test.ts` — the real-Chroma contract file exists and runs: it probes the heartbeat and `describe.skip`s everything when Chroma is down, so the run is either the contract pass or a clean all-skip, never a hanging attempt). Both filtered scripts shell-expand a `find`, because Bun does not expand `**` globs passed as test filters.
- kpi-generator: `bun --filter=kpi-generator run test` — 139 tests across 6 files, offline (faked LLM); its `surface.test.ts` also runs.

## Env & infra gotchas

- **`.env` is ONE file at the repo root**, gitignored (the `apps/server/.env` is a SYMLINK →
  `../../.env` — a one-time dev setup step, never a second real file). Template: the root `.example_env`
  (LLM keys + `DATABASE_URL`/`POSTGRES_*`, `CHROMA_*`, and the SEVEN cwd-relative path keys:
  `CONFIG_ROOT`, `DUCKDB_PATH`, `OPS_SCHEMA_PATH`, `OPS_EXCEL_PATH`, `DOCS_IMPORT_PATH`,
  `PROMPTS_PATH`, `SKILLS_PATH`). Bun/dotenv load
  `.env` from the **current working directory** — that is WHY `apps/server/.env` is a symlink and why every
  path key is spelled `../../data/…`: the key file and the values are identical in dev (cwd `apps/server`)
  and prod (cwd `/app/apps/server`). **`CONFIG_ROOT` names the CONFIG FOLDER** (`../../data/config`):
  conf.yaml reads at it, and the layer is DERIVED as `<CONFIG_ROOT>/kpis`.
  `PROMPTS_PATH`/`SKILLS_PATH` mount the agent-content trees (`../../data/config/{prompts,skills}`);
  UNSET, both fall back to the tracked in-repo trees (`src/agents/{prompts,skills}`), so a fresh clone
  that never populated the mounts still boots.
- **The cwd constraint is load-bearing.** All seven path keys resolve `../../data` against the process cwd.
  Dev entries run with cwd `apps/server`, prod with `/app/apps/server` — both land on the tree under the
  repo root (`data/`, bind-mounted at `/app/data` in prod). Running an entry from the REPO ROOT resolves
  `../../data` two levels ABOVE the repo — and a cold start there would generate a layer there. Boot logs
  the resolved `Metric layer root:` line, so a wrong-cwd run is catchable in the log.
- `DUCKDB_PATH` defaults to `<cwd>/data/bi.db` (the resolver default is unchanged); the operator reality
  comes from the root `.env`, which sets it to `../../data/duckdb/bi.db`. Run scripts from `apps/server`
  (the documented cwd) or set values explicitly.
- **Never open `data/duckdb/bi.db` directly to measure anything.** A read-only DuckDB open replays and then checkpoints the WAL, which **rewrites the main file**. Copy the file *and* any `.wal` to `/tmp` first and use absolute paths.
- **Stale-config migration failure mode** (the config-folder card, slice 1): a pre-reorganization
  layout — conf.yaml + domains/ + kpis/ DIRECTLY inside the config folder, the derived
  `<CONFIG_ROOT>/kpis` being the old `kpis/` directory (no subdirs, loose KPI yaml) — hard-fails
  the boot BEFORE any mkdir or LLM call, naming the clauses that fired and the fix: the layer
  (domains/ + kpis/ + generated.log) belongs INSIDE the derived root and conf.yaml stays in the
  config folder. A fresh install (derived root absent, no stray `domains/`) never trips it.
- Anything that initializes the data layer (server startup, `db:ops:import`) heartbeats ChromaDB on init — run `bun run infra:start` first. The **fact stands** even though `ServiceContext` is gone: it is now `openDataLayer()`, which builds with `strictEngines: true` and opens both engines eagerly. So it also applies to any tool that calls `getDataLayer()`. `openDataLayer` itself only *constructs*; the engines open on first use, so importing the module is free.
- **Generation needs `OPENCODE_API_KEY`**, for the OpenCode Zen endpoint (`packages/kpi-generator/src/llm.ts`); the model id is a parameter. `GOOGLE_API_KEY` and `LLM_MODEL` are **not** consulted by this path. The key is read from `process.env`, and a missing key **throws by design** rather than falling back. It is read **lazily by `boot`** (`createLlm` runs only inside a generating stage), so a generating-free boot needs no key — and a wrong key is still discovered on a generating `bun run start`, not by `db:ops:import` or `db:docs:import`. **The LLM also runs at query time now:** each `ask()` is an orchestrator model call (conf `llm.orchestrator`) plus per-delegation subagent model calls (conf `llm.subagents`), built by `src/agents/chat-model.ts`, whose provider map reads the role's key **eagerly at runtime construction — after boot** — across THREE roles (orchestrator, subagents, and — since the redactor — `reportWriter`; the header comment in `src/main.ts` states it) and a missing key fails there, naming it (`OPENCODE_API_KEY` for zen, `GOOGLE_API_KEY` for google; ollama needs none).
- **RAG gotchas (embeddings).** No conf `embeddings:` section → chroma's **default** embedding function downloads ~86 MB of ONNX MiniLM on **first use**. Conf WITH the section → the EF is the conf-named **ollama** transport (`src/embeddings.ts`), so **ollama is needed at query time too**, and the model (`embeddinggemma-2` per `conf.example`) must be **pulled** on the compose ollama first (see that file's operator step). Main threads one EF through the layer at startup, so ingest-time and query-time embeddings share one identity — swapping the model later without re-importing leaves two models in one collection.
- `@/*` is declared in `packages/data-integration/tsconfig.json` and used by **zero files**. Do not read any failure as an alias problem.

## Prisma specifics

- Schema is a **directory** (multi-file Prisma 7): `apps/server/src/infra/db/prisma/schemas/` with `schema.prisma` + `checkpointer.prisma` (LangGraph checkpoints). The client is generated into the source tree (`src/infra/db/generated/prisma`, biome-ignored).
- Prisma config lives in `apps/server/prisma.config.ts` (dotenv, seed = `bun src/infra/db/prisma/seed.ts`). Use the root filter scripts so cwd is correct. The generated client has exactly ONE composition site: `src/persistence/index.ts` (`PrismaClient` over the `@prisma/adapter-pg` pool; app code receives its pieces — `saver`, `sessions`, `readThreadMessages` — never the client or the pool).

## KPI config (the metric layer)

- `data/config/kpis/` is a **multi-file directory of files by convention, not by invariant**:
  `domains/<domain-id>.yaml` and `kpis/<kpi-id>.yaml` (one per file, with a `domain` reference).
  **CONFIG_ROOT names the CONFIG FOLDER** (the env value is `../../data/config`) and the layer is
  DERIVED as `<CONFIG_ROOT>/kpis`; **conf.yaml sits in the CONFIG FOLDER** (`data/config/conf.yaml`,
  NOT inside the layer — the data-root card's "beside domains/" geometry is superseded by the
  config-folder card, whose pre-mkdir migration guard hard-fails a stale layout naming the migration
  and its fix). `ConfigLoader(configPath, confRoot = configPath)` reads conf at `confRoot` and the
  layer layout at `configPath` — main constructs it once with both roots (readConf's aux callers
  pass `paths.confRoot`).
  **The domain catalogue is tracked, hand-authored YAML** — `data/config/kpis/domains/*.yaml`
  is in git (the six thesis domains), so a fresh clone boots without generating one, and `boot` never
  deletes the catalogue outside an explicit operator cascade. **The whole layer is tracked since
  73f6306** — `conf.yaml`, `generated.log`, `kpis/*.yaml` (27) and `domains/*.yaml` (6) are all in
  git (35 files, relocated to the repo-root `data/` tree by the data-root card); **the mutable
  siblings are ignored** (root `.gitignore`: `/data/duckdb/`, `/data/assets/`, `/data/import/`,
  `/data/config/kpis/layer.bak/`), so
  a fresh clone boots as-is and regeneration is flag-only. `conf.yaml` is **REQUIRED for boot**: it
  holds the seed (`domains.count`, 1..9 — **load-bearing again**, rung 1's catalogue seed — and
  optional `domains.names`) plus the **required `llm:` section — four roles** (`orchestrator`,
  `subagents`, `kpiGenerator` — zen only —, `reportWriter`), each `{ provider, model }`; **API keys
  stay in `.env`. The boot guard keeps its charge for a missing/corrupted file**: the guard reads
  `conf.yaml` BEFORE `mkdir`, so a missing or malformed section still fails the boot naming the role and
  creates no directory — `config.example/conf.example.yaml` is the copy-me source for NEW installs.
  There is no `options.yaml`, no `generated/`, no `kpi-config.yaml`,
  and **no default path** — a `ConfigLoader` is constructed with the root its caller owns, and
  `apps/server/src/resolve-paths.ts` (`resolvePaths()`) is the app's only statement of where that is,
  of where the DuckDB file is, and of the import inputs.
- **The layer is generated at boot, by a two-rung ladder — and never again outside the flags.**
  `bun run start` runs `src/main.ts` (no entry guard — importing the file runs the boot). **Rung 1**
  runs Stage A (the catalogue fallback) only on a **cold start** (the both-empty `get()` throw) or a
  cascade; the tracked catalogue makes it skip on a fresh clone. **Rung 2** runs Stage B; a populated
  layer serves; a layer holding `generated.log` beside **zero KPIs** is a **hard boot failure** that
  names both recoveries (`--force-kpi-gen`, or `rm generated.log` after fixing the cause) — the old
  "serve silently" warning is gone. The trigger remains the log's **existence** at rung 2; its
  contents are **never parsed** — arbitrary text is a valid log — so it cannot rot or need a
  version. There is **no fingerprint and no `sha256` anywhere in the app**; the
  `generation-marker.json` mechanism and its stickiness rules are deleted, not deprecated.
- `ConfigLoader` (`packages/config`) owns **three** verbs: `get()`, `write(kpis)` and
  `writeDomains(domains)`. `get()` scans deterministically, validates every file (zod + SQL safety),
  enforces cross-file consistency (unique ids, declared domains exist), and **memoizes** — no TTL, no
  `reload`, no `clearCache`, no singleton, no default path. `write()` validates a staged replica of
  the complete post-commit layout before committing anything and is **last-wins on collision**.
  `writeDomains()` replaces the whole catalogue with one directory rename, and **throws** on an
  invalid definition rather than committing part of a batch. It still throws when the root declares
  no domains — now a **bug-catcher**, because Stage A writes the catalogue first.
- **`get()` throws when domains *and* KPIs are both empty, and the predicate is unchanged** — a
  `conf.yaml` alone does not satisfy it. The **app** reads that throw as the cold-start signal and
  generates; **every other `get()` throw fails the boot**, naming the cause. That asymmetry is
  load-bearing: falling through to cold start on a broken layer would seed `kpis: []` over a
  populated root and under-report it for the life of the process, with no reload to correct it.
- `db:ops:import` runs the operational import and **nothing else** — generation lives in boot's two
  rungs. Inputs in precedence order: the first two positional CLI args, then `OPS_SCHEMA_PATH` /
  `OPS_EXCEL_PATH`, then the **package script's** default of `../../data/import/…`. There is no
  default in app code, because `data/import/` is untracked and a fresh clone does not have it.
  The script has no overrides; the layer overrides are `--force-kpi-gen` (rung 2 only) and
  `--force-domain-gen` (cascade).
- **Two rungs, one budget.** One `CallBudget` of 30 spans both rungs (rung 1's worst case is 3 calls —
  one per ladder round at `maxRetries: 2` — and rung 2's is `count × 3`, which is why `count` is
  bounded at **9 with zero headroom**). Outside a cascade the catalogue is **never deleted**: rung 2
  archives `kpis/` alone to `layer.bak/` before Stage B. `--force-domain-gen` is the cascade — BOTH
  directories archived **pre-clear** to a single `layer.bak/` the operator restores by hand, the
  layer never read, rung 1 + rung 2 unconditionally. The failed run's recovery is **named by the
  boot itself**: Stage B failure fails the boot (recoveries `--force-kpi-gen` / `--force-domain-gen`,
  backup path in the message), and an empty layer beside `generated.log` is a hard failure naming
  `--force-kpi-gen` or removing the log. A wrong `OPENCODE_API_KEY` still becomes **permanent** —
  the log is written on a throw too — but the boot refuses to serve the empty layer, so the failure
  is loud on the next start: **the old "manual regeneration is two deletions" dance is gone**
  (`rm generated.log` alone with kpis/ present still regenerates nothing — non-cascade dominance).
- **The KPI execution surface is rebuilt, reference-native** (`src/agents/tools/`): nine read-only
  tools — `get_kpi` executes the KPI's validated SQL through `bindNamedParameters` (the package binder;
  values are bound engine parameters, never SQL text), and the four flat derivation tools
  `filter_reference` / `aggregate_reference` / `join_reference` / `sample_reference` (no top-level union)
  dispatch to `dataLayer.filter/aggregate/join/sample` verbatim — plus the rag-s4 `search_company_context` and
  the plot slice's `create_plot`, keyed
  against `DOMAIN_TOOL_NAMES` (11 on every domain subagent), and the rag-s6 `write_report` (redactor
  subagent only). Parameter validation is restored by `kpi-parameters.ts` (the deleted
  `ParameterSubstitution`'s guarantee, per-KPI zod bag). There is no
  7-format result formatter by decision: the subagent reads `describe_reference`/`read_reference`
  samples and the orchestrator aggregates prose. `docs/research/server-adoption-blockers.md` §8
  carries the dated postscript pointing here.
- **The skills seam (`src/agents/skills/{analysis,reporting,orchestrating}`, tracked, mirrored by the
  `SKILLS_PATH` mount) and the redactor.** The runtime
  mounts a read-only `CompositeBackend` in `virtualMode` over the one skills root (`paths.skills`)
  plus `/reports/` (reads on every agent, writes denied), with
  deny-write — and write-deny also denies delete. Conventions, never deepagents paths in app code:
  `/analysis/` (`bi-analysis`, `data-references`, `decision-support`, `plotting`) on every domain subagent, `/reporting/` (`reporte-ejecutivo`,
  `reporte-anomalias`, `reporte-bajo-demanda`) on the redactor, and slice 3's `/orchestrating/`
  (`delegacion`) on the orchestrator itself — `ORCHESTRATOR_SKILL_SOURCES`, set as the top-level
  deepagents `skills` SOURCES only when the seam is wired; never `deps.skills` (absolute FS path
  lands outside the virtualMode composite = silently empty block) — and deepagents 1.15.1's
  top-level mount does NOT inherit into the custom `SubAgent` specs, so the doers' procedures
  enter no delegate's prompt. The redactor
  (`redactor.ts`) is the runtime's first agent-reachable disk write: `write_report` composes an `.md`
  report into `conf.reports.path` (the tracked conf points it at `../../data/assets/reports`,
  cwd-relative; the fallback default without the section would be `<cwd>/reports`) — the file write lives
  in the tool, so no subagent `permissions` array is declared anywhere (any declared array would REPLACE
  the inherited deny-write rule set).
- **The RAG composition (`src/embeddings.ts`, `src/company-context.ts`).** `buildEmbeddingFunction(conf)`
  is the ONE app-side EF builder: conf `embeddings: { provider, model }` → the ollama transport
  (`@langchain/ollama`, retries pinned at 1); a null conf or an absent section → `undefined`, and chroma's
  own default EF applies. Main threads it once, so ingest-time and query-time embeddings share one
  identity. `src/company-context.ts` owns the corpus: `COMPANY_CONTEXT_COLLECTION` (`"company-context"`),
  a top-level-only scan over md/txt/pdf/docx, `replaceSource: true` per file, and the `embedding_model`
  stamp (the conf's model, or the pinned mechanism name `chroma-default`).

## Docker deployment (deploy artifacts; dev infra untouched)

- Artifacts: root `Dockerfile` (multi-stage builder → runtime), `.dockerignore`
  (mandatory — the build context carries live `.env` files and the whole mutable `data/` tree:
  `.env*`/`**/.env*` + ONE `data/` rule exclude them; the bind mount shadows any baked copy, so
  nothing under `data/` is baked), and `docker-compose.deploy.yml`
  (= THE deploy stack; the dev `docker-compose.yml` stays infra-only and must
  remain untouched). See `docs/stories/docker-sameorigin-deployment.md` (+ the
  data-root postscript appended there).
- Pins: `oven/bun:1.4.3-debian` on BOTH Docker stages (glibc only — chromadb@3.5 native bindings have
  no musl variants), `postgres:18.3`, `chromadb/chroma:1.0.0` (matches the JS
  client `^3.5`), `ollama/ollama:0.40.3`. Never alpine.
- **Prod topology: ONE bind mount `./data:/app/data`** (the three-mount era — `app_data` named volume
  + `./config` + `./import-data` binds — is retired). Every path key in `.env-deploy` is cwd-relative
  (`../../data/…`) and with WORKDIR `/app/apps/server` all resolve inside the mount. Ownership is the
  HOST's statement: `chown -R 1000:1000 ./data` (uid 1000 = the container `bun` user); a mismatch
  causes EACCES on regen staging — compose `user:` is the escape hatch. Nothing is baked and the image
  bakes no `/data` mkdir/chown (the named-volume trick is retired with the named volume).
- Lifecycle is EXPLICIT one-shot commands, no entrypoint script: `db:migrate:prod` (Postgres schema — run BEFORE first boot),
  imports (stop the app first — DuckDB single-writer), and the self-terminating
  regen one-shot `run --rm -T app bun run start -- --force-kpi-gen --cli <
  /dev/null` — BOTH `-T` and `/dev/null` are load-bearing (`-T` alone does NOT
  close stdin). Regeneration needs the FULL conf-role key set
  (`OPENCODE_API_KEY` + `GOOGLE_API_KEY` with the tracked conf).
- The SPA is built IN-IMAGE on a pinned `oven/bun:1.4.3-debian` base (both
  stages): the builder runs `bun run build`, then a reference-resolves TRIPWIRE
  GATE (`RUN node docker/check-immutable-assets.mjs apps/frontend/build`) fails
  the docker build loudly if any `/_app/immutable/**` asset index.html references
  is missing. This pin is deliberate: bun 1.3.10's worker_threads postbuild
  handshake in @sveltejs/kit silently no-ops inside the container (vite exits 0
  after "Analysing routes", SPA never written, wrong css-chunk name) — a base
  BELOW 1.4.x re-encounters it, and the gate is the standing defense. There is no
  host-build step (`docker/build-frontend.sh` and `build:frontend:prod` are
  deleted); `apps/frontend/build` is `.dockerignore`d so a stale host copy can't
  shadow the in-image build. `docker/patch-kit-fork.js` is DELETED (dead: the
  1.4.x base builds kit correctly, no patch needed).

## Conventions

- Biome style: tabs, width 120, double quotes, semicolons, trailing commas everywhere. `useImportType` and unused imports/variables are errors; `noExplicitAny`/`noConsoleLog` warn. **Enforcement is currently absent** — see the `format:check` note above.
- Strict TS (`noUncheckedIndexedAccess` on) in `apps/server`, `config` and `kpi-generator`; `data-integration` sets `strict: false`. Every package lists the ambient type packages it wants in **`tsconfig.json`'s `compilerOptions.types`** — **not** `package.json`'s `"types"`, which is the *entry point* (`"./src/index.ts"`) and means something else entirely. `apps/server` declares `"types": ["node", "bun"]` (`apps/server/tsconfig.json:10`) while the three workspace packages declare `["@types/bun", "node"]`; both spellings work, and the inconsistency is deliberate-looking but undocumented, so match the file you are editing. The entry matters: without `bun` in that array, `Bun.*` and `bun:test` do not resolve and the `TS2868` errors that follow are unrelated to whatever you just changed. It became load-bearing here — the server's *only* import of the bare string `"bun"` was one line in the now-deleted `infra/config/resolve.ts`, so removing that file alone would have left `Bun` unresolved and the type gate red.
- New packages use relative imports and no `@/*` alias — as good practice, **not** as a fix: the alias is vacuous and there are zero alias errors.
- Single `master` branch, no CI, no PR workflow.
