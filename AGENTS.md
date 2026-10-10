# AGENTS.md

Bun + Turborepo monorepo for AgentBI: an AI agent that answers BI questions over operational data.

## Structure

- `apps/server` — LangChain/LangGraph/deepagents server whose entry point is the **REPL** (no HTTP server; a hono `POST /ask { prompt, threadId? }` wrap over the same `ask() → string` contract is a future slice). `src/main.ts` (`bun run start`, ~26 lines): resolves the paths, opens the data layer, calls `boot()` (the two-rung ladder), builds the agent runtime from the boot-published instances, and ends in `src/agents/repl.ts` — interactive loop, or one `--ask "<question>"` one-shot (the REPL module writes ONLY the answer on stdout — boot's own log lines, `Metric layer root:` / `Serving N KPI(s)`, precede it in a live run; exit 0/1). `src/boot.ts` owns the two-rung ladder. The **agent layer** lives under `src/agents/`: `chat-model.ts` (the conf roles → provider map: zen / google / ollama, keys from `.env`), `tools/` (the six read-only reference-native KPI tools: `list_kpis` (domain-scoped factory), `get_kpi`, `describe_reference`, `read_reference`, `operate_reference` (filter/aggregate/join/sample), `describe_database`; plus the guarded `nativeSql` seam, registered only under `allowNativeSql: true`), `agent-runtime.ts` (`createAgentRuntime`: deepagents orchestrator + one `SubAgent` per domain, in-memory `MemorySaver` checkpointer — the Postgres/Prisma swap is the later slice), `domain-subagents.ts`, `prompts/*.md` (**tracked** template files + `prompts-binding.ts`), `repl.ts` (injected io) and `stdio.ts` (readline over stdin/stdout/stderr). The app still owns **composition** of the metric layer: `src/services.ts` (the process-wide instance registry), `src/resolve-paths.ts`, `src/data-access.ts` (`openDataLayer()`), `src/import-ops.ts` + `src/scripts/import-ops-data.ts` (its CLI), and Prisma for app/checkpoint data.
- `packages/config` — the metric layer's contract, reader and writer: `ConfigLoader` (`get` / `write` / `writeDomains`), the KPI + domain zod schemas, `conf.yaml`, SQL safety validation, `CONFIG_FORMAT_VERSION`. Consumes nothing.
- `packages/kpi-generator` — the metric layer's LLM half: data context, proposal prompts, execute-validate probe, retry grounding, the shared `CallBudget`, and the two generators — `generateDomains` (Stage A, the catalogue) and `generateKPIs` (Stage B, the KPIs) — which write through `ConfigLoader`. Consumes `config` + `data-integration` only; its `surface.test.ts` holds that line and **fails any `node:fs` or `js-yaml` import**.
- `packages/data-integration` — standalone data layer: DuckDB (structured) + ChromaDB (documents), reference-based API. Its surface test holds a closed allowed export list plus **two sanctioned component exports for the server's tool surface**: `bindNamedParameters` (the one named→positional binder) and `assertSelectStatement` (the SELECT guard); internal SQL/id helpers (`quoteIdentifier`, `formatLiteral`, …) stay unexported. See its own `README.md` / `ARCHITECTURE.md`.
- `docs/` — project knowledge layer: `PROJECT.md`, `CONTEXT.md` (glossary/invariants), `adr/`, `specs/`, `tasks/`, `stories/` (delivery cards), `research/`. Tracked in git.
- `docs (deprecated)/` — Spanish design docs (KPI/report rationale, milestone plan); superseded as a location but still the design source of truth. Untracked; do not delete.

## Commands (from repo root; packageManager is `bun@1.3.10`, never npm/pnpm)

- `bun run test` — Turbo `test` task, **4/4** packages: `config`, `data-integration`, `kpi-generator`, `server`. `apps/server` runs `bun test src`, so its suites and its structural gate suite are part of the root run — and with no linter, no formatter and no CI, that run is the only automated tripwire in this repository.
- `bun --filter=<pkg> run <script>` — the form that works. **Always write `run`**: `bun --filter=config test` (no `run`) invokes Bun's *builtin* test runner at the repo root and sweeps every workspace test file (currently 520 across 36 files), not the package's script.
- `bun run db:generate` / `db:push` / `db:pull` — Prisma, filtered to apps/server.
- `bun run db:ops:import [schema.sql] [ops_db_export.xlsx]` — the operational import, and **nothing else**: KPI generation happens at boot, so this script has no trigger and no override. The two layer-regeneration overrides are `bun run start -- --force-kpi-gen` (rung 2 only: back up + clear `kpis/`, re-run Stage B) and `bun run start -- --force-domain-gen` (the cascade: both dirs archived **pre-clear** to `layer.bak`, everything regenerated, the layer never read first); see *KPI config* below.
- `bun run infra:start` / `infra:stop` / `infra:down` / `infra:reset` — docker compose: postgres:18, chromadb, ollama (requires NVIDIA GPU), otel-collector, zipkin.
- `bun run lint` is a **no-op**: no package defines it, so Turbo resolves 4 packages, matches 0 tasks, warns, and **exits 0**. There is no linter in this repository. `bun run dev` is NOT a no-op: `apps/server` defines `dev: bun run src/main.ts` — the same thing `start` runs, without any watch or reload (a live-smoke lesson: Turbo resolves 1 task here, not 0).
- `bun run check-types` **fails**, and **fails early**: the first package to fail is `kpi-generator`, on one pre-existing allowlisted error (`packages/data-integration/src/v2/ingestion/documents/text-extractor.ts:5`, `TS7016`, missing `@types/pdf-parse`). Turbo aborts there, so **`server:check-types` is never reached** and the root output says nothing about the server. `bun --filter=data-integration run check-types` passes and is that package's gate.
- `bun run format` / `format:check` **fail repo-wide**: `biome.json` targets schema **1.9.4** while the installed CLI is **2.5.8**, and Biome exits on config errors before reading a file (`files.ignore`, `organizeImports`, `noConsoleLog` are 1.x spellings). **Nothing in this repository is format-checked or linted.** Pre-existing; `biome migrate` is a separate change.

## Tests

- apps/server has a `test` script — `bun test src`, reached from the root through Turbo or as `bun --filter=server run test`. **11 files, 150 passing cases, 0 skips**, all without infra; an individual suite runs the same way, e.g. `bun test src/__tests__/boot.test.ts`. The gate suite (`src/__tests__/gates.test.ts`) holds the structural gates in five cases — **all four gates are green**, plus one that asserts G3's own counter is sound (it counts *occurrences*, so two `publish` calls on one line cannot hide behind a single line match): no `import.meta.` in production code, no test reaching `src/main.ts`, one `new ConfigLoader` and one `publish` call site, and no global test reset. The top-of-src suites: `boot.test.ts` (the two-rung ladder, both flags, the conf guard, the shared budget), `resolve-paths.test.ts`, `services-registry.test.ts`, `data-access.test.ts`, `chat-model.test.ts` (conf roles → provider construction, missing-key throws, no network). The **agent layer's suites live under `src/agents/**/__tests__/`**: `agent-runtime.test.ts` (offline deepagents runs on scripted `BaseChatModel` fakes — delegation, prompt fidelity, thread continuity), `prompts-binding.test.ts`, `repl.test.ts` (fake io + fake runtime: exit codes, channel split, `--ask`), and `tools/` (the six-tool surface offline over Memory adapters). Two of the gates are **text** bans rather than behaviour checks and they include this app's own prose: G1 bans the module-accessor spelling anywhere in production code, and G4 bans the global-reset identifier (stated in full only in `docs/`). The boot suite uses a **real** DuckDB and a **real** `ConfigLoader` on temp roots, and fakes only the LLM.
- The metric layer's tests live in the package that owns them: `packages/config/src/__tests__/config-loader.test.ts` (64 tests, including the required `llm:` section group) against **committed fixtures**, never against the live config root.
- data-integration: `test` (all), `test:unit` (unit suites, no infra, 165 tests including the binder-export surface group), `test:integration` (`*.integration.test.ts`; no such files exist yet, so it prints a notice and exits 0). Both filtered scripts shell-expand a `find`, because Bun does not expand `**` globs passed as test filters.

## Env & infra gotchas

- `.env` files are gitignored. Root `.env` and `apps/server/.env` hold identical keys (template: `apps/server/.example_env`: LLM keys + `LLM_MODEL`, `DATABASE_PROVIDER`, `DATABASE_URL`/`POSTGRES_*`, `CHROMA_*`). Bun/dotenv load `.env` from the **current working directory**, so cwd decides which one applies; docker compose only reads root `.env` (`${POSTGRES_*}` interpolation). `db:ops:import` runs from `apps/server`, so it reads `apps/server/.env`.
- Anything that initializes the data layer (server startup, `db:ops:import`) heartbeats ChromaDB on init — run `bun run infra:start` first. The **fact stands** even though `ServiceContext` is gone: it is now `openDataLayer()`, which builds with `strictEngines: true` and opens both engines eagerly. So it also applies to any tool that calls `getDataLayer()`. `openDataLayer` itself only *constructs*; the engines open on first use, so importing the module is free.
- `DUCKDB_PATH` defaults to `./data/bi.db` relative to cwd; run scripts from a consistent directory or set it explicitly.
- **Never open `apps/server/data/bi.db` directly to measure anything.** A read-only DuckDB open replays and then checkpoints the WAL, which **rewrites the main file**. Copy the file *and* any `.wal` to `/tmp` first and use absolute paths.
- **Generation needs `OPENCODE_API_KEY`**, for the OpenCode Zen endpoint (`packages/kpi-generator/src/llm.ts`); the model id is a parameter. `GOOGLE_API_KEY` and `LLM_MODEL` are **not** consulted by this path. The key is read from `process.env`, and a missing key **throws by design** rather than falling back. It is read **lazily by `boot`** (`createLlm` runs only inside a generating stage), so a generating-free boot needs no key — and a wrong key is still discovered on a generating `bun run start`, not by `db:ops:import`. **The LLM also runs at query time now:** each `ask()` is an orchestrator model call (conf `llm.orchestrator`) plus per-delegation subagent model calls (conf `llm.subagents`), built by `src/agents/chat-model.ts`, whose provider map reads its role's key **eagerly at runtime construction — after boot** — and a missing key fails there, naming it (`OPENCODE_API_KEY` for zen, `GOOGLE_API_KEY` for google; ollama needs none).
- `@/*` is declared in `packages/data-integration/tsconfig.json` and used by **zero files**. Do not read any failure as an alias problem.

## Prisma specifics

- Schema is a **directory** (multi-file Prisma 7): `apps/server/src/infra/db/prisma/schemas/` with `schema.prisma` + `checkpointer.prisma` (LangGraph checkpoints). The client is generated into the source tree (`src/infra/db/prisma/generated/prisma`, biome-ignored).
- Prisma config lives in `apps/server/prisma.config.ts` (dotenv, seed = `bun src/infra/db/prisma/seed.ts`). Use the root filter scripts so cwd is correct. No app code imports the generated client yet.

## KPI config (the metric layer)

- `apps/server/config/kpis/` is a **multi-file directory of files by convention, not by invariant**:
  `domains/<domain-id>.yaml` and `kpis/<kpi-id>.yaml` (one per file, with a `domain` reference).
  **The domain catalogue is tracked, hand-authored YAML** — `apps/server/config/kpis/domains/*.yaml`
  is in git (the six thesis domains), so a fresh clone boots without generating one, and `boot` never
  deletes the catalogue outside an explicit operator cascade. `kpis/`, `generated.log` and
  `layer.bak/` are generated/untracked output (the `.gitignore` exception lets exactly
  `config/kpis/domains/*.yaml` through). `conf.yaml` is **gitignored and REQUIRED for boot**: it
  holds the seed (`domains.count`, 1..9 — **load-bearing again**, rung 1's catalogue seed — and
  optional `domains.names`) plus the **required `llm:` section — four roles** (`orchestrator`,
  `subagents`, `kpiGenerator` — zen only —, `reportWriter`), each `{ provider, model }`; **API keys
  stay in `.env`. A fresh clone must author this file before the first boot**: the boot guard reads
  `conf.yaml` BEFORE `mkdir`, so a missing or malformed section fails the boot naming the role and
  creates no directory. There is no `options.yaml`, no `generated/`, no `kpi-config.yaml`,
  and **no default path** — a `ConfigLoader` is constructed with the root its caller owns, and
  `apps/server/src/resolve-paths.ts` (`resolvePaths()`) is the app's only statement of where that is,
  of where the DuckDB file is, and of the two import inputs.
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
  `OPS_EXCEL_PATH`, then the **package script's** default of `../../data_example/…`. There is no
  default in app code, because `data_example/` is untracked and a fresh clone does not have it.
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
- **The KPI execution surface is rebuilt, reference-native** (`src/agents/tools/`): six read-only
  tools — `get_kpi` executes the KPI's validated SQL through `bindNamedParameters` (the package binder;
  values are bound engine parameters, never SQL text) — with parameter validation restored by
  `kpi-parameters.ts` (the deleted `ParameterSubstitution`'s guarantee, per-KPI zod bag). There is no
  7-format result formatter by decision: the subagent reads `describe_reference`/`read_reference`
  samples and the orchestrator aggregates prose. `docs/research/server-adoption-blockers.md` §8
  carries the dated postscript pointing here.

## Conventions

- Biome style: tabs, width 120, double quotes, semicolons, trailing commas everywhere. `useImportType` and unused imports/variables are errors; `noExplicitAny`/`noConsoleLog` warn. **Enforcement is currently absent** — see the `format:check` note above.
- Strict TS (`noUncheckedIndexedAccess` on) in `apps/server`, `config` and `kpi-generator`; `data-integration` sets `strict: false`. Every package lists the ambient type packages it wants in **`tsconfig.json`'s `compilerOptions.types`** — **not** `package.json`'s `"types"`, which is the *entry point* (`"./src/index.ts"`) and means something else entirely. `apps/server` declares `"types": ["node", "bun"]` (`apps/server/tsconfig.json:10`) while the three workspace packages declare `["@types/bun", "node"]`; both spellings work, and the inconsistency is deliberate-looking but undocumented, so match the file you are editing. The entry matters: without `bun` in that array, `Bun.*` and `bun:test` do not resolve and the `TS2868` errors that follow are unrelated to whatever you just changed. It became load-bearing here — the server's *only* import of the bare string `"bun"` was one line in the now-deleted `infra/config/resolve.ts`, so removing that file alone would have left `Bun` unresolved and the type gate red.
- New packages use relative imports and no `@/*` alias — as good practice, **not** as a fix: the alias is vacuous and there are zero alias errors.
- Single `master` branch, no CI, no PR workflow.
