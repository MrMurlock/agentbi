# Server adoption blockers: what the extracted metric layer costs to adopt

- Date: 2026-09-27
- Status: research note — no architectural decision taken here
- Supersedes nothing. Companion to [`docs/stories/kpi-generation-package.md`](../stories/kpi-generation-package.md), which is the change's own record; this note is the **input to the next task**, not a second copy of the change.

## Why this file

The metric layer was extracted out of `apps/server` into `packages/config` + `packages/kpi-generator`, and the deprecated subsystems were deleted. The result is that **`apps/server` can no longer execute a KPI at all**: `KPIQueryTool`, `ParameterSubstitution` and `KPIResultFormatter` were deleted, not unwired, and nothing replaced them. A future task must build that surface back.

This note records, as of this tree, the things a reader of the old code would get wrong:

1. what the errors they will meet actually are,
2. what the repository's commands actually do,
3. what the extraction falsified in the project's own documentation,
4. and what the next task has to **decide**, which is a different and harder list than what it has to fix.

Every number here was measured on this tree. Where a figure is inherited from the story card rather than re-measured, it says so.

## Contents

1. [The type-error baseline moved 42 → 1](#1-the-type-error-baseline-moved-42--1)
2. [The `@/*` alias was never the cause](#2-the--alias-was-never-the-cause)
3. [The tripwire also moved for a reason nobody expected](#3-the-tripwire-also-moved-for-a-reason-nobody-expected)
4. [What each repository command actually does](#4-what-each-repository-command-actually-does)
5. [Documentation this change made false](#5-documentation-this-change-made-false)
6. [What a future server-adoption task must decide](#6-what-a-future-server-adoption-task-must-decide) — 6.1 wrong-subset · 6.2 parameter binding · 6.3 each KPI is executed once, by the generator · 6.4 a run that writes nothing is not idempotent
7. [Operational preconditions](#7-operational-preconditions)
8. [The lost capability, named](#8-the-lost-capability-named)
9. [The size ledger, re-derived — and why it is stated rather than verifiable](#9-the-size-ledger-re-derived--and-why-it-is-stated-rather-than-verifiable)

---

## 1. The type-error baseline moved 42 → 1

`bun --filter=server run check-types` was **exactly 42 errors**, byte-identical across every
measurement taken during the extraction (md5 `7127f1d9a262534fafeee45b395f373f`, 11,508 bytes). It is
now **exactly 1**.

### 1.1 What the 42 were

**41 were in `src/tools/` — the directory this change deleted.** 1 was the pre-existing
`text-extractor.ts:5` TS7016, which survives.

By file:

| File | Errors |
|---|---|
| `src/tools/kpi-result-formatter.ts` | 26 |
| `src/tools/parameter-substitution.ts` | 6 |
| `src/tools/__tests__/kpi-result-formatter.test.ts` | 4 |
| `src/tools/index.ts` | 3 |
| `src/tools/__tests__/kpi-query-tool-schema.test.ts` | 1 |
| `src/tools/kpi-query-tool.schema.ts` | 1 |
| `../../packages/data-integration/src/v2/ingestion/documents/text-extractor.ts` | 1 |

By code:

| Code | Count | Class |
|---|---|---|
| `TS2345` | 15 | `noUncheckedIndexedAccess`: a `string \| undefined` / `Record<string, unknown> \| undefined` index or lookup result passed where a definite type is required |
| `TS2532` | 8 | `noUncheckedIndexedAccess`: `Object is possibly 'undefined'` — indexing a possibly-absent index-signature member |
| `TS2769` | 6 | the same, surfacing as a failed `Object.keys(...)` overload because the argument became `Record<string, unknown> \| undefined` |
| `TS2538` | 4 | `noUncheckedIndexedAccess`: `Type 'undefined' cannot be used as an index type` — a lookup result used as a key |
| `TS2322` | 3 | `noUncheckedIndexedAccess`: a possibly-`undefined` value assigned to a definite field |
| `TS2304` | 3 | **not** index access: `src/tools/index.ts:57,69,84` — `Cannot find name 'queryKPITool'`, a symbol the barrel referenced without importing |
| `TS2554` | 1 | **not** index access: `src/tools/kpi-query-tool.schema.ts:21` — wrong arity on a call |
| `TS2307` | 1 | **not** index access: `src/tools/__tests__/kpi-query-tool-schema.test.ts:5` — `import … from "bun/test"`, a typo for `bun:test`, so the test file's own types never resolved |
| `TS7016` | 1 | pre-existing, outside this change: `text-extractor.ts:5`, missing `@types/pdf-parse` |

So **35 of the 41** were `noUncheckedIndexedAccess` consequences in two production files, **6** were
ordinary defects (3 unresolved names, 1 arity, 1 typo'd import specifier), and the last **1** is the
pre-existing one. The two files carrying 32 of the 41 — `kpi-result-formatter.ts` and
`parameter-substitution.ts` — are exactly the two that walk arbitrary JSON with index access, which is
why the refinement bit there and nowhere else.

### 1.2 What the 1 is

`../../packages/data-integration/src/v2/ingestion/documents/text-extractor.ts(5,22): error TS7016: Could not find a declaration file for module 'pdf-parse/lib/pdf-parse.js'`

Pre-existing, unrelated to KPI work, a missing `@types/pdf-parse`. It is on the named allowlist of the
type gate, and it is the reason `bun --filter=kpi-generator run check-types` also reports exactly this
one error and nothing else.

### 1.3 The tripwire file

`/tmp/opencode/baseline-server-tsc.txt` now holds the 1-error output (564 bytes,
md5 `9c4a76d8eb2361b98a8180a6279ea78d`). The 42-error output is preserved at
`/tmp/opencode/pre-slice6-server-tsc.txt` for comparison. Both are outside the repo, so the move is
recorded here rather than in a tracked file. **A tripwire that silently moves is worse than no
tripwire**, which is why this section exists at all: the count is the deliverable, not an accident.

## 2. The `@/*` alias was never the cause

`AGENTS.md` said, and still said until this change corrected it:

> `bun run check-types` currently **fails**: server's `tsc` follows relative imports into data-integration and cannot resolve its `@/*` alias.

**Both halves of that are false.**

- The alias is **declared and never used**. `packages/data-integration/tsconfig.json:19-22` declares
  `"@/*": ["./src/*"]`. `grep -rl 'from "@/' packages/data-integration/src` returns **0 files**; across
  the whole repo (`apps` + `packages`) it returns **0**. Every import in the repository is relative or
  bare-specifier.
- The server's failures were never resolution failures. **Zero** of the 42 were `TS2307 Cannot find
  module '@/…'`. They were `noUncheckedIndexedAccess` errors, all of them inside one directory this
  change deleted.

The follow-on error is the same. What actually happens is that the server's `tsc` follows relative
imports *into* `packages/data-integration` and compiles those files **under the server's own
`compilerOptions`** — a different `moduleResolution` (`bundler` + `allowImportingTsExtensions`) and a
different `types` array from the package's own. That is why the same file is clean under
`bun --filter=data-integration run check-types` and produces the TS7016 under the server.

**A future reader who trusts the old `AGENTS.md` line will go looking for an alias-resolution problem
that does not exist, and will not look at `noUncheckedIndexedAccess`, which was the entire cause.** That
is the reason this finding is recorded rather than just fixed in place.

## 3. The tripwire also moved for a reason nobody expected

Deleting `src/infra/config/` (a dead second config system, zero consumers) moved the count from the
predicted 1 to **10**. The 9 extra errors were not about the deleted code:

```
src/services/__tests__/data-integration-factory.test.ts(8,82):  error TS2307: Cannot find module 'bun:test'
src/services/__tests__/import-composition.test.ts(10,40):       error TS2307: Cannot find module 'bun:test'
src/services/__tests__/service-context.test.ts(8,82):           error TS2307: Cannot find module 'bun:test'
src/services/test-data-importer.ts(68,31):                      error TS2868: Cannot find name 'Bun'
src/services/test-data-importer.ts(72,25):                      error TS2868: Cannot find name 'Bun'
../../packages/data-integration/…/text-extractor.ts(25,57):     error TS2868: Cannot find name 'Bun'
../../packages/data-integration/…/text-extractor.ts(50,30):     error TS2868: Cannot find name 'Bun'
../../packages/data-integration/…/csv-parser.ts(115,17):        error TS2868: Cannot find name 'Bun'
../../packages/data-integration/…/xlsx-parser.ts(12,18):        error TS2868: Cannot find name 'Bun'
```

**Cause.** `apps/server/tsconfig.json` declared `"types": ["node"]`, so `@types/bun` was never
auto-included. `apps/server/node_modules/@types/bun/index.d.ts` is a single line —
`/// <reference types="bun-types" />` — and `bun-types` is what declares the `Bun` global and
`declare module "bun:test"`. The only file in the entire server that ever imported `"bun"` was
`src/infra/config/resolve.ts`, one line of a dead module. **That single import in a dead file was the
only reason the server had Bun's types at all.**

**Verified, not inferred.** Writing a one-line `import "bun";` into the server and re-running moved the
count from 10 to exactly 1; removing it moved it back to 10. Nothing else in the tree changed.

**Fix applied.** `apps/server/tsconfig.json` now reads `"types": ["node", "bun"]`, which is what `tsc`
itself recommends in the TS2868 message and what the other three packages in the repo already declare
(`packages/config`, `packages/kpi-generator` and `packages/data-integration` all set
`"types": ["@types/bun", "node"]`). `@types/bun` was already a devDependency of `apps/server`.

**Why it is worth a section.** The dependency was real, load-bearing for every `Bun.*` call and every
`bun:test` import in the server, and it was satisfied by a file nobody would have thought to protect.
Any future deletion in that package could have silently reintroduced nine errors that look like
unrelated pre-existing debt. A declared dependency is worth more than an accidental one.

## 4. What each repository command actually does

All measured on this tree.

### 4.1 `bun run check-types` (root) — fails, and stops early

```
$ bun run check-types
• Packages in scope: config, data-integration, kpi-generator, server
• Running check-types in 4 packages

kpi-generator:check-types: ../data-integration/…/text-extractor.ts(5,22): error TS7016: …
  Tasks:    2 successful, 3 total
Failed:    kpi-generator#check-types
 ERROR  run failed: command  exited (2)
```

- The first package to fail is **`kpi-generator`**, on the allowlisted TS7016.
- **Turbo aborts there.** `server:check-types` is never reached, and the run reports
  `2 successful, 3 total` — three tasks were even *scheduled*, of four packages in scope.
- `config` and `data-integration` pass; `data-integration` is the gate for its own package because it
  sets `strict: false` relative to its siblings.

So the root command is red for a **pre-existing, allowlisted** reason, and the root command's output
**cannot be used to judge the server**. Use the per-package commands.

### 4.2 `bun run dev` and `bun run lint` — no-ops

```
$ bun run dev
• Running dev in 4 packages
 WARNING  No tasks were executed as part of this run.
  Tasks:    0 successful, 0 total
```

Identical for `lint`. No package in the workspace defines a `dev` or a `lint` script, so turbo resolves
four packages, matches zero tasks, warns, and **exits 0**. There is no linter and no dev server in this
repository. The `lint` task existing in `turbo.json` is a declaration, not an implementation.

### 4.3 `bun run format` / `format:check` — fail repo-wide

```
$ bun run format:check
$ biome format .
biome.json:2:13 deserialize ━━━
  i The configuration schema version does not match the CLI version 2.5.8
    1 │ {
  > 2 │   "$schema": "https://biomejs.dev/schemas/1.9.4/schema.json",
    i   Expected: 2.5.8
        Found:    1.9.4
  i Run the command biome migrate to migrate the configuration file.

biome.json:9:3 deserialize ━━━
  × Found an unknown key `ignore`.
    > 9 │   "ignore": [
```

`biome.json` targets schema **1.9.4**; the installed CLI is **2.5.8**. Biome exits on configuration
errors before reading a single source file, so **nothing in the repository is format-checked or
linted**. The offending keys are the 1.x spellings — `files.ignore`, `organizeImports`, `noConsoleLog`.

**Pre-existing, repo-wide, and not this change's doing.** It is also why two known defects in the
deleted `certifier.ts` (an unused `DOMAIN_SET`, unsorted imports in its test) never surfaced: nothing
ran, and the server sets `noUnusedLocals: false`. Not fixed here, not in scope. `biome migrate` is the
fix, and it is a separate change with its own diff across every file in the repo.

### 4.4 `bun run test` — 3/3

```
 Tasks:    3 successful, 3 total
```

**Unchanged by this change**, and it is 3 rather than 4 by design: `apps/server` has **no `test`
script**. The three tasks are `config`, `data-integration` and `kpi-generator`.

### 4.5 `bun --filter=<pkg> test` is not the command it looks like

This cost real time and will cost it again:

| Command | What actually runs |
|---|---|
| `bun --filter=config test` | **Bun's builtin test runner at the repo root** — it sweeps every test file in the workspace: 339 tests across 26 files, and reports the same for `data-integration` |
| `bun --filter=config run test` | the `test` script of the `config` package: 39 tests, 1 file |

The bare `bun --filter=<pkg> <script>` form collides with `bun test`. **Always write `run`.** The card's
own gate commands (`bun --filter=config test`, `bun --filter=data-integration test`) are written in the
bare form and therefore do not mean what they appear to mean.

## 5. Documentation this change made false

Corrected in place as part of this change. Listed here because the *reason* each was wrong is the part
a future reader needs.

| Document | Was | Now | Why it was false |
|---|---|---|---|
| `AGENTS.md` Structure | "`src/discovery/` is the auto-KPI discovery subsystem" | the two packages are the metric layer; there is no discovery subsystem | deleted |
| `AGENTS.md` Structure | "Root `index.ts` is a Bun-init placeholder" | removed | the placeholder was deleted |
| `AGENTS.md` Commands | "`bun run test` — only runs `packages/data-integration` unit tests" | 3 packages run it; `apps/server` defines none | `config` and `kpi-generator` landed since |
| `AGENTS.md` Commands | "`check-types` fails: server's `tsc` … cannot resolve its `@/*` alias" | fails at `kpi-generator` on an allowlisted TS7016; turbo never reaches the server; zero alias imports exist | §2 |
| `AGENTS.md` Tests | "Run files individually … e.g. `bun test src/config/__tests__/kpi-loader.test.ts`" | the 3 surviving suites under `src/services/__tests__/` | the named file was migrated into `packages/config` |
| `AGENTS.md` Tests | "Never run bare `bun test` in apps/server: `parameter-substitution*.test.ts` hang forever … `kpi-query-tool-schema.test.ts` fails" | removed; **bare `bun test` in `apps/server` is now safe** — the two problems died with `src/tools/` | deleted |
| `AGENTS.md` Env | "Anything that initializes `DataIntegrationService` (server startup, `db:ops:import`, **the discovery verification script**) heartbeats ChromaDB" | the third entry point is deleted | deleted |
| `AGENTS.md` Env | "`db:ops:import` needs an LLM for discovery: `GOOGLE_API_KEY` (Google GenAI, `gemini-3.8-flash`) takes precedence; otherwise `LLM_MODEL` drives Ollama" | needs **`OPENCODE_API_KEY`**, for the OpenCode Zen endpoint (`packages/kpi-generator/src/llm.ts:79-82`). `GOOGLE_API_KEY` and `LLM_MODEL` are not consulted by this path at all. | the provider was replaced in slice 4/5 |
| `AGENTS.md` KPI config | the whole layout description: `options.yaml`, `generated/`, `knowledge-map.yaml`, `KPILoader`, `src/config/kpi-loader.ts`, `reload()`, the default-path lookup | `domains/<id>.yaml` (6 committed) + `kpis/<id>.yaml` (machine-written, empty on arrival); read and written by `ConfigLoader` in `packages/config`; **no `reload`, no default path, no singleton** | the whole surface moved and was collapsed |
| `AGENTS.md` KPI config | "`db:ops:import` … triggers the discovery pipeline … a second import is a no-op **while `config/kpis/generated/knowledge-map.yaml` exists**. Delete that marker … to re-run" | the trigger is `config.kpis.length > 0 && force !== true` (`packages/kpi-generator/src/generate.ts:353`); the marker is gone; `bun run db:ops:import --force` regenerates | the marker was the old guard |
| `AGENTS.md` Conventions | "`bun --filter=<pkg> test` is the package's tests" | it silently runs **every** workspace test file (339/26) unless `run` is written; `AGENTS.md` already documents the trap at §4.5 | the bare-filter form is a repo-wide sweep, not a filtered run |
| `AGENTS.md` Conventions | "Every package declares `\"types\": [\"@types/bun\", \"node\"]` — `apps/server` included" | it names `tsconfig.json`'s `compilerOptions.types`, and the server's actual value, `["node", "bun"]` | `package.json`'s `types` is the *entry point*, a different field; the server's is `["node", "bun"]`, and it became load-bearing when the last bare-`"bun"` import went with `infra/config/resolve.ts` |
| `AGENTS.md` KPI config + `docs/CONTEXT.md` | "the trigger is `config.kpis.length > 0 && force !== true` … a layer that already holds KPIs is a no-op" | a **data fingerprint**: `sha256` of the database the import just wrote, against `apps/server/data/generation-marker.json` | the old guard could not record that a run happened (6 calls, ≈10 min, per import, for a dataset the model cannot certify) **and** would have blocked regeneration when new data arrived. §6.4 |
| `AGENTS.md` Conventions | "data-integration … maps `@/*` to `src/*` (resolved by Bun's tsconfig-paths support)" | the alias is declared and used by **0 files** | §2 |
| `docs/PROJECT.md` Problem/In-scope/Constraints/Status/Priorities | the knowledge-map + certification model, the "golden reference" KPI set, `verify-discovery.ts`, `docs/specs/auto-kpi-discovery.md`, `docs/tasks/auto-kpi-discovery/` | generation via `packages/kpi-generator` behind `ConfigLoader.write`; the layer is **machine-only and may be empty**; the spec, the 7 tasks and the verification script are deleted | deleted / replaced |
| `docs/CONTEXT.md` Ubiquitous language | "hand-written (golden reference, id-protected) or discovered (LLM-proposed, deterministically certified)" | machine-written only; provenance is required, and an existing id is a **skip** in the generator while `write` overwrites | deleted |
| `docs/CONTEXT.md` Ubiquitous language | the **Discovery pipeline**, **Knowledge map** and **KPI candidate / certification** definitions | removed; nothing in the tree builds a knowledge map or runs a certifier | deleted |
| `docs/CONTEXT.md` MetricResult | "Realized in code as `KPIQueryResult`/`FormattedKPIResult`" | **neither exists in the repo**; the shape is a design term only, and the next task must name what realizes it | deleted |
| `docs/CONTEXT.md` Architecture summary | `src/config/`, `src/discovery/`, `src/tools/` entries | replaced by the two packages; `src/infra/config/` and `src/config-path.ts` noted | deleted |
| `docs/CONTEXT.md` Boundaries / Invariants | "discovery regenerates under the same rules (id-protected files are never overwritten)"; "Discovery writes atomically (… marker last, id-protected) and runs at most once per data state"; "Every KPI deployed to runtime has passed deterministic certification … or is part of the migrated hand-written golden reference" | the *write* contract is staged-replica validation plus last-wins overwrite; the *trigger* is `kpis.length > 0`; there is no certification and no hand-written set | §6.1 for the overwrite direction |
| `docs/adr/0002` | Status: Accepted | **Superseded**, naming what reversed it | §6.5 |
| `docs/adr/0004` | Status: Accepted (supersedes ADR-0002) | **Superseded**, naming what reversed it | §6.5 |
| `docs/research/auto-kpi-discovery-from-schema.md` Context | "AgentBIv4 currently uses a hand-curated KPI configuration (`kpi-config.yaml`) with 15 KPIs" | the layer is machine-only; `kpi-config.yaml` and the 15 KPIs are deleted | deleted |

Two things were left alone deliberately, because this change made them **incomplete**, not false:
`docs (deprecated)/` (frozen, untracked, `git ls-files` returns 0) and the general research content of
`docs/research/auto-kpi-discovery-from-schema.md`, which is about the problem rather than the code.

## 6. What a future server-adoption task must decide

Not what it must fix — the fix list is short and mechanical. The decisions below are the ones where a
wrong default ships a silently wrong system, and where the extraction deliberately left the choice open.

### 6.1 A filter matching the wrong *subset* ships silently, and no gate in this repo can catch it

**Re-measured on this tree**, against a `/tmp` copy of `apps/server/data/bi.db` (never the live file):

| Query | Rows |
|---|---|
| `SELECT count(*) FROM sales_order` | **5,972** |
| `SELECT count(*) FROM sales_order WHERE status IN ('COMPLETED','DELIVERED')` | **5,952** |
| `SELECT count(*) FROM sales_order WHERE status IN ('COMPLETED','PAID')` | **20** |
| `SELECT count(*) FROM sales_order_item` | 15,053 |
| tables in `main` | 19 |

`DELIVERED` is not a value in the column. **DuckDB does not validate enum membership on a `VARCHAR`
column**: the query runs, returns no error, and returns 5,952 of 5,972 rows. The missing 20 rows are
exactly the `PAID` population. A KPI built on that filter is wrong, and the only signal is a row count
that looks healthy.

The acceptance bar is `rowCount > 0`, and a 5,952-row result passes it. **There is no static gate
either** — a well-formed `IN` list over a real column is indistinguishable from a correct one without
executing it, and executing it is what already fails to discriminate. The pilot's own
`table.column` check produced **87 false positives** by matching SQL keywords and is not evidence of
anything.

**To decide:** whether the next task adds any check at all for subset correctness, and if so what it
is. Options that were considered and rejected: a static gate (cannot see values), a cardinality
sanity band (arbitrary and dataset-specific), and execution against a reference query (needs an
oracle that does not exist). The honest default may be to *document the exposure* and nothing more.
That is a decision, and it belongs to the task, not to a comment.

### 6.2 `rowCount > 0` is most of the acceptance bar; the **parameters** are the rest

This is the single most important measurement in the whole project, and it is easy to get backwards.

An early pilot run bound **every** date parameter to `2024-01-01` while the data spans
**2025-01-01 → 2026-08-19**. Every date-filtered KPI therefore got a zero-width pre-data window, was
rejected for a reason that had nothing to do with the model's competence, and round-1 survival
collapsed to **19%**. With data-driven binding (`2025-01-01` / `2026-08-20`), **no-rows rejections were
0** across three subsequent runs.

A gate that measures its own stub is worse than no gate, because the number looks real. The 19% was
real, and it measured the stub.

**To decide:** the next task must own the parameter-binding policy for the *query* surface, not just
for generation. `packages/kpi-generator` derives its verification parameters from the data
(`parameters.ts`, `dateWindow`). A rebuilt `QueryKPITool` receives parameters from an LLM, and nothing
in the repository constrains them toward the data's actual range. Whether the query surface gets a
range check, gets the data's date window, or is documented as unconstrained **is the decision**, and it
is worth more than any prompt improvement.

### 6.3 Every KPI is executed exactly once, by the generator — and that is not verification

A reader arriving at this file from "the query tool was deleted" will reasonably assume the KPI SQL in
the layer has never been run. It has. `packages/kpi-generator/src/probe.ts:63` takes each candidate's
`sqlQuery`, binds real parameters to it, and executes it through `data-integration`'s `probeQuery`,
which wraps the statement in an outer `COUNT(*)`. A candidate is admitted on **`rowCount > 0`** and
written; a candidate whose SQL throws, or which returns no rows, is fed back with the engine's own
message and retried.

So every KPI in the layer has been executed once, and passed that bar. Two consequences a rebuild must
not get wrong:

- **The bar is weaker than "it runs".** It cannot detect a filter matching the wrong *subset*: DuckDB
  does not validate enum membership on a `VARCHAR` column, so a filter on values the column does not
  hold returns a plausible wrong row count rather than an error (§6.1). "Generated" is not "verified",
  and a file in the layer carries `provenance.certifiedAt: null` for exactly this reason — the
  generator asserts no certification, because there is none to assert.
- **Nothing executes a KPI at query time.** There is no server path that runs one; the probe runs
  during generation only. The execution above is a *validation* step, not a serving path, and it is
  the reason the layer can be committed at all while still having no query surface.

### 6.4 Decided: a run that writes nothing is idempotent, keyed on a data fingerprint

> **SUPERSEDED — moot, and not corrected here.** Everything from this heading to the end of section 6
> describes a mechanism that no longer exists: the `sha256` fingerprint, `generation-marker.json`,
> `--force`, and the file-size diagnostic. Generation now runs **at boot** against a one-bit presence
> flag beside the layer, and `--force-gen` on the entry point is the only override. See
> `docs/adr/0005-generate-the-layer-once-at-boot.md` and
> `docs/stories/server-boot-pipeline-and-layout.md`. The text is left exactly as written, so the
> record of what was believed — and when — is not lost, and the claims above are read as history
> rather than as a description of the current tree. *(One further note, already superseded even when
> written: the stickiness rule below was reversed by the code to `llmCalls > 0`.)*

**This was an open question and is now closed.** It is recorded as a decision rather than left
hanging, because an open question that has been answered is worse than one that was never written —
a future reader would otherwise re-litigate it or, worse, assume the old rule still holds.

**The problem, measured.** Under the old trigger (`config.kpis.length > 0 && force !== true`) a run
that wrote nothing left the layer empty, so the next `db:ops:import` paid for the whole run again:

| Run | State on arrival | `ran` | Written | LLM calls |
|---|---|---|---|---|
| 1 | 6 domains, **0** KPIs | `true` | 1 | 6 |
| 2 | 6 domains, 1 KPI | **`false`** | 0 | **0** |
| 3 | `--force` | `true` | 0 | 6 |
| 4 | 6 domains, 0 KPIs, proposes nothing | `true` | 0 | 6 |
| 5 | same, again | `true` | 0 | **6** |

Runs 4–5 were the finding: **6 calls, ≈70k prompt tokens, ≈10 minutes, per import, indefinitely**, and
"never tried" was indistinguishable from "tried forty times".

**The decision.** Generation now runs **at most once per data state**, decided by the server's import
composition from a `sha256` fingerprint of the database the import just wrote, recorded in
`apps/server/data/generation-marker.json` beside it.

Three consequences, none of them optional, all of them deliberate:

1. **The fingerprint replaced the old guard; it did not supplement it.** Keeping `kpis.length > 0`
   alongside it would have been actively wrong: after any successful run the layer holds KPIs, so that
   guard would short-circuit and **block regeneration when new data arrived** — the one case
   generation exists to serve. It is removed from `generate.ts`, and `generateKPIs` no longer has a
   `force` option, because it no longer has a trigger. It is a worker: it runs when asked and pays for
   every call it makes.
2. **An empty result is sticky; no result at all is not.** The rule turns on the difference the result
   type already carries, and it is stated on the exact field rather than re-derived from `skipped`, so
   it cannot drift from the number the marker reports:

   | | meaning | marker? |
   |---|---|---|
   | `llmCalls > 0`, `written === 0` | the model ran and certified nothing | **written** — sticky |
   | `llmCalls === 0`, `llmAttempts > 0` | every call failed in transport | **not written** |
   | `llmAttempts === 0` | nothing was even attempted | not written, by the same condition |

   **The transport case is the exception, and it is the one that would have hurt.** A run where every
   call failed has generated *nothing* and decided *nothing*, so there is no result to be sticky about.
   Making it sticky would let a wrong `OPENCODE_API_KEY` make itself permanent: the operator fixes the
   key, re-runs the import, and the marker says the data has been seen — so nothing happens, and only
   `--force` recovers. A configuration error is not a verdict on the data. The next import is free to
   try again, and the warning says that is why.

   **A partial result is sticky, deliberately.** `llmCalls > 0` with some domains failing in transport
   records the marker, because a partial result *is* a result: the loop finished and decided every
   candidate it reached. The alternative reopens the very loop this marker closes — one chronically-429ing
   domain would stop any run from ever being recorded, and every import would pay the full price again.
   The shortfall is not hidden: the marker carries `llmAttempts` and the run's own summary, so the next
   skip states what the previous run cost.

   For the sticky case, the trade stands: a fresh prompt or a new model no longer gets a free attempt on
   every import. `--force` is the only override, and it is the only way back.
3. **The false positive is inherent.** A hash of the *file* is not a hash of the *data*:
   re-exporting the same rows produces different bytes and regenerates. The mitigation is that **every
   decision is logged with its reason**, so a surprising regeneration is visible rather than mysterious.
   Making the hash content-aware would mean reading every table — a different, much more expensive
   decision that was explicitly not taken.

**One sticky class is sticky for a different reason than the others, and the log now has to say
which.** `complex`, `no-rows` and `schema` are all fixed by **different data** — new rows, a corrected
column — so their markers clear themselves when the import changes. `bad-response` is the exception: its
remedy is a **code** change, a better prompt or a different model, none of which alters the database. So a
`bad-response` marker can sit on unchanged data and block a genuine improvement from ever taking effect
until someone passes `--force`. That is the same accepted trade as the rest, and `--force` covers it, but
it is the one case where an operator cannot infer the remedy from the facts, which is why the skip log
carries the previous run's **summary** and not merely its call count: *"made 3 LLM call(s) and wrote 0
KPI(s) — Generated across 1 domain(s): 0 accepted, 0 written; 1 skipped (bad-response 1)"* says which
world this is, and the two need different responses. A counts-only line made them indistinguishable.

**A single malformed response cannot reach the marker**, which is a non-obvious property of how the round
ladder and the stickiness rule interact. `bad-response` is counted under a synthetic `UNPARSEABLE` id in
the per-domain attempt map, so the ladder retries it like any other rejection: with the composition's
defaults (`maxRetries` is not overridden) a single-domain run whose every response is malformed makes
**three** completed calls before the class is recorded — measured, not assumed. The ladder converts a
transient formatting glitch into a decision, so by the time `bad-response` reaches the marker it means a
*sustained* format failure rather than one unlucky response.

A **missing** marker is the one genuinely ambiguous state, and it is disambiguated rather than left to
guesswork: the decision asks the layer how many KPIs it holds (lazily, and only on this path, so the
skip path pays nothing). KPIs present with no marker means the marker was **removed** — the signature of
an accident — and the log says so; an empty layer means this data has never been generated against,
which is the normal first run. `rm -rf apps/server/data/` costs **one** full run and then records
normally; deleting only `generation-marker.json` costs the same one run. Both are bounded at one, which
is the whole improvement over the old behaviour.

**Where the marker is, and why.** `apps/server/data/`, next to the derived database: gitignored by
construction, the import script's own territory, and it keeps `packages/config` at `{ domains, kpis }`.
It was considered and rejected inside `config/kpis/`, which works today only because `ConfigLoader`
reads `domains/*.yaml` and `kpis/*.yaml` and nothing else — that is a convention, not an invariant, and
operational state does not belong in a tracked config directory.

**Why the composition and not the generator.** The decision needs a filesystem and an application path,
and `packages/kpi-generator` may have neither: its own `surface.test.ts` asserts that production modules
import nothing outside `config`, `data-integration` and `@langchain/openai`, so hashing a file there
would fail a test the package already has. The seam was settled by the dependency boundary rather than
by taste. The cost is real and worth naming: `generateKPIs` is no longer safe to call twice by accident,
so a direct caller who forgets to ask pays for every call — and `GenerateKPIsResult.ran: false` is now
produced by the *caller* rather than by the generator.


**One thing is sticky that arguably should not be.** A run that completes with *every* call failing in
transport — a wrong API key, say — records a marker like any other, so fixing the key does not by itself
provoke a retry; `--force` does. The marker records the run's summary, so the cause is visible, and the
rule was kept because "the run finished and produced nothing" is the decision's own wording. A *crashed*
hook records **nothing**, so a transient failure is never permanent.

**The byte-stability assumption is guarded, because it is an assumption.** The measurement above shows
the main file is byte-identical across identical imports *on this DuckDB build*, which is three samples
and not a file-format guarantee. If a future version writes a timestamp or a non-deterministic page
order into the header, every import would regenerate and the old behaviour would be silently restored —
a **cost regression, not a correctness one**, and one that would otherwise be visible only by reading the
log closely. So the marker also records the file's **size**, which is free (the bytes are already in
memory to be hashed) and makes the case self-diagnosing: *same size, different hash* can only be a
non-byte-stable write, and the log says exactly that and adds that generation is being re-paid for
without a reason; a *different size* is the data really having changed, and says nothing more. This turns
"somebody must watch DuckDB's header" into a condition the log reports on its own.

**What was measured to make this work at all.** A file hash is only usable if the file is byte-stable.
On this DuckDB build, a main database file written from identical input is **byte-identical** across
repeated writes into the same path — three consecutive imports produced the same sha256. The `.wal`
beside it is the opposite: it is left behind and **grows on every import** (4,284 → 8,168 → 12,052 bytes
across three identical imports) and is never checkpointed away. So the fingerprint deliberately reads
the **main file only**; hashing the `.wal` would make every run differ and regenerate forever, which is
the bug this closes. Both facts are pinned by tests in
`apps/server/src/services/__tests__/generation-marker.test.ts`.

**The failure mode to know about: `rm -rf apps/server/data/`.** That directory is gitignored and a
plausible "clean up", and deleting it deletes the marker along with the database. Nothing breaks — the
next import finds no marker, generates, pays for one full run, records a marker, and skips from then on.
That is the correct outcome for a fresh state and the wrong one for an operator who meant only to
delete a database, so the log distinguishes the two (see above) rather than failing. The cost of the
mistake is **one run, not a loop** — which is the whole improvement over the old behaviour, where the
same accident cost a run per import, indefinitely.

### 6.5 Two superseded ADRs, and what a supersession mark owes the reader

`docs/adr/0002` (configuration-driven KPI layer) and `docs/adr/0004` (auto-discovered KPI layer) are
both marked superseded by this change, and each mark names what reversed it, because a superseded ADR
that does not say why is a trap: it reads as "ignore this file", when in fact parts of it are still the
authority.

- **0002** survives in substance: the runtime-selects-a-vetted-KPI model, visualization-from-config,
  and parameterized execution are all still true. What reversed is its *file format*
  (`kpi-config.yaml`), its *loader* (`KPILoader` with `visualization-mapping.ts` and a default-path
  lookup), and its *execution path* (`parameter-substitution.ts`).
- **0004** is reversed almost entirely. Its knowledge map, its certifier, its atomic-deploy-with-marker
  pipeline, its `options.yaml` and its 15-KPI golden reference are all gone. What replaced it: the
  layer is produced by `packages/kpi-generator` and committed by `ConfigLoader.write`, which validates
  a staged replica and is **last-wins on collision** — the opposite of 0004's "existing ids are never
  overwritten".

Note the direction change, because it is easy to carry the wrong half forward: 0004 promised
id-protection, the generator's *policy* is to **skip** an id that already exists, and `write`
**overwrites**. Those are consistent (the generator never proposes a clash), but a reader who remembers
only "id-protected" will mispredict `write`'s behaviour.

### 6.6 Where the metric layer comes from, and what that costs the first user

The layer is **machine-only and arrives empty**. A fresh clone has 6 domains and **0 KPIs**. Producing
anything needs `OPENCODE_API_KEY` and a live call; the pilot's own gate recorded round-1 survival
between 57% and 97% across four runs, which is a **~40-point spread at n=30** — larger than any effect
attributable to a change, so **a single run's survival rate is not a measurement of the model**.

**To decide:** whether the next task adds a way to get a non-empty layer without a paid call (a
committed fixture is deliberately *not* one — `packages/config`'s fixtures are test-only and restoring
them as a seed would bring back cross-references the loader tests no longer assert), and what a new
user is told when the first import yields 6 domains and 0 KPIs. `main.ts` warns about it; whether that
warning is enough is a product decision.

## 7. Operational preconditions

- **Bun loads `.env` from the current working directory.** `db:ops:import` is
  `bun --filter=server run db:ops:import` → `bun run src/scripts/import-ops-data.ts`, so its cwd is
  `apps/server` and it reads **`apps/server/.env`**. Docker Compose reads only the **root** `.env`
  (`${POSTGRES_*}` interpolation). Two files, two readers, one rule.
- **The card's recorded precondition is no longer true.** The story card records, as an outstanding
  operator action, that `apps/server/.env` has an *empty* `OPENCODE_API_KEY` while only the root
  carries it. **Measured on this tree: both files now carry a byte-identical, non-empty
  `OPENCODE_API_KEY`** (51 characters; the two values hash identically). The operator has since closed
  it. The general cwd rule still matters — if either file is emptied, generation fails at
  `packages/kpi-generator/src/llm.ts:79-82`, which throws by design rather than falling back.
- **`bun run infra:start` first.** `ServiceContext.initialize()` heartbeats ChromaDB on init, and both
  `db:ops:import` and the server call it.
- **Never open `apps/server/data/bi.db` directly to measure anything.** A read-only DuckDB open replays
  and then checkpoints the WAL, which **rewrites the main file**. Copy the file *and* any `.wal` to
  `/tmp` first and use absolute paths — a `cd` that lands one level short fails *open* against the
  wrong file and only a hash catches it. Every measurement in §6.1 was taken on a `/tmp` copy, and
  `apps/server/data/` is gitignored, so the copy costs nothing.
- `DUCKDB_PATH` defaults to `./data/bi.db` relative to cwd; run scripts from a consistent directory or
  set it explicitly.

## 8. The lost capability, named

Deleted, **not** unwired. The runtime had no HTTP route before this change either (`main.ts:71` carries
the `TODO: Set up API routes`), so what is lost is the *implementation*:

| Deleted | Lines | What it did |
|---|---|---|
| `src/tools/kpi-query-tool.ts` (277) + `.schema.ts` (186) + `index.ts` (129) | 592 | the only `KPIQueryTool`, tool schemas, and the subagent tool surface |
| `src/tools/parameter-substitution.ts` | 376 | the only injection-prevention and type-validation layer over KPI parameters |
| `src/tools/kpi-result-formatter.ts` | 564 | the only `KPIResultFormatter`, covering **7 output formats** |
| `src/tools/__tests__/` (5 suites: 137 + 82 + 239 + 121 + 392) | 971 | including the two that hung forever |

`KPIResultFormatter`'s seven formats — `timeSeries`, `ranking`, `distribution`, `comparison`,
`breakdown`, `matrix`, `value` — are declared by `OUTPUT_FORMATS` in `packages/config` and consumed by
the generator's prompt, but **no code renders any of them**. `ParameterSubstitution`'s guarantees have
no surviving implementation either; the `enum ⇒ non-empty values` refinement in `packages/config`
exists precisely to protect that deleted consumer.

**This surface must be rebuilt, not ported.** Its only implementation is gone, and the specification
for the replacement is the *Next delivery* section of the story card, not this repository.

> **Postscript (2026-10, agent-runtime series S2–S3, DOES NOT rewrite the measurements above):**
> the surface **has been rebuilt**, reference-native, at `apps/server/src/agents/tools/`. Six
> read-only tools (`list_kpis` domain-scoped, `get_kpi`, `describe_reference`, `read_reference`,
> `operate_reference` — filter/aggregate/join/sample as one merged tool —, `describe_database`)
> driven by `deepagents` subagents instead of the old HTTP handler shape. `get_kpi` executes the
> KPI's certified SQL through `bindNamedParameters` — exported from `packages/data-integration`
> together with `assertSelectStatement` as the package's two sanctioned component exports — so
> parameter validation and injection prevention return via `src/agents/tools/kpi-parameters.ts`
> (the deleted `ParameterSubstitution`'s guarantee). The seven-format formatter is **not** rebuilt
> by decision: agents read `describe_reference`/`read_reference` samples and the orchestrator
> aggregates prose. An operator invitation as a REPL (`src/agents/repl.ts`, `--ask` one-shot) is
> the entry point until a web UI exists.

---

## 9. The size ledger, re-derived — and why it is stated rather than verifiable

This section exists because a headline number that cannot be recomputed is worth less than it looks,
and because the first version of this ledger was **wrong** in a way a reviewer caught.

### 9.1 Two different questions, with opposite signs

"What did this delivery do to the tree?" and "what will this commit do to a clone?" are **not the same
question**, and for this delivery they have **opposite signs**. The reason is that most of what was
deleted was **never committed in the first place** — `git ls-tree HEAD` returns **0 files** for every
one of these:

| deleted group | files in HEAD |
|---|---|
| `apps/server/src/discovery/` | 0 |
| `apps/server/config/kpis/kpis/` (31 KPI files) | 0 |
| `apps/server/config/kpis/generated/knowledge-map.yaml` | 0 |
| `apps/server/config/kpis(save-old)/` (22 files) | 0 |
| `apps/server/config/kpis/options.yaml` | 0 |
| `docs/specs/auto-kpi-discovery.md` + `docs/tasks/auto-kpi-discovery/` | 0 |

So there are two figures, and quoting either alone is misleading:

| framing | deleted | created | net | recomputable? |
|---|---|---|---|---|
| **HEAD → working tree** (what the commit will do) | 4,738 / 22 files | 8,147 / 39 files | **+3,409** | **yes**, by anyone, from the repo |
| pre-slice-6 tree → now (what the delivery did) | ~13,600 | ~6,700 | **≈ −6,900** | **no** — the baseline is gone |

The HEAD-recomputable figure is **positive**, which surprises people who expect a net removal. It is
positive because it sees only the ~4,700 tracked lines that went away and counts the ~8,100 new ones,
while the ~10,400 lines of uncommitted deletions are invisible to it. The delivery genuinely removed
far more than it added; a `git diff` against HEAD simply cannot see most of that.

### 9.2 The re-derived ledger, per component, with confidence

The first version of this ledger was assembled by adjusting the story card's figures. That was the
error: three components were re-derived against the tree and the rest were carried over, and **the one
component a third party can check from the repo was the one that was wrong.**

| component | card | re-derived | confidence | how |
|---|---|---|---|---|
| `src/tools/` (10 files) | 2,512 | **2,503** | **high** | `git show HEAD:<file>` per file; `wc -l`, `grep -c ''` and an unterminated-last-line count all agree. Every file is newline-terminated, so the methods cannot disagree — the card's figure is over by 9 |
| old loader suite `src/config/__tests__/kpi-loader.test.ts` | 342 | **166** | **high** | `git show HEAD:<file>`: `wc -l` 165, `grep -c ''` 166 (last line unterminated), 5,687 bytes. **Over by 176** |
| shim arithmetic (`636 + 125 = 761`) | — | **holds** | **high** | 636 = `visualization-mapping.ts` 630 + `config/index.ts` 6, both in HEAD; the 125 is the three re-export stubs, consistent but not independently checkable now |
| `certifier.ts` growth | `+62` | **unverifiable** | **none** | `src/discovery/` has 0 files at HEAD, so there is no reference state to diff against. Labelled unverifiable rather than confirmed |
| `src/discovery/` total (14 files) | 4,863 | 4,925 | **none** | same reason |
| `verify-discovery.ts` | 313 | 313 | medium | measured by two agents before deletion, consistent across both |
| `config/kpis/kpis/` (31), `knowledge-map.yaml`, `kpis(save-old)/`, `options.yaml`, 8 markdown | 5,454 | 5,454 | **none** | never committed; card figures stand unchecked |
| `infra/config/` + `config/server.yaml` | 49 | 53 | high | in HEAD |
| `kpi-config.yaml`, root `index.ts` | **not counted** | 671 | high | in HEAD, deleted, and the card omits both |

**Net effect on the card's arithmetic.** The card's `13,269` is low, but not by the `+531` first
claimed: correcting the loader suite (−176) and `tools/` (−9) against the *same* `+531` decomposition
gives `+355`, and adding the two deletions the card never counted at all (`kpi-config.yaml` 670 and
root `index.ts` 1) brings the total to **`+1,026`**. The first correction was itself derived by
adjusting a card figure rather than re-deriving it, and a second adjustment would have repeated the
error. **This is why the table above is the deliverable and the single net number is not.**

### 9.3 The limitation, stated plainly

**Only 4,067 of the deleted lines are recomputable from git today**, and after this delivery is
committed that number goes to **zero** for the rest: the 761-line shim, the 139-line
`src/config/sql-validator.ts` (which never existed in git at all) and `src/discovery/`'s 4,925 lines
will exist in **no commit and no reflog entry**, because nothing was committed at any point during the
six slices. A HEAD-based net is therefore not merely inconvenient — it is **wrong**, since it
misattributes slices 1–2's in-place rewrites as deletions. And the pre-slice-6 baseline is gone.

So: **treat any single net figure for this delivery as stated, not verified.** The per-component
table in §9.2 is the honest form, and the confidence column is the part that matters — a reader who
knows four of these rows cannot be checked will not mistake them for four that can.

### 9.4 The live config root, as a check that reproduces

`apps/server/config/kpis/` holds **6 files, 24 lines**: `domains/<id>.yaml` for the six fixed
subagents, and **no `kpis/` directory at all** — git cannot track an empty directory, and
`ConfigLoader` creates it on first write. That is the state a fresh clone gets, so it is the one that
matters, and it was verified end to end against a replica of exactly this tree:

```
kpis/ absent -> get() = {domains: 6, kpis: 0}, no throw   (the both-empty rule does not fire)
             -> write() creates kpis/ and commits
             -> a second ConfigLoader (a fresh process) reads the KPI back
             -> a second write is last-wins
```

Those four steps are the check. **A content hash is deliberately not given**: an unverifiable hash is
nearly as useless as a wrong one, and four plausible recipes over the same six files all produce
different digests, so any hash quoted without its recipe invites a reader to "verify" it, get a
different number, and conclude the tree is wrong.
