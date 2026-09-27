# Run the generation gate on boot, and lay `apps/server` out by responsibility

- Status: Shaping
- Classification: **structural.** Nine production modules and a dead barrel become eight modules
  and two entry points, organized by what changes for what reason instead of by upstream package;
  every `import.meta.*`-derived runtime path is removed; and the process that reads the metric
  layer becomes the process that may write it.

## Outcome

**One module owns "import, decide, pay," and one owns the boot order.** The gate runs
*import (CLI only) → decide → build the client → generate → record*. The boot runs the gate, reads
the layer **once, after it**, then serves. So the paid step exists in exactly one place with exactly
one trigger policy, and *"fingerprint the database **after** the import writes it"* is enforced
inside the module that does both — not by two call sites remembering.

**Responsibilities are separated by cost class and change reason, not by upstream package.** Engine
lifecycle, dataset ingestion, the paid generation step, and the path statements become four modules
under a boot module, launched by an entry point. The server gains **no new package dependency
edge**: `server → {config, kpi-generator, data-integration}` already exists
(`import-composition.ts:45-48` imports all three).

**Non-goal: this is not a container.** No Dockerfile, no bundler, no `Bun.serve`, no HTTP route.
"Continue serving" means *hold the resolved state, stay alive, answer SIGTERM*. The SvelteKit
frontend is a separate application and image; nothing here serves it and nothing here obstructs it.

## Scenarios

- Given a resolved metric-layer root and a data file whose fingerprint matches the recorded marker,
  when the process boots, then generation is **not** run, **no LLM client is constructed**,
  `OPENCODE_API_KEY` is never read, and the layer is read once and held.
- Given a data file with no marker, when the process boots, then the gate asks the layer how many
  KPIs it holds (to tell a removed marker from a fresh clone), runs the generator, records the run,
  and the serving read **returns the KPIs just written** — with no reload, because the gate and the
  boot share one `ConfigLoader` and `write()` resets the memo.
- Given `OPENCODE_API_KEY` absent or empty and a data state that *needs* generation, when
  `db:ops:import` or a boot runs, then the client is constructed *after* the decision and *inside*
  the gate's failure isolation, so the throw becomes a warning on **stderr**: **no marker
  recorded**, the import and the layer read both succeed, and **the next import and every
  subsequent boot over this same data re-attempt the full ~10-minute run** — which the warning says
  out loud. See *Exit code and the re-pay*.
- Given a data file that does not exist yet and no marker, when the gate runs, then it reports it
  cannot fingerprint and generates anyway — a warning, never a failure. (But see *The fail-open
  chain*, which is why the path is pinned by location, not only by consistency.)
- Given the import, when `db:ops:import` runs, then it hands the schema and workbook paths to the
  same gate, which imports, decides, and pays in that order. `--force` and the boot's
  `KPI_GENERATION_FORCE` feed **one** value, so an operator has the same escape hatch from both
  entry points.
- Given a layer that is both-empty (`get()` throws), when the process boots, then it warns and
  starts; given a layer that fails to read while the catalog is non-empty, then it still fails
  fast. Both behaviors survive verbatim.

## Constraints

- **Measured behavior that must not change**, and the case-by-case ledger that guards it, are in
  **Protection**. That section is the single home of every count in this card.
- **One CLI behavior change is accepted, and it is a fix, not a move.** `import-ops-data.ts:60`
  builds the LLM client *before* the composition and *outside any catch*, so a missing key aborts
  `db:ops:import` with exit 1 **before the import runs**. Inside the gate, the import runs,
  generation warns, no marker is recorded, and the CLI exits **0** — which is what the module's own
  rule already says, and which the eager construction violated. Cost: *Exit code and the re-pay*.
- **Sequential only, never `Promise.all`.** `DuckDBStructuredEngine` shares one `DuckDBConnection`
  with no mutex.
- **The marker stays in the app.** It cannot move into `packages/kpi-generator`, whose
  `surface.test.ts:74-88` fails any `node:fs` import there: it is application policy over an
  application path.
- **`ConfigLoader`'s constructor must stay I/O-free** (`config-loader.ts:216-221` is an empty-string
  check plus an assignment; the memo is set only inside `get()`, `:229-239`). The step-3/step-5
  argument rests on it, and it is **currently unasserted**; slice 2 adds the case.
- **Out of scope, not deferred-and-forgotten:** the bundler choice, the Dockerfile, the Hono
  server, the SvelteKit frontend, the `data_example/` **gitignore** question (distinct from the
  tracked-ness fact below, which *is* in scope as a design input), and the `otel-collector` compose
  defect.

## Boot order, stated unambiguously

The user's phrase *"create configloader instance, reads config from ENV or default"* resolves the
**root path**, not the contents. Reading contents there would memoize an empty layer and then serve
it after generation wrote 29 KPIs — the exact stale-memo fear that made reload worth debating. The
ordering dissolves that fear instead of solving it.

| # | Step | Touches disk? | Notes |
|---|---|---|---|
| 1 | Resolve the paths from ENV or default | no | strings only |
| 2 | Open the data-integration instance | yes | `strictEngines: true` — **Chroma must be up** |
| 3 | Construct `ConfigLoader(metricLayerRoot)` | **no** | the invariant above |
| 4 | Run the gate: *import (CLI only) → decide → build the client → generate → record* | yes | |
| 5 | `get()` the layer, once | yes | **this** is the read; step 3 resolved a path only |
| 6 | Health check, then serve | yes | register SIGTERM/SIGINT, stay alive |

**Why the step-5 read is not stale even though step 4 may have read the layer first.** The gate's
no-marker branch calls `layerKpiCount` → `get()`, which populates the memo *before* generation
writes. That is safe because generation writes through **the same loader** (`generateKPIs` may only
write via `configLoader.write`, pinned by `surface.test.ts`), and `write()` leaves the memo equal to
post-commit disk including after a partial commit. This part is **testable**, and is tested: a
counting fake loader asserts the post-generation read reflects the write, with no reload.

**What is served when the pipeline is skipped or fails.** The layer as it stands: `domains: 6,
kpis: N`, N ≥ 0. `N === 0` is a warning naming `OPENCODE_API_KEY` and the recorded zero-KPI run, not
a crash; both-empty warns and starts. The residual cost of no-reload, stated: if a human edits the
YAML between steps 4 and 5, the server serves the memo, not the edit — now intentional, because the
serving view is the one the gate just reconciled.

**The process continues serving.** Exiting after a successful boot would put a `restart: always`
policy into a loop that re-runs the pipeline 10 minutes later for nothing, and would defeat the
SIGTERM handler `main.ts` already registers. Exit-and-restart would be right only if boot were a
separate **init container** from the serving container — a compose change, and compose has no app
service today.

**Deployment precondition, not a blocker.** The marker sits beside the db, so on a **shared volume**
a second replica reads the first replica's marker and skips: boot-time generation is coherent there.
It is incoherent only with a **per-replica private db**, which is not a deployment anyone would
choose. The gate's log line already names the marker path, so a replica that skips says which marker
it read.

## Resolved paths: every default, stated

`resolvePaths(env = process.env, base = process.cwd())` is the app's **sole** source of these paths
from slice 2 onward — no second derivation survives, in the gate or anywhere else.

| Path | ENV | Default | Notes |
|---|---|---|---|
| metric-layer root | `METRIC_LAYER_ROOT` | `join(base, "config", "kpis")` | `base` is the app root; equals today's `config-path.ts` result when cwd is `apps/server` |
| data file | `DUCKDB_PATH` | `join(base, "data", "bi.db")` | **passed explicitly** into `DataIntegration` as `structured.databasePath`, so app and engine cannot disagree |
| import schema | `OPS_SCHEMA_PATH` | **none in app code** — below | the package script supplies one |
| import workbook | `OPS_EXCEL_PATH` | **none in app code** — below | the package script supplies one |

`base` is a parameter, not a hidden path. Taking it as an input is what makes a default a *value*
the tests can assert (`"data/bi.db"`) rather than an accident of where the test runs.

**The two import inputs: no default in app code, one in the script.** **`data_example/` is
untracked** — `git ls-files data_example` is empty and `git check-ignore` finds no rule, so a fresh
clone does not have it. It is operator-supplied, and a default inside `apps/server` would point at a
directory a fresh clone does not have. `apps/server/data_example` does not exist either, so a
cwd-relative `./data_example/schema.sql` resolves to nothing and reproduces exactly the
unreadable-workbook failure `trigger:21` pins as **propagating**. The four byte-identical wrong
literals in `import-composition.ts:96-97` and `test-data-importer.ts:17-18` are **deleted, not
relocated**.

The default moves into the **`db:ops:import` package script**, in the only form that preserves the
operator's positional arguments (all three forms measured on Bun 1.3.10):

```jsonc
"db:ops:import": "OPS_SCHEMA_PATH=${OPS_SCHEMA_PATH:-../../data_example/schema.sql} OPS_EXCEL_PATH=${OPS_EXCEL_PATH:-../../data_example/ops_db_export.xlsx} bun src/scripts/import-ops-data.ts"
```

Bare literals in the script **fail**: `bun run db:ops:import a.sql b.xlsx` appends, so argv becomes
`[<default1>, <default2>, "a.sql", "b.xlsx"]` and a positional parser reads the **defaults** —
the operator's paths are silently ignored. `${1:-default}` **fails** the same way: `$1` is not bound
to the args `bun run` appends. The `VAR=${VAR:-default} bun …` form **works**: argv is exactly what
the operator passed, the default applies only when the variable is unset, and an operator-supplied
`OPS_SCHEMA_PATH` wins. Measured with and without positionals, and with `--force` alone.

**Precedence: positional > operator ENV > script default.** The default exists **only on the
package-script path**: `bun src/scripts/import-ops-data.ts` with no ENV and no positionals is a hard
error naming the two variables. That is why the resolver returns them as `string | undefined` and
never invents a value.

### The fail-open chain, and why both assertions are kept

A wrong default is not caught by consistency: wrong default → fingerprint throws → the gate logs
"generating anyway" → generation runs → the marker is written with `fingerprint: ""` → the *next*
boot does not match `""` and pays again, **per restart**. An unbounded cost behind a healthy-looking
deploy, and the worst failure mode this design can produce.

| Axis | Before | After | Verdict |
|---|---|---|---|
| **metric-root location** | untested | the default must resolve to a `domains/` holding the **6 committed files** | **stronger** |
| **data-file location** | `defaultDataFile()` derives the app root from `import.meta.url`; cwd-independent, so no test can pass its own base and no test can be fooled by a wrong base | the default is `base`-relative, so a test *does* pass its own base — and therefore **cannot** fail when the default's base is wrong | **weaker, and stated as such** |

One axis is traded for the other, deliberately, and the trade is only sound because the *metric root*
is the one value a caller cannot invent. The data-file axis is covered by the exact-path-plus-parent
assertion and by the rehearsal, which launches with a real cwd. Both assertions from the old test
are kept — exact path **and** `existsSync` — and its comment (*"a path that is one level short fails
open"*) carries over verbatim as the reason the metric-root case exists.

## The gate's dependencies

`GateDeps` is a **composition interface**: **four required values, four optional fields.** The rule
is *every optional field is either a production switch or an implementation seam with a named test
obligation* — and both kinds are enumerated below, so the census is checkable.

| Field | Kind | Why |
|---|---|---|
| `data: DataIntegration` | required | needs DuckDB + Chroma; the boot-order suite must fake it |
| `configLoader: ConfigLoader` | required | one loader, shared with the serving read; the memo argument depends on it |
| `llmFactory: () => LLMClient` | required | `readApiKey` throws at construction and `createZenClient` calls it eagerly (`llm.ts:78-86, 160-165`), so a client in `deps` would throw **synchronously, outside the gate's isolation** and Scenario 3 would be untestable. Called *after* the decision, *inside* the existing `try/catch` |
| `dataFile: string` | required | the gate builds its own `GenerationRecord` from it |
| `force?: boolean` | **production switch** | the CLI flag and the boot's `KPI_GENERATION_FORCE` |
| `import?: { schemaPath; excelPath }` | **production switch** | the CLI asks for the data refresh; the boot omits it and `tables` is `{}` |
| `generate?: GenerateFn` | **implementation seam** | see below |
| `importData?: ImportDataFn` | **implementation seam** | the *implementation* of the import step, defaulted to the import module's real one. The 22 re-pointed trigger cases that exercise the import step must substitute two file reads plus engine work; there is no second production reason to pass it |

**Why `generate?` is not optional-to-omit.** `llmFactory` cannot stand in for it. Every case that
pins a *generation outcome* — the stickiness rule, the partial-result rule, the `skipped`-array
rule, the marker-write rules, both failure-isolation cases, and `T22` — must control
`GenerateKPIsResult` directly. With `data` a stub, the real `generateKPIs` reaches `probeQuery` and
throws, so the gate returns `failedGeneration` with `llmCalls: 0` — always the transport branch,
leaving the zero-KPI and partial branches **unreachable through production code alone**. Fifteen
cases could not be written. `generate?` defaults to `generateKPIs`; without it the ledger's "no
assertion weakened" claim is false.

**The record is not injectable.** It is constructible from `dataFile` inside the gate, and the
boot-order suite uses a **real** `GenerationRecord` over a temp data file — more faithful than a
fake, and it keeps the design constraint honest: *a caller gets tables and a generation result; it
does not learn that a marker exists.*

**No `| null` in the result.** With `skipGeneration` dead there is no producer of `null` — the gate
always reaches a decision, and a skip is a `GenerateKPIsResult` with `ran: false`. The CLI's
`if (generation !== null)` guard (`import-ops-data.ts:71`) becomes unconditional.

**Who imports.** The gate does: `tables` **is** the imported table set, and `{}` at boot. The
alternative was rejected because it makes *"fingerprint after the import"* a rule two call sites must
not break with nothing enforcing it, and moves the pin that protects it (`T22`) to a script with no
test harness.

### Illustrative shape

Non-binding. Names, exports, and placement are the developer's; ownership, seams, and ordering are not.

```ts
// boot — the six steps, fully injectable, required deps, no defaults inside
boot(deps: { paths: ResolvedPaths; dataLayer: DataLayer; configLoader: ConfigLoader; llmFactory: () => LLMClient }): Promise<void>

// generation gate — import (optional) → decide → build the client → generate → record
runGenerationGate(deps: {
  data: DataIntegration; configLoader: ConfigLoader; llmFactory: () => LLMClient; dataFile: string;
  force?: boolean; import?: { schemaPath: string; excelPath: string };
  generate?: GenerateFn; importData?: ImportDataFn;
}): Promise<{ tables: Record<string, DataReference>; generation: GenerateKPIsResult }>

// generation record — 1 constructor + 2 methods replace 8 exports
new GenerationRecord(dataFile: string)
  .decide(opts: { force?: boolean; layerKpiCount?: () => Promise<number> }): Promise<Decision>
  .record(decision: Decision, outcome: { llmAttempts: number; written: number; summary: string }): Promise<void>
```

`Decision` carries `fingerprint` and `dataBytes`, and `record` takes the *decision* rather than loose
values — so the recorded fingerprint can only ever be the one the decision was made on. Today's
signature accepts a `markerPath` and a `dataFile` that need not correspond; the object makes that
unrepresentable, and it is the state that moves out of three option-bag call sites.

## Delivery slices

Each lands green, and each introduces at most one new responsibility.

1. **Make the suite reachable.** Add `"test": "bun test src"` to `apps/server/package.json`.
   — *Nothing structural changes; this is the gate every later slice verifies against.*
   verification: `bun run test` from the root goes **3/3 → 4/4** packages and `server`'s 59 cases
   run. This falsifies `AGENTS.md:16` (*"defines no `test` script **by design**"*) in the very
   first slice, so that line is edited here.

2. **One statement of where things live, and the pin that makes it trustworthy.** The resolver and
   its defaults; the data file passed explicitly into `DataIntegration`; all three
   `import.meta.url` sites converted and the four wrong literals deleted; the two import inputs left
   with **no app-code default** and a script default added. The resolver is the **sole** source from
   this slice on — `defaultDataFile` is not "made private in slice 3", it ceases to exist, and slice
   3 receives a `dataFile` value. Adds `METRIC_LAYER_ROOT`, `DUCKDB_PATH` (absent from
   `.example_env` while every other key is present), `OPS_SCHEMA_PATH`, `OPS_EXCEL_PATH`.
   **One file outside `apps/server`, deliberately:**
   `packages/config/src/__tests__/config-loader.test.ts` gains one case — `new ConfigLoader(<a path
   that does not exist>)` returns without throwing, and the **subsequent** `get()` rejects with
   `/Failed to load KPI configuration/`. Assertable because `config-loader.ts:216-221` is a length
   check plus an assignment and `:229-239` wraps `readConfig`; "neither throws nor touches disk" had
   no seam to assert. `AGENTS.md:28` goes **39 → 40**.
   — *One new responsibility: where things live.*
   verification: `pure` — the location/existence/consistency assertions above, the env-permutation
   cases, the **three relocated cases** in the *Protection* ledger, and the `import.meta.` gate.

3. **The generation gate.** One module owning *import → decide → build the client → generate →
   record*. The marker becomes a class constructed with the data file: `decide(force,
   layerKpiCount)` and `record(decision, outcome)`. `generate?` and `importData?` are the two
   implementation seams, both defaulted to the real implementations.
   — *One new responsibility: the paid step, and the decision to take it.*
   verification: `pure` — the **re-pointed and relocated cases** in the *Protection* ledger, none
   weakened, with `generate?` present so the outcome-controlling cases are writable at all, plus a
   missing-`OPENCODE_API_KEY` case asserting the stderr warning, the absence of a marker, and a
   completed pipeline.

4. **The boot order, in a module that can be tested.** `src/boot.ts` exports the six steps as
   `boot(deps: BootDeps)` with **`BootDeps` required and no defaults inside it** — the entry is the
   only place defaults are applied, so a substitute supplied by a test is guaranteed to reach the
   gate. `src/main.ts` keeps the real wiring and calls `boot`. **`DataIntegrationFactory` is
   relocated to the data-access module here**, not written later, so the order has a real owner
   rather than a hand-rolled `ServiceContext` bridge that slice 5 would delete: that is a move, not
   a new responsibility, since the factory already does exactly this job.
   — *One new responsibility: the order.*
   verification: `integration` — real `ConfigLoader` on a temp root seeded with the 6 committed
   domain files, real filesystem, fakes for the two external systems (the data layer needs
   DuckDB+Chroma; `llmFactory` is paid) and a **real** `GenerationRecord` over a temp data file.
   Asserts: contents read only after the gate; a skip still reads once and serves; a zero-KPI
   outcome warns and starts; a both-empty layer warns and starts; an unreadable layer with a
   non-empty catalog still fails fast. The new ADR and the ADR-0001 amendment land here, because
   they record *this* decision.

5. **The entry point, the launch path, and everything nothing calls.** `src/main.ts` calls `boot`
   at module top level, so **`import.meta.main` is deleted** — and the guard's only real job was
   stopping `bun test` from booting the server, which the new layout makes structurally impossible
   (no suite imports the entry; the suite imports `boot.ts`). Deleting it rather than making it
   transpile-tolerant is the point: under a transpile that makes it falsy, `main()` never runs and
   the process **exits 0 having done nothing** — under `restart: always`, an unbounded no-op loop
   that reads as a healthy deploy. A top-level `boot` call is stronger, because **a boot that does
   nothing is no longer expressible**. The cost, stated: **`main.ts` is no longer importable as a
   library**. Add the `start` scripts below, because **no launch path exists today** (no
   `start`/`serve` script in any `package.json`, no app service in compose, no Dockerfile, nothing
   naming `main.ts` as a command) and a deleted guard without one leaves the process with no way to
   run. Then: `ServiceContext` and `ServiceContext.reset` deleted (the latter provably redundant —
   `shutdown()` already nulls both fields); `TestDataImporter` split; the barrel deleted.
   — *One new responsibility: none. Launch path, removal, naming.*
   verification: `pure` — the reachable suite stays green; the type criterion below; `bun run start`
   boots and logs the six steps against real infra (**the rehearsal**); `grep` for every removed name
   returns only doc references, updated per `docs/tasks/server-boot-pipeline/00-affected-docs.md`; and
   the `import.meta.` gate returns **nothing**.

### The `import.meta.` gate

One copy-pasteable line, deliberately **broader** than the fragility it guards:

```sh
grep -rn "import\.meta\." apps/server/src --include="*.ts" --exclude-dir=__tests__
```

It bans `import.meta.url`, `import.meta.main` **and** `import.meta.env`, not only the one that
motivated slice 2 — a developer who narrows it to `import\.meta\.url` has broken slice 5 and does
not know it. The pattern and the exclusion are separate decisions: test files may legitimately use
`import.meta`, and today the exclusion happens to match nothing, so it is a **policy** stated for
the future rather than a measured fact.

### The entry point's launch path

`apps/server/package.json` gains `"start": "bun src/main.ts"`; the root gains
`"start": "bun --filter=server run start"` (no root `start` exists, so no collision; the filter
resolves with cwd = `apps/server`). **The rehearsal launches through `bun run start`**, so the
documented path is the rehearsed path. `AGENTS.md:7` and `docs/CONTEXT.md:52` currently call
`src/main.ts` the **entrypoint**; after this slice it is the entry *file* and `start` is the entry
*command*.

### The type criterion (stated so "green" is not a lie)

`bun --filter=server run check-types` **exits 2, and that is expected.** The criterion is the error
*list*, not the status: **errors in `apps/server` files: 0**; **total: 1** —
`packages/data-integration/src/v2/ingestion/documents/text-extractor.ts(5,22)` `TS7016` (missing
`@types/pdf-parse`), reached because workspace `exports` point at `.ts` source. Fixing that
pre-existing error, or adding a second, is a **regression**.

## Protection of the measured behavior

**This section is the single home of every count in this card.** Slice verifications and the Module
Map reference it; they do not repeat its numbers. Numbers drift when a figure is restated in five
places, which is exactly what an earlier revision of this card did.

### The partition

**59 = 12 dead + 5 surviving + 3 relocated + 39 re-pointed.** Net live: **47.**

| Bucket | Count | What |
|---|---|---|
| **Dead** | **12** | `service-context.test.ts` (5), `data-integration-factory.test.ts` (5), `skipGeneration` (2: `import-composition.test.ts:135`, `trigger:469`) — 0 production callers, and the exact inverse of the new `import` switch, so the new interface cannot express it |
| **Surviving** | **5** | the other cases in `import-composition.test.ts`, re-pointed |
| **Relocated** | **3** | marker cases that touch symbols becoming private, so they cannot be "re-pointed" — they move to the resolver |
| **Re-pointed** | **39** | 17 in the marker suite, 22 in the trigger suite — none deleted, no assertion weakened |

The 12 dead are all shallow: five assert only the *uninitialized* state; five never get past
`getInstance` throwing, `isInitialized()` false, `getConfig()` undefined and a no-op close, and
their one substantive case asserts a property of a local object literal using a `duckdb` key
`ConfigOverrides` does not have (`structured` / `vector` / `ingestion`), so it would pass against any
implementation at all. **The 42 marker/trigger cases are the dense, faithful ones** — which is why
this reorg is verifiable at all.

### The marker suite (20 = 3 relocated + 17 re-pointed)

**Relocated (3)** — to the resolver, because they name the marker's filesystem and are therefore not
the record's interface:

- `M5` *"lives beside the derived database, under the data directory's own name"* — the
  `data/bi.db` half relocates. Its `MARKER_FILENAME === "generation-marker.json"` half is
  **subsumed**: `M8` (round-trips) and `M11` (records a zero-KPI run) already prove a marker is
  created beside the data file and read back through the record's own path, so the constant's value
  is an implementation detail and making it private is consistent. This is what keeps the resolver
  from needing a second statement of the marker path.
- `M6` *"resolves to apps/server/data/bi.db, not one level short"* — relocates, **and weakens on
  the data-file axis**; see the trade table.
- `M7` *"honours DUCKDB_PATH, and the marker then follows the database"* — relocates; the "marker
  follows" half is now structural, since the record derives the path from `dataFile`.

**Re-pointed (17)** — at the record's `decide` / `record` interface, numbered as in the file:

- fingerprint (4): *`M1` is sha256 over the file's bytes, hex, prefixed so the algorithm is
  self-describing* · *`M2` differs when a single byte differs* · *`M3` covers the main file only,
  never the write-ahead log beside it* · *`M4` a missing data file is an error, not a silent
  fingerprint of nothing*
- marker file (4): *`M8` round-trips, and records more than a bare hash* · *`M9` a missing marker
  reads as null rather than throwing* · *`M10` a corrupt marker reads as null, so a bad write cannot
  wedge the import forever* · *`M11` records a zero-KPI run, which is the whole point*
- `decideGeneration` (5): *`M12` a matching fingerprint skips, and the reason explains what was
  already paid for* · *`M13` a differing fingerprint generates, and the reason shows both hashes* ·
  *`M14` no marker at all generates, which is the fresh-clone case* · *`M15` `--force` generates
  regardless, and says so* · *`M16` a corrupt marker generates rather than skipping forever*
- diagnosability (4): *`M17` a different size reads as the data really having changed* · *`M18` the
  SAME size with a different hash is named as non-determinism* · *`M19` the size is recorded and
  round-trips, so the diagnosis survives a restart* · *`M20` the skip reason carries the previous
  run's summary, which is what says why*

### The trigger suite (23 = 1 dead + 22 re-pointed)

**Dead (1):** `T23` *`skipGeneration still bypasses the whole hook, marker included`*.

**Re-pointed (22)**, grouped by the decision each protects:

- *the decision and its reasons (7):* `T1` no marker at all (fresh clone) · `T2` a deleted marker is
  distinguished from never having generated · `T3` the skip path does not read the layer: the hint is
  lazy · `T4` an empty layer with no marker reads as never generated · `T5` a missing marker is not
  a hard error when the layer cannot be read · `T6` matching fingerprint: 0 LLM calls · `T7`
  differing fingerprint: generates
- *forced and sticky (4):* `T8` `--force` generates regardless, and rewrites the marker · `T9` a run
  that wrote 0 KPIs still writes the marker, so the next import skips · `T10` `kpis.length > 0` no
  longer short-circuits · `T11` a thrown generation does NOT write a marker, so a crash is not sticky
- *the `llmCalls > 0` rule (4):* `T12` no LLM call completed: NO marker · `T13` no call attempted at
  all · `T14` a PARTIAL result is sticky · `T15` the condition is the field, not a re-derivation from
  `skipped`
- *a marker that cannot be written (5):* `T16` does NOT fail the import · `T17` says the LOOP is
  back, not merely that it failed · `T18` costs a repeated run, and that is what the warning claims ·
  `T19` does not also claim the next import will skip · `T20` a successful write over an empty result
  DOES claim the next import will skip
- *ordering and propagation (2):* `T21` the import throwing: no fingerprint, no marker, no
  generation, and it propagates · `T22` the fingerprint is taken AFTER the import, not before

Every one of the 15 cases above that needs a specific `GenerateKPIsResult` — all of `T9`–`T20` plus
`T22` — depends on `generate?` existing. See *The gate's dependencies*.

### The 5 surviving `import-composition.test.ts` cases

- *`AC-d: a throwing generation hook does not fail the import`* and *`AC-d: a run that wrote nothing
  does not fail the import`* — **restated** as "never fails the pipeline, and never fails the boot"
- *`returns the generation result on success`* · *`a deliberate no-op is not reported as a failure`*
- *`passes the caller's loader through, and never its own`* — it captures `options.configLoader` and
  checks that `force` is absent **from the argument of the substituted generator**, so it exists only
  if the generator is substitutable. It is the single case that proves `generate?` is load-bearing,
  and it must keep pinning both halves.

### Exit code and the re-pay

`db:ops:import` with no key now **exits 0**. Defensible — the command's name promises the *import*,
the import succeeded, and the module's rule is that generation failure never fails the import — but
defensible **only because** the warning compensates:

- **Stream: stderr.** `console.warn`, which Bun and Node both write there. Not `console.log`.
- **Wording:** the existing no-marker warning (`import-composition.ts:286-290`) must be extended from
  *"the next import will try again"* to *"no marker recorded, so the next import **and every boot**
  over this same data will attempt the full run again (~10 min, 6 provider calls); check
  `OPENCODE_API_KEY` and connectivity"*.
- **The link:** with nothing recorded the next run does not match, so the attempt is **repeated in
  full** — a loud, immediate, one-time configuration failure becomes a silent, repeating, paid one.
  That is the cost exit 0 accepts, and it is only acceptable because the warning says it in those
  words on stderr.

## Verification

- **Profile: `integration`** (with `pure` for slices 2, 3 and 5).
- **Evidence:** the relocated + re-pointed cases per *Protection*; the boot-order suite over a real
  `ConfigLoader` and a real filesystem; the one `packages/config` case; the type criterion; the
  `import.meta.` gate; and one real rehearsal, launched through `bun run start`.
- **Rationale:** the risk is ordering and interface shape, not DuckDB or Chroma. The two things
  faked are the two external systems (a live engine pair, a paid provider), whose interfaces are
  already typed and already faked. Everything local — the loader, the files, the fingerprint — is
  real, because a mocked filesystem would be a strictly weaker witness for a claim that is *about
  file bytes*. The boot-order suite uses a **real** `GenerationRecord` over a temp data file.
- **What no test in this repository can catch:** every test runs unbundled, so `import.meta.url`
  still resolves and `import.meta.main` is still true. **No test can catch the regression this reorg
  exists to prevent** — hence the grep gate, and hence deleting the guard rather than narrowing the
  pattern.
- **The rehearsal is two boots, and it needs a key.** `apps/server/data/` holds only `bi.db` — no
  `generation-marker.json`, and `git ls-files apps/server/data` is empty (gitignored at root
  `.gitignore:41`). So the first boot takes the no-marker branch and **pays: ≈10 minutes, 6
  provider calls**. Only the second boot skips. Without a valid `OPENCODE_API_KEY` the first boot
  records nothing and *every* subsequent boot re-pays while waiting for a skip that cannot arrive.
  Precondition: a completed `bun run db:ops:import` with a valid key, i.e. a marker on disk; then
  `bun run start` twice, observing the skip and the served layer. This is the fail-open chain seen
  from the other end, and the same pin answers both.
- **The repository has no working linter, no working formatter, and a 1-error type baseline in a
  dependency. The test suite is the only automated tripwire.** That is why slice 1 exists and why it
  comes first.

## Module Map

Counts are in *Protection*; the "Verified through" column names the ledger rows instead of repeating
numbers.

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| The boot order, once | `src/boot.ts` | `boot(deps: BootDeps): Promise<void>`; `BootDeps` **required, no defaults inside** | everything below | boot-order suite (slice 4) |
| Real wiring + launch | `src/main.ts` (entry) | top-level `boot(realDeps())`; **no export, no guard** | resolver, data-access, loader, factory | rehearsal via `bun run start` |
| Where things live | resolver | `resolvePaths(env?, base?)` → `{ metricLayerRoot, dataFile, schema?, excel? }` | `node:path` | *Protection* → relocated rows; the `import.meta.` gate |
| The data layer's lifecycle | data-access module (relocated in slice 4) | `openDataLayer(): Promise<DataLayer>`; `DataLayer` = `{ data, health(), close() }` | `data-integration` | boot-order suite; rehearsal |
| The operational dataset's shape | import module | `importOperationalData(data, { schemaPath, excelPath })` → table refs; `listImportedTables(data)` → names | `data-integration`, `xlsx`, `node:fs` | *Protection* → surviving rows; rehearsal |
| **Import, decide, pay** | **generation gate** | `runGenerationGate(deps: GateDeps)` → `{ tables, generation }` | `kpi-generator`, `config`, the record, the import module | *Protection* → trigger + re-pointed marker rows |
| What a run cost, and whether to pay again | generation record | `new GenerationRecord(dataFile)`; `decide(...)`; `record(decision, outcome)` | `node:fs`, `node:crypto` | *Protection* → re-pointed marker rows |
| The operational import CLI | `scripts/import-ops-data.ts` | 2 positionals + `--force` | resolver, data-access, gate, **`kpi-generator`** (for `createZenClient`) | rehearsal |

`kpi-generator → {config, data-integration}`, `server → {config, kpi-generator, data-integration}`,
`config → {}` — **unchanged.** Nothing is added to any package; the CLI already imported
`kpi-generator` at `import-ops-data.ts:32`. The CLI no longer names the import module: it asks the
gate for the data refresh and the gate reaches the import module itself.

The engine lifecycle is written **once**, in the data-access module, which both `main.ts` and the
CLI call. `strictEngines: true` and the eager-Chroma requirement are attributes of one module rather
than duplicated coordination in two callers — which is what deleting the singleton holder would
otherwise have cost.

### Design constraints

- **Coordination hidden from callers:** the marker path (derived from the data file, never passed
  separately), the LLM client's construction and session, the import-before-decide ordering, and
  every measured warning move *behind* the gate. A caller gets tables and a generation result; it
  does not learn that a marker exists.
- **Responsibilities deliberately separated:** engine lifecycle from dataset shape (infra vs.
  operational schema); the paid step from the serving path (a reader must see the blast radius
  without reading a comment); the **boot order** from the **real wiring**, so the order is testable
  and the wiring — the one part with no seam — is the only untested part; and, because the import
  inputs have no app-code default while the generated database has one, *resolution* from
  *availability*, so "unconfigured" is an error naming a variable rather than a guess.
- **Public surface justified by:** the gate is the only public entry point into paid work, with two
  production callers. The record's two methods are the seam the tests already used
  (`fingerprintDataFile` / `readMarker` / `writeMarker` / `recordRun` / `decideGeneration` collapse
  into them); `MARKER_FILENAME`, `GENERATION_MARKER_VERSION`, `defaultDataFile`, and the two options
  interfaces become private — **8 marker exports to 1 constructor and 2 methods.**
- **Existing capabilities evaluated rather than reimplemented:** the bundler, the HTTP server, and
  any process supervisor are stack capabilities the repo has not adopted and this card does not
  invent. `ConfigLoader`'s existing memo invariant is reused as the correctness argument for step 5
  rather than replaced with a reload mechanism. `bun run`'s own argument and environment handling is
  the mechanism for the script default, not a hand-rolled parser.

### Alternatives considered

- **Folder per upstream package** (the proposed mechanism: *data-integration here, kpi-generator
  there*). **Rejected: it orphans the workflow.** `import-composition.ts` coordinates all three
  packages, so it belongs to no one folder, and `generation-marker.ts` *cannot* move to
  `kpi-generator` — `surface.test.ts:74-88` fails any `node:fs` import there. The axis would file the
  only code that crosses package lines next to the packages it calls. Cost of the chosen axis: a
  reader expecting package-shaped folders learns one extra idea — the paid step is its own concern.
  **A deliberate departure from the proposed mechanism, in service of the stated goal.**
- **By lifecycle / cost class** (serving-time vs. offline-paid). **The honest runner-up.** It
  separates the LLM from the serving path correctly, but under the settled decision the paid step is
  no longer *offline* — it is the boot path — so the axis names a distinction that no longer exists.
- **The CLI imports, the gate only decides.** Rejected: it makes *"fingerprint after the import"* a
  rule two call sites must not break, and relocates the pin protecting it (`T22`) to a script with no
  test harness. Cost of the adopted alternative: `tables` is `{}` at boot, and the gate's name covers
  a step it does not always take.
- **Test the stickiness rule below the gate** (delete `generate?`, drive `record` directly). Rejected:
  the rule that matters is *"the gate writes a marker iff `llmCalls > 0`"*, a property of the gate,
  not of the record — so the condition itself would go unpinned. `generate?` costs one optional field
  and keeps the assertion where the behavior lives.
- **Keep `ServiceContext` as the single holder, delete only the factory.** Rejected: it keeps the
  throwing-global `data` seam that makes 3 of 4 seams look injectable and the fourth look like a
  trap, plus a static class whose only state is an instance the boot already holds. Cost: two
  doc-named concepts change, which the new ADR records. The eventual Hono layer must therefore be
  built as a **factory that takes the resolved state** — the standard pattern, and the reason this is
  the right direction rather than merely tidier.

## The "one `ConfigLoader` per process" invariant: convention, not enforcement

Stated plainly because an earlier version of this card credited a test with guarding it, and that
test could not fail.

- **Enforced and tested (within one process):** the gate and the serving read must use the **same
  object**. A counting fake loader asserts the post-generation read reflects the write, with no
  reload. This can fail.
- **A convention, not an invariant (across the process):** `ConfigLoader`'s constructor is
  `constructor(configPath: string)` (`config-loader.ts:216`); it has no registry and cannot see other
  instances, so nothing can enforce "one per process." The CLI is a *separate process* by necessity,
  so "constructed in exactly one place" is false as a repo-wide claim.
- **Owner and tripwire:** the boot module owns it. **Where the next slice breaches it:** the Hono
  route layer — a handler needing a KPI's metadata is the one thing in the app that would want the
  layer, and `boot` holds it in a parameter. So the boot must **export** the resolved state (or pass
  it into a route factory), and the review tripwire for that slice is: *no `new ConfigLoader` outside
  the composition root.* Until that slice, the invariant is documentation.

## Affected docs

The line-level list lives in **`docs/tasks/server-boot-pipeline/00-affected-docs.md`**, keyed to
files and assigned to slices. It was moved out of this card because it is a task list, not a design
decision, and it duplicated slice 5's own commitment to update the affected references. What stays
here is the four decisions those documents encode, which *are* design: **generation on boot**;
**the replacement invariant**; **ENV/default path resolution**; and **the entry/boot split** — all
four recorded in one new ADR that lands with slice 4, plus a one-line amendment to ADR-0001's
trade-off.

## Premise corrected

The tests living in `src` are **not** misplaced, and the complaint's premise is wrong. Co-location
is this repository's own convention — `docs/CONTEXT.md` *Conventions*, and all three workspace
packages co-locate under `src/**/__tests__/`. The real defect is that `apps/server/package.json`
defines **no `test` script**, so root `bun run test` (turbo `test`) never reaches 59 cases that pass
today. Slice 1 fixes that in one line, without breaking the convention, and the convention survives
the tree move because `__tests__` directories move with the modules they test.

The twelve cases that die are all shallow, and *Protection* says so case by case. The forty-two
marker/trigger cases are the dense, faithful ones — which is why this reorg is verifiable at all,
and why every one of them is named there.
