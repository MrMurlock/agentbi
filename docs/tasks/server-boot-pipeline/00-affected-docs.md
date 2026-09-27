# Affected docs — server boot pipeline and layout

The line-level list for `docs/stories/server-boot-pipeline-and-layout.md`. The **decisions** these
documents encode stay in the card, because they are design; this file is the task list keyed to
files, and it is the only place those file:line references live.

## The four decisions being recorded

1. **Generation runs on boot**, not only on an explicit import.
2. **"No process both generates and serves" is replaced** by "the gate and the serving read use the
   same `ConfigLoader`" — an enforceable within-process rule, plus a *convention* (one loader per
   process) that nothing can enforce and that the Hono slice will breach.
3. **Runtime paths resolve from ENV or default**, not from `import.meta.url`. `DUCKDB_PATH` is
   resolved once and passed explicitly into `DataIntegration`.
4. **The entry and the order are separate modules**: `src/main.ts` is the entry (real wiring, no
   guard, no export), `src/boot.ts` owns the six steps and is the only tested one.

## New ADR

One ADR, four clauses — the same reversal seen from four angles. Lands in **slice 4** with the boot
order, because that is the decision it records. `docs/adr/0001` gets a one-line amendment to its
trade-off at `:50`.

## `docs/`

| Where | What changes |
|---|---|
| `docs/CONTEXT.md:48` (**Domain concepts**) | *"The metric layer's content is produced at import time by generation; … the runtime only ever selects, parameterizes, and executes — **never generates**"* — reversed |
| `docs/CONTEXT.md:52` (**Architecture summary**) | *"entrypoint `src/main.ts` initializes services and reads the metric layer after data init completes"*; and `main.ts` is the entry **file** while `start` is the entry **command** |
| `docs/CONTEXT.md:53` | *"`src/services/` — `ServiceContext` / `DataIntegrationFactory` singletons … `TestDataImporter`"* — all three gone |
| `docs/CONTEXT.md:54` | *"`src/config-path.ts` — the app's only statement of where the metric layer lives"* — the resolver replaces it, and the statement is no longer a single path |
| `docs/CONTEXT.md:78` (**Invariants**) | *One `ConfigLoader` per process* survives as a **convention**; *"No process both generates and serves"* is **replaced** |
| `docs/CONTEXT.md:79` (**Invariants**) | *"No automatic data import at server startup … generation hooks the import, not startup"* — **reversed** |
| `docs/CONTEXT.md` (*Conventions*) | *Tests are colocated `__tests__` dirs* — **kept**, now reachable |
| `docs/PROJECT.md:59` | *"`db:ops:import` performs the operational import and then generates KPIs; `main.ts` reads the layer"* — the boot now generates too |
| `docs/PROJECT.md:61` | *"contains no code path that executes a KPI, and nothing serves one"* — **still literally true: verify, do not rewrite** |
| `docs/PROJECT.md:63` | **caveat, not a rewrite**: *"executed exactly once in its life, and by the *generator*, not by a server"* is true of `probe.ts`, but it now describes a server that *drives* generation. Add that qualifier; the claim stands |
| `docs/stories/kpi-generation-package.md:91` | resolved decision *No process both generates and serves* — superseded by the new ADR |
| `docs/stories/kpi-generation-package.md:244` | ownership row *"Config path … owns `CONFIG_PATH` (2 consumers)"* — the resolver owns 4 |
| `docs/stories/kpi-generation-package.md:245` | adjacent ownership row *"Data access … `ServiceContext`"* — the holder is gone |
| `docs/stories/kpi-generation-package.md:251` | constraint of the same name — superseded |
| `docs/research/server-adoption-blockers.md:459-462` | **already stale, independent of this change**: it describes every-transport-failure as *sticky*, which `llmCalls > 0` reversed. Corrected here, because a doc contradicting the rule the card restates is worse than one that is merely old |
| `docs/research/server-adoption-blockers.md:540` | *"`ServiceContext.initialize()` heartbeats ChromaDB on init, and both `db:ops:import` and the server call it"* — the class is gone, the fact is not (same as `AGENTS.md:34`) |

## `AGENTS.md`

| Line | What changes |
|---|---|
| `:7` | the `apps/server` composition list, the tree, and *"Entrypoint `src/main.ts`"* — `start` is the command |
| `:16` | *"Turbo `test` task, **3/3** packages … `apps/server` defines **no** `test` script **by design**"* — falsified by **slice 1** |
| `:27` | *"3 surviving suites … 16 tests"* — actually 5 suites / 59 tests today; the final count is in the card's *Protection* section and nowhere else |
| `:28` | *"`config-loader.test.ts` (39 tests)"* — **40** after slice 2 |
| `:34` | *"Anything that initializes `ServiceContext` (server startup, `db:ops:import`) heartbeats ChromaDB"* — the class is gone, the fact is not |
| `:37` | *"a missing key **throws by design** rather than falling back"* — the throw survives, but now **inside the gate's isolation**: stderr warning, exit 0, no marker, and a re-pay on every subsequent run |
| `:47` | *"`config-path.ts` is the app's only statement of where that is"* |
| `:50` | *"`db:ops:import` runs the operational import (defaults: `data_example/schema.sql`, …)"* — the defaults move to the package script as `../../data_example/…`; precedence becomes positional > ENV > default; and `data_example/` is recorded as **untracked**, so a fresh clone has none of it |

## In-code comments carrying the old claims

| Where | What changes |
|---|---|
| `src/main.ts:5, 20, 26-32, 103` | three comments asserting no import/generation on startup; *"It never writes — generation happens in the import script, a different process"*; the `import.meta.main` guard (deleted) |
| `src/services/import-composition.ts:40-42, 96-97, 157` | *"Generation never runs on server startup"*; the wrong default literals; the `skipGeneration` branch |
| `src/services/generation-marker.ts:96-113` | `defaultDataFile()` and its *"the two must be changed together"* JSDoc — deleted; that warning survives in the resolver's tests |
| `src/scripts/import-ops-data.ts:21-24, 28, 38-41, 60` | *"no process both generates and serves"*; the *Usage* line's defaults, which move to the package script; the repo-root derivation; the eager `createZenClient` |
| `src/services/test-data-importer.ts:3-6, 44, 60-67, 141-150` | *"TESTING ONLY … should NEVER be used in production"* over a production import path; the wrong default literals; two reach-throughs into the deleted global |

## Slice ownership

- **Slice 1** — `AGENTS.md:16`, `:27`
- **Slice 2** — `AGENTS.md:28`, `:47`; `generation-marker.ts:96-113`; `import-composition.ts:96-97`; `test-data-importer.ts:17-18`; `import-ops-data.ts:42`
- **Slice 4** — the new ADR; `ADR-0001:50` amendment
- **Slice 5** — everything else, plus the four `docs/` and remaining `AGENTS.md` lines
