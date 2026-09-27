# AGENTS.md

Bun + Turborepo monorepo for AgentBI: an AI agent that answers BI questions over operational data.

## Structure

- `apps/server` — Hono + LangChain/LangGraph/deepagents server. Entrypoint `src/main.ts`; HTTP routes are not wired yet (TODOs). It owns **composition only**: `src/services/` (`ServiceContext`, the operational-import composition, `TestDataImporter`), `src/scripts/import-ops-data.ts`, and `src/config-path.ts` (the app's only statement of where the metric layer lives). Prisma for app/checkpoint data. **It holds no metric-layer logic and no tool surface.**
- `packages/config` — the metric layer's contract, reader and writer: `ConfigLoader` (`get` / `write`), the KPI + domain zod schemas, SQL safety validation, `CONFIG_FORMAT_VERSION`. Consumes nothing.
- `packages/kpi-generator` — the metric layer's LLM half: data context, proposal prompt, execute-validate probe, retry grounding, and `generateKPIs`, which writes through `ConfigLoader`. Consumes `config` + `data-integration` only.
- `packages/data-integration` — standalone data layer: DuckDB (structured) + ChromaDB (documents), reference-based API. See its own `README.md` / `ARCHITECTURE.md`.
- `docs/` — project knowledge layer: `PROJECT.md`, `CONTEXT.md` (glossary/invariants), `adr/`, `specs/`, `tasks/`, `stories/` (delivery cards), `research/`. Tracked in git.
- `docs (deprecated)/` — Spanish design docs (KPI/report rationale, milestone plan); superseded as a location but still the design source of truth. Untracked; do not delete.

## Commands (from repo root; packageManager is `bun@1.3.10`, never npm/pnpm)

- `bun run test` — Turbo `test` task, **3/3** packages: `config`, `data-integration`, `kpi-generator`. `apps/server` defines **no** `test` script by design, so its suites do not run here.
- `bun --filter=<pkg> run <script>` — the form that works. **Always write `run`**: `bun --filter=config test` (no `run`) invokes Bun's *builtin* test runner at the repo root and sweeps every workspace test file (339 across 26 files), not the package's script.
- `bun run db:generate` / `db:push` / `db:pull` — Prisma, filtered to apps/server.
- `bun run db:ops:import [schema.sql] [ops_db_export.xlsx] [--force]` — operational import, then KPI generation **at most once per data state**. Whether it runs is decided from a `sha256` fingerprint of the database the import just wrote, recorded in `apps/server/data/generation-marker.json`. `--force` regenerates regardless.
- `bun run infra:start` / `infra:stop` / `infra:down` / `infra:reset` — docker compose: postgres:18, chromadb, ollama (requires NVIDIA GPU), otel-collector, zipkin.
- `bun run dev` and `bun run lint` are **no-ops**: no package defines those scripts, so Turbo resolves 4 packages, matches 0 tasks, warns, and **exits 0**. There is no linter and no dev server in this repository.
- `bun run check-types` **fails**, and **fails early**: the first package to fail is `kpi-generator`, on one pre-existing allowlisted error (`packages/data-integration/src/v2/ingestion/documents/text-extractor.ts:5`, `TS7016`, missing `@types/pdf-parse`). Turbo aborts there, so **`server:check-types` is never reached** and the root output says nothing about the server. `bun --filter=data-integration run check-types` passes and is that package's gate.
- `bun run format` / `format:check` **fail repo-wide**: `biome.json` targets schema **1.9.4** while the installed CLI is **2.5.8**, and Biome exits on config errors before reading a file (`files.ignore`, `organizeImports`, `noConsoleLog` are 1.x spellings). **Nothing in this repository is format-checked or linted.** Pre-existing; `biome migrate` is a separate change.

## Tests

- apps/server has no `test` script. Its **3 surviving suites** all pass without infra, run individually from `apps/server`, e.g. `bun test src/services/__tests__/import-composition.test.ts` (16 tests total). `bun test src/tools/...` no longer exists: `src/tools/` was deleted, which took with it the two suites that hung forever under bare `bun test` and the one that failed. **Bare `bun test` in `apps/server` is now safe.**
- The metric layer's tests live in the package that owns them: `packages/config/src/__tests__/config-loader.test.ts` (39 tests) against **committed fixtures**, never against the live config root.
- data-integration: `test` (all), `test:unit` (unit suites, no infra, 161 tests), `test:integration` (`*.integration.test.ts`; no such files exist yet, so it prints a notice and exits 0). Both filtered scripts shell-expand a `find`, because Bun does not expand `**` globs passed as test filters.

## Env & infra gotchas

- `.env` files are gitignored. Root `.env` and `apps/server/.env` hold identical keys (template: `apps/server/.example_env`: LLM keys + `LLM_MODEL`, `DATABASE_PROVIDER`, `DATABASE_URL`/`POSTGRES_*`, `CHROMA_*`). Bun/dotenv load `.env` from the **current working directory**, so cwd decides which one applies; docker compose only reads root `.env` (`${POSTGRES_*}` interpolation). `db:ops:import` runs from `apps/server`, so it reads `apps/server/.env`.
- Anything that initializes `ServiceContext` (server startup, `db:ops:import`) heartbeats ChromaDB on init — run `bun run infra:start` first.
- `DUCKDB_PATH` defaults to `./data/bi.db` relative to cwd; run scripts from a consistent directory or set it explicitly.
- **Never open `apps/server/data/bi.db` directly to measure anything.** A read-only DuckDB open replays and then checkpoints the WAL, which **rewrites the main file**. Copy the file *and* any `.wal` to `/tmp` first and use absolute paths.
- `db:ops:import`'s generation step needs **`OPENCODE_API_KEY`**, for the OpenCode Zen endpoint (`packages/kpi-generator/src/llm.ts`); the model id is a parameter. `GOOGLE_API_KEY` and `LLM_MODEL` are **not** consulted by this path. The key is read from `process.env`, and a missing key **throws by design** rather than falling back. The LLM is only called during generation, never at query time.
- `@/*` is declared in `packages/data-integration/tsconfig.json` and used by **zero files**. Do not read any failure as an alias problem.

## Prisma specifics

- Schema is a **directory** (multi-file Prisma 7): `apps/server/src/infra/db/prisma/schemas/` with `schema.prisma` + `checkpointer.prisma` (LangGraph checkpoints). The client is generated into the source tree (`src/infra/db/prisma/generated/prisma`, biome-ignored).
- Prisma config lives in `apps/server/prisma.config.ts` (dotenv, seed = `bun src/infra/db/prisma/seed.ts`). Use the root filter scripts so cwd is correct. No app code imports the generated client yet.

## KPI config (the metric layer)

- `apps/server/config/kpis/` is a **multi-file directory of files by convention, not by invariant**: `domains/<domain-id>.yaml` (the fixed 6 subagents, **committed**) and `kpis/<kpi-id>.yaml` (one KPI per file, with a `domain` reference). There is no `options.yaml`, no `generated/`, no `kpi-config.yaml`, and **no default path** — a `ConfigLoader` is constructed with the root its caller owns, and `apps/server/src/config-path.ts` is the app's only statement of where that is.
- `ConfigLoader` (`packages/config`) owns both verbs. `get()` scans deterministically, validates every file (zod + SQL safety), enforces cross-file consistency (unique ids, declared domains exist), and **memoizes** — no TTL, no `reload`, no `clearCache`, no singleton, no default path. `write()` validates a staged replica of the complete post-commit layout before committing anything, is **last-wins on collision**, and updates the memo to match disk even after a partial commit. It throws if the root declares no domains; that is what makes bootstrapping from 0 KPIs the normal cold-start path.
- **`get()` throws only when domains *and* KPIs are both empty.** A layer with 6 domains and 0 KPIs loads successfully, and that is the normal first run: **the layer is machine-only and arrives empty.** `main.ts` therefore has two messages — the `kpis.length === 0` warn outside the `catch`, and the both-empty warn inside it.
- `db:ops:import` runs the operational import (defaults: `data_example/schema.sql`, `data_example/ops_db_export.xlsx`; override with the first two positional CLI args) and then, **at most once per data state**, calls `generateKPIs` (`packages/kpi-generator`).
  - **The trigger is a fingerprint, not the layer's contents.** `import-composition.ts` hashes the database the import *just wrote* (`sha256` over the main file, never the `.wal`) and compares it with `apps/server/data/generation-marker.json`. Same hash → nothing runs and no LLM is contacted; different hash → it runs. `bun run db:ops:import --force` runs regardless. The marker records the fingerprint, the timestamp, `llmAttempts` and the summary, so an empty layer is an explainable state rather than a mystery.
  - **The old trigger, `config.kpis.length > 0 && force !== true`, was removed, not supplemented.** Keeping it would have *blocked* regeneration when new data arrived, since a successful run leaves KPIs behind. It also could not record that a run happened, so a dataset the model cannot certify was charged on every import — 6 calls, ≈70k prompt tokens, ≈10 min, indefinitely.
  - **An empty result is sticky; no result at all is not.** The condition is `llmCalls > 0` — calls that **completed** — and it is the same field the marker reports, so the two cannot drift.
    - `llmCalls > 0`, `written === 0` — the model ran and certified nothing. **Sticky.** This is the case the marker exists for: the next import over the same bytes skips instead of paying again. A fresh prompt or a new model no longer gets a free attempt on every import; `--force` is the only override.
    - `llmCalls === 0`, `llmAttempts > 0` — every call failed in transport (a wrong `OPENCODE_API_KEY`, a dead network). **Not sticky.** Nothing was generated, so nothing was decided, and a configuration error must not be able to make itself permanent: the next import tries again, and the warning says so. `llmAttempts === 0` is excluded by the same condition, since attempts ≥ calls always.
    - A *partial* result (`llmCalls > 0`, some domains failed in transport) **is** sticky: a partial result is a result, and the marker carries `llmAttempts` and the run's summary so the shortfall is visible. A *crashed* run records nothing either.
  - The fingerprint is a hash of the **file**, not of the data: re-exporting the same rows produces different bytes and regenerates. The decision is logged with its reason every time, so a surprising regeneration is visible. Making it content-aware would mean reading every table, which is a different and far more expensive decision.
  - The marker also records the file's **size**, and the `data changed` log line uses it: *same size, different hash* can only be a non-byte-stable write, so the log says so and adds that generation is being re-paid for without a reason; a *different size* is the data really changing. The byte-stability this relies on is a **measurement on one DuckDB build, not a format guarantee** — this is the guard against that changing underneath us.
  - If the marker **cannot be written** — read-only mount, permissions change, or a non-directory at that path — the import still **succeeds** and says loudly that the loop is back, because nothing was recorded and the next import will pay again. A cache write failing must never fail the write that succeeded.
  - Generation failure is a warning and never fails the import.
- `apps/server` holds **no code path that executes a KPI.** The tool surface — `KPIQueryTool`, `ParameterSubstitution` (the injection-prevention and type-validation layer) and `KPIResultFormatter` (7 output formats) — was **deleted, not unwired**. `docs/research/server-adoption-blockers.md` records the state; its specification for the replacement is the *Next delivery* section of `docs/stories/kpi-generation-package.md`.

## Conventions

- Biome style: tabs, width 120, double quotes, semicolons, trailing commas everywhere. `useImportType` and unused imports/variables are errors; `noExplicitAny`/`noConsoleLog` warn. **Enforcement is currently absent** — see the `format:check` note above.
- Strict TS (`noUncheckedIndexedAccess` on) in `apps/server`, `config` and `kpi-generator`; `data-integration` sets `strict: false`. Every package lists the ambient type packages it wants in **`tsconfig.json`'s `compilerOptions.types`** — **not** `package.json`'s `"types"`, which is the *entry point* (`"./src/index.ts"`) and means something else entirely. `apps/server` declares `"types": ["node", "bun"]` (`apps/server/tsconfig.json:10`) while the three workspace packages declare `["@types/bun", "node"]`; both spellings work, and the inconsistency is deliberate-looking but undocumented, so match the file you are editing. The entry matters: without `bun` in that array, `Bun.*` and `bun:test` do not resolve and the `TS2868` errors that follow are unrelated to whatever you just changed. It became load-bearing here — the server's *only* import of the bare string `"bun"` was one line in the now-deleted `infra/config/resolve.ts`, so removing that file alone would have left `Bun` unresolved and the type gate red.
- New packages use relative imports and no `@/*` alias — as good practice, **not** as a fix: the alias is vacuous and there are zero alias errors.
- Single `master` branch, no CI, no PR workflow.
