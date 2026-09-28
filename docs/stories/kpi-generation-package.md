# Extract the metric layer into `packages/config` + `packages/kpi-generator`, and delete the deprecated subsystems

- Status: Ready — **all six slices landed**; awaiting commit
- Classification: **architectural.** The whole metric layer — contract, reader, writer — left `apps/server` for `packages/config`; a second package holds its LLM half; the deprecated discovery pipeline and the agent tool surface are deleted.

## Outcome

**The server holds no code path that executes a KPI.** `apps/server` reads the layer (`main.ts`) and writes it (`import-ops-data.ts`), and that is all. `src/tools/` (2,503 lines) held the only `KPIQueryTool`, the only `ParameterSubstitution` (the injection-prevention and type-validation layer) and the only `KPIResultFormatter`; that surface must be **rebuilt, not ported**. This is a deliberate scope cut: `AGENTS.md` and `main.ts:59-60` already said HTTP routes were unwired, so what is lost is the *implementation*, not a working endpoint.

**But "never executed" and "executed once" are different guarantees, and the card previously blurred them.** `packages/kpi-generator/src/probe.ts:63` executes every candidate's `sqlQuery` through `probeQuery` under an outer `COUNT(*)`, and admission at `:64` is `rowCount > 0` — so **every written KPI has been executed exactly once**, admitted on one predicate that cannot detect a wrong-subset filter. `certifiedAt: null` is precisely because there is no certification to assert. The claim is true of `apps/server`; it was over-claimed of the repository.

**The metric layer is machine-only and may arrive empty.** `config/kpis/kpis/` starts **empty in git** — in fact the directory is **absent**, since git cannot track an empty one. All 31 files go, including the 15 `provenance.source: hand_written` "golden reference" and the 16 previously discovered. A fresh clone has 6 domains and **0 KPIs** and needs `OPENCODE_API_KEY` — a paid call — to produce anything, and slice 4's pilot admitted round-1 survival may be **under 50%**. Verified end to end against a replica of exactly the committed tree: `kpis/` absent → `get()` returns `{domains: 6, kpis: 0}` **without throwing** → `write()` creates the directory → a second process reads the KPI back → a second `write()` is last-wins. **This change commits `config/kpis/domains/*.yaml` (6 files, 24 lines)**, which until now was untracked local state — without it a fresh clone has no `domains/`, `write` throws its own precondition, and the run reports `ran: true, written: 0`.

**In scope:** both packages, the `data-integration` capability, the deletions, migrated tests, the rewired `db:ops:import` trigger, the research doc. **Out, not lost:** the agent tool surface — see *Next delivery*.

## Interface — `packages/config`

```ts
class ConfigLoader {
  constructor(configPath: string)                                   // required. no heuristic, no default, no lookup
  get(): Promise<Config>                                            // memoized: reads disk on first call, in-memory after
  write(kpis: KPIDefinition[]): Promise<WriteResult>                // validates the staged replica, commits, updates the memo
}

type Config = { domains: DomainDefinition[]; kpis: KPIDefinition[] }
type WriteResult = { written: string[]; failed: { id: string; reason: string }[] }   // failed non-empty ⇒ partial
```

No TTL, no expiry, no `reload`, no `clearCache`, no singleton, no default path: the config is read once and held, and only `write` changes it — which updates the memo. `CONFIG_FORMAT_VERSION` describes the format.

**`get()` throws only when domains *and* KPIs are both empty**, and it must: `write()`'s precondition is "declares at least one domain", and the generator reads config before its first write, so **bootstrapping from 0 KPIs is the normal cold-start path**. Keeping the rule keeps `main.ts`'s `catch` live for a genuinely misconfigured root, so `main.ts` carries **two** messages: the `kpis.length === 0` warn **outside** the `catch`, and the both-empty warn inside it. The first must say the layer is machine-only and awaiting a generation run — **and that run reads `OPENCODE_API_KEY`, not `GOOGLE_API_KEY`**; the generation path consults neither `GOOGLE_API_KEY` nor `LLM_MODEL`, and a missing key **throws by design** rather than falling back.

`write` guarantees: each KPI lands at `<configPath>/kpis/<id>.yaml`, **overwriting** any file with that id, and **only after** the complete post-commit layout validates. Domains are never rewritten. It throws on an unknown `domain` or an unvalidatable layout, leaving the real path untouched.

**Nothing outside the package may depend on anything not on this surface.** Gone or private: `readConfig`, `readDomains`, `listKpiIds`, `writeKPIs`, `getKPILoader`, `resetKPILoader`, `load`, `reload`, `clearCache`, all eleven accessors, `SubagentDefinition`, `KPIConfiguration`. `SQLValidator` and `DomainDefinitionSchema` go private. Exported values, 6: `ConfigLoader`; `KPIDefinitionSchema`; `CONFIG_FORMAT_VERSION`; and the three const vocabularies. Exported types, **9**: `WriteResult` (an unexported return type is unnameable, so an earlier count of 8 was wrong) plus the eight contract types.

Removing the singleton was a **breaking change to `tools/`**, not a free consequence of a types-only import: `kpi-query-tool.ts:9` and `kpi-query-tool.schema.ts:11` both `import { getKPILoader }` as a **value**. Everything *else* it consumed was types, and `subagents` had no consumer outside the loader's own grouping — which is why 6 values + 9 types suffices and every accessor became a one-liner on the flat object.

**Shim, slices 1–5 only.** It re-exported `getKPILoader`, `resetKPILoader`, `KPILoader` (`load`, `reload`, `getConfiguration`, `getDomains`, `getAllKPIs`, `getKPIById`), `validateConfigRoot`, `KPIDefinitionSchema`, `SQLValidator`, the three const arrays, and six types. `packages/config/package.json` also exposed a `"./sql-validator"` subpath **solely** for it. Slice 6 removed the shim; the subpath is gone with it.

**Also in `packages/config`:** one shared `slug` schema on **both** `KPIDefinition.id` and `DomainDefinition.id` — a deliberate narrowing, recorded with its named cost (a future `logistica-2` would be rejected) over the alternative of two id rules, one untested. And `enum ⇒ non-empty values`, which guards a **deferred** consumer: nothing shipped reads `parameter.values`.

## Interface — the `data-integration` addition

`FieldStatistics.values?: string[]`; `DescribeOptions { fields?; valuesLimit?; maxValueChars? }` — renamed from `maxValueBytes` because DuckDB's `left(string, n)` counts **characters**, enforced by a test rather than a comment. **One statement per column, always, when `valuesLimit` is supplied**: the value set folds into the aggregate the call already issues, at **zero** extra statements.

```sql
SELECT COUNT(*) …, COUNT(DISTINCT c) AS unique_count, MIN(c), MAX(c) […numeric stats…],
       CASE WHEN COUNT(DISTINCT c) BETWEEN 2 AND <valuesLimit>
            THEN left(string_agg(DISTINCT c, ','), <maxValueChars>) END AS values_csv
FROM t
```

`BETWEEN 2 AND <valuesLimit>` deliberately **excludes single-distinct-value columns** (17 in the real ops data) — a constant adds nothing to a prompt. Omitted `valuesLimit` ⇒ no `string_agg`; **setting it without `maxValueChars` throws `OperationError`**, so a caller must pass both. `describe` splits the bounded CSV after truncation, so the cap applies *transitively* to the array length. **A value containing `,` is accepted lossily** and splits in two — 0 of the 34 qualifying ops columns are affected, and the known counter-examples are `_di_lineage` tables `catalog()` excludes. Accepted: a `,`-skipping guard would silently drop legitimate prompt input.

**Three facts slice 5's consumer must not get wrong.** `values` is `string[]` **even for numeric columns** (63 of 153 ops columns are BIGINT). **Order is not contractual** — `category.id` returns `2,3,4,10,1,5,…`, neither numeric nor lexicographic; use a membership test. **The cost lever is `fields`, not `valuesLimit`** — the gate reduces output, not work. To author a comma-bearing fixture, quote the YAML field: an unquoted comma is split by the ingester.

## Measured facts

| Fact | Measurement |
|---|---|
| **DuckDB does not validate enum membership on a VARCHAR column** | `status IN ('COMPLETED','DELIVERED')` → **no throw, rowCount 5952**; the real filter → 5972. The 20-row `PAID` population is the whole difference. |
| **The engine is the invention signal** | Run 3 produced **13 `Binder Error` / `Catalog Error`**. The pilot's own `table.column` check is **not** the measure: **87 false positives** from matching SQL keywords, then 1 that was probably a subquery-alias shadow. |
| **The verification parameters are most of the acceptance bar** | An earlier run bound every date parameter to `2024-01-01` while the data spans **2025-01-01 → 2026-08-19**, so every date-filtered KPI got a zero-width pre-data window: **16 of 21 round-1 failures**, survival collapsing to **19%**. With data-driven binding, **`no-rows` is 0** across runs 2–4. *A gate that measures its own stub is worse than no gate, because the number looks real.* |
| **The cap is per column, so exposure is `columns × cap`** | At `valuesLimit: 25`, **34 of 153** columns qualify, ~**3.0 KB** total, longest array **21** — the cap never binds. At **6000**, **131** qualify and the sweep returns **~1.99 MB**, longest **5,972** (`sales_order.id`). |
| Statements, measured by wrapping the real engine | `catalog()` = **69**, 17 head reads = **34**, `describe()` over 17 targets = **170**. **The value set adds 0 in all three runs.** Context build ≈ **273**, ~404 ms. |
| Value sets are **not** free, and the original justification was wrong | **211 → 299 ms** with `valuesLimit: 25`; a second run gave 201 → 324. The **property** is settled, the figure run-dependent: **+~90–120 ms, flat in `valuesLimit`** (309 ms at 6000), because the `CASE` is evaluated **after** the aggregate. "The gate is free because `COUNT(DISTINCT c)` is already computed" was **true of the count, false of the set**. |
| Token accounting: **≈1.9 bytes/token, not 4** | First call **11,654 in / 4,890 out**, ~**95 s/call**; a 6-domain round is ~70k prompt tokens. `usage_metadata` is **null**; `response_metadata.tokenUsage` is the populated field. The endpoint reports `cached_tokens`, which **LangChain does not surface**, so cache-hit accounting is unavailable through the adapter. |
| Context, as built | **22,161 B** with value sets, **16,247 B** without; 17 relations / 153 columns / 34 with values. It carries **no relationship section**, so every survival rate is a **floor**. |
| Schema grounding is weaker for the current model family | Gemini invented **0 of 53** relations; `mimo-v2.5` **did** invent a column (`product.unit_price` for `price`) — the property the design leans on *in place of* execution checks. It draws enum literals from the observed sets (enum rejections 0–1) and wraps JSON in ` ```json ` fences, which parsing strips. |
| `@/*` is **vacuous** | Declared in `packages/data-integration/tsconfig.json:19-22`; `grep -rl 'from "@/' packages/data-integration/src` returns **0 files**. Do not read any failure as an alias problem. |

## `write` — the load-bearing contract

**Why a partial commit is safe — stated structurally, not from a corpus.** Every failure mode is *monotone in the added direction*: a duplicate id, an unknown domain, a slug violation and a valueless enum can each only come from a `new` file. Any subset of a validated set is therefore itself valid.

**One clause, because the claim was false for exactly one step.** `commit()` originally removed the `.yml` sibling *after* the rename, so a crash between the two left two files for one id — the only non-monotone step. The order is now reversed, so every crash-reachable state is a subset of a validated layout, the intermediate being the id **absent**. The trade is deliberate: a rename failing after its `rm` leaves the id gone rather than half-replaced, costing one KPI the caller still holds and is told about by the throw.

**`k > 1` is unreachable in principle, not merely untested.** `rename`'s only per-target failure mode is a non-empty directory at the destination — exactly what the reader's scan selects (`config-loader.ts:94` filters on `name.endsWith(...)`, not file type) and what the replica copies, so any pre-existing fault is caught before the first `rename`. Other failures are whole-directory and land on file 1; `EXDEV` is impossible because staging is a sibling. Pinned by `config-loader.test.ts:504`: a fault on the **second** id of a three-KPI batch leaves the root byte-identical and never reaches the commit — **mutation-verified** (making `stage()` skip the copy fails it and 4 others), so the replica's fidelity is load-bearing. **The commit-order fix remains reasoning-only**: it manifests only under `SIGKILL`.

**The root is a directory of files by convention, not by invariant.** A non-file at a KPI path is a hard failure for both reader and writer, reported not skipped; a non-empty `<id>.yaml` directory is a pre-existing condition both reject loudly, and it never degrades into a partial commit. **What the memo holds after a write** is the staged `Config` **minus the failed ids**, computed in memory. *(An earlier draft of this line stated a further "memo invariant" equating it to post-commit disk. That claim is withdrawn and is not restated here or anywhere else; what the code does is described above and that is the whole of it.)* Staging is a sibling `mkdtemp` in a `finally`; `.gitignore` carries `.kpi-staging-*`.

## Resolved decisions

| | Choice | Why |
|---|---|---|
| Packages | `packages/config` (consumes nothing) and `packages/kpi-generator` (`config` + `data-integration`) | Each layer testable alone. `kpi-generator` imports no `node:fs` and no `js-yaml`. |
| `KPILoader` | Replaced by `ConfigLoader` — the whole reader moves, minus cache, singleton and eleven accessors | "Read" is one of the four verbs the package owns. |
| **Memoization, not a TTL**; no `reload` | `get()` loads once; `write()` updates the memo | 5.2 ms. A TTL is a knob with no use. |
| **One `ConfigLoader` per process** | The import script constructs it and passes it to the generator | The one rule that can be broken **silently**: a second instance is a second memo. |
| **No process both generates and serves** | `import-ops-data.ts` generates then `ServiceContext.shutdown()`; `main.ts` reads and never imports the generator | **This, not the 5.2 ms, is what makes memoization safe today.** |
| **A retry is targeted, not blind** | Failing ids, the engine's message, and **targeted context**: column lists of the relations the failed SQL reads, statistics and value sets for the columns the engine names, and `<col> is NOT a column of <relation>` for anything invented. **1,131 B grounding / 2,600 B prompt / 852 tokens** against a first call's 24,948 B / 11,654 and the blind retry's 2,121 B / 772 — **13.7×**. When no relation resolves, the full context goes back. One function, `scopeQuery`, is shared with the pre-probe check | A blind retry *is* the failure being fixed. |
| **Cause chain: necessary, NOT sufficient** | The chain must be walked, but the pilot falsified the stronger claim: run 3's `inventario` repeated the identical `date_trunc` error **in every round**, with the correct columns already in the retry. **Missing context is a contributor, not the cause.** Two explanations remain unseparated and neither is asserted: in-session anchoring, and unreliable adherence to a cast instruction already given | **No prompt-level fix closes this gap.** |
| **The dialect note is necessary, not sufficient** | `date_trunc`/`strftime` on VARCHAR is the one recurring failure class, and **unstable run to run** — gone in run 2, back in run 3 | It must stay; it does not close the gap. |
| **KPI id is a readable slug** | Hard reject, **settled by the pilot**: 0 id-format rejections across four `mimo-v2.5` runs and two model families | **No case for normalization**, which would raise false-clash probability against "a clash means the same KPI". The `certifier.ts` pre-filter was a **stop-gap** for the still-live discovery path (`config-writer.ts:191` rethrows a staged-layout failure, so one dashed id would have discarded the deploy for all six domains); the generator's own is now the real one, and `certifier.ts` is deleted. |
| **A name clash means the same KPI** | The generator skips an existing id; `write` overwrites freely | Only `domain` stays a writer invariant — a bad domain reaches the server's fail-fast read path. |
| **Provider: one OpenAI-compatible adapter** | `ChatOpenAI` against the OpenCode Zen `go` endpoint, model id a **parameter**, `OPENCODE_API_KEY`; 29 models. Pilot ran on **`mimo-v2.5`**, kept for like-for-like; the `pro` variants deliberately unused | `gemini-2.5-flash-lite` and `gemini-2.5-flash` return **404 "no longer available to new users"**, so the earlier pilot is not reproducible. |
| **The session header is a real dependency, not only a win** | One `x-opencode-session` UUID per run, tested as such | **The retry path depends on the provider honouring it**: if ignored, a retry answers with **no context at all** — a failure mode the old full-context design could not produce. Possible anchoring observed, unseparated from adherence. Transmission falls ~13.7×, but **what the prompt sends and what the provider bills differ**, since the provider still bills cached history. |
| `maxCalls: 30`; context built once | Transport failure and budget exhaustion signalled distinctly from bad SQL | 6 domains × 3 rounds = 18 planned. The old generator incremented before awaiting and swallowed the throw, so a transient 429 permanently consumed budget. |
| `options.yaml` deleted; `version` → `CONFIG_FORMAT_VERSION` | Hardcoded `"YYYY-MM-DD"` / `"America/Santiago"` stay hardcoded | No code read the file; deleting a config file must not become a behaviour change. |
| **One committed fixture in `packages/config`** | 1 domain + **3 KPIs**, test-only: `revenue_by_month` (a required `date`), `sales_by_channel` (a required `enum` **with** `values`), `order_count` (**no** parameters) | All 31 real KPI files are deleted, so without it there is no committed example of a valid KPI file anywhere. A **fixture, not a seed** — never restore it into `config/kpis/kpis/`. |

### Reversed project invariants — applied in slice 6

| Source | Reversed |
|---|---|
| `CONTEXT.md:8,31,34,36-40,45,47,51,66,68,69,79` | "id-protected"; the FK-stripping wording; the "Discovery pipeline" and "Knowledge map" definitions; the whole "KPI candidate / certification" paragraph; "never overwriting an existing id"; "marker last, id-protected"; and the "hand-written golden reference + discovered certified set" metric layer |
| `PROJECT.md:15,27,28,46,60,64` | the knowledge-map + certification + `verify-discovery.ts` model, its milestone list, and the "golden reference" set |
| `AGENTS.md` | the layout description, `reload()`, the default-path lookup, the `db:ops:import` args, the bare-`bun test` warning (now **safe**), and the stale `@/*` claim |
| `docs/adr/0002` **and** `0004` | Both **superseded**; `docs/specs/auto-kpi-discovery.md` + `docs/tasks/auto-kpi-discovery/` deleted |

## Ledger — and the single headline is the thing that cannot be trusted

**Most of what this delivery deleted was never committed.** `git ls-tree HEAD` returns **0 files** for `src/discovery/`, the 31 KPI files, `knowledge-map.yaml`, `kpis(save-old)/`, `options.yaml`, and the 8 auto-kpi markdown files. So there are two ledgers with **opposite signs**:

| framing | deleted | created | net | recomputable? |
|---|---|---|---|---|
| **HEAD → working tree** (what the commit does) | 4,738 / 22 files | 8,147 / 39 files | **+3,409** | **yes, by anyone** |
| pre-slice-6 tree → now (what the delivery did) | ~13,600 | ~6,700 | **≈ −6,900** | **no — the baseline is gone** |

**The recomputable one is positive, and that is not a paradox.** It sees only the ~4,700 tracked lines that went away and counts ~8,100 new ones, while ~10,400 lines of uncommitted deletion are invisible to it. A reader who runs the commit and sees a net *addition* must not conclude the change grew the repository.

| component | card said | re-derived | confidence | how |
|---|---|---|---|---|
| `src/tools/` (10 files) | 2,512 | **2,503** | high | `git show HEAD:<file>` per file; `wc -l`, `grep -c ''` and an unterminated-last-line count agree for this directory. Card over by 9 |
| old loader suite | 342 | **166** | high | `wc -l` 165, `grep -c ''` 166 (unterminated last line). **Over by 176** — inherited from this card and passed through review unverified |
| shim `636 + 125 = 761` | — | holds | high | 636 = `visualization-mapping` 630 + `config/index` 6, both in HEAD |
| `kpi-config.yaml` + root `index.ts` | **never counted** | **671** | high | 670 + 1, both in HEAD, both deleted — the card omitted them entirely |
| `infra/config/` + `server.yaml` | 49 | **53** | high | 4+8+35+6 in HEAD |
| `certifier.ts` `+62` | +62 | **unverifiable** | **none** | `src/discovery/` has 0 files at HEAD — no reference state |
| `src/discovery/` (14) | 4,863 | 4,925 | **none** | same |
| `verify-discovery.ts` | 313 | 313 | medium | measured pre-deletion by two agents, consistent |
| 31 KPIs + knowledge-map + `kpis(save-old)` + `options.yaml` + 8 md | 5,454 | 5,454 | **none** | never committed; unchecked |

Correcting the two checkable components of `+531` gives `+355`; adding the two deletions the card never counted brings it to **`+1,026`**. So `+531` was wrong in one direction (−176) and in the other (+671). **A third adjustment of a single number would repeat the original error, which is why the table is the deliverable and the net is not.** Measured against the tree, not HEAD: `packages/config` 840 production (398/265/149/28) + 649 tests/fixtures (39 tests / 126 assertions); `packages/kpi-generator` 1,585 production + 1,996 tests (123 tests / 344 assertions); `data-integration` +620 test lines (161 tests / 465 assertions).

**Precondition on the commit, found by the final pass and not covered in any brief.** Neither `data_example/` nor `docs (deprecated)/` is in `.gitignore`, so **`git add -A` would sweep in a 12 MB `ops_db_export.xlsx` (12,065 counted "lines") and 1,387 lines of deprecated Spanish design docs** that `AGENTS.md` describes as deliberately untracked. The 8,147 created figure is consistent with both being excluded. `packages/data-integration/src/v2/__tests__/catalog-probe.test.ts` (316 lines) is also untracked and **predates this delivery**. Stage selectively, or add the ignore entries first.

**A related gate blind spot, worth carrying.** Slice 6's stale-reference sweep was scoped to `apps docs AGENTS.md`, so it **could not see `packages/`** — which is exactly where `sql-validator` and `DomainDefinitionSchema` had moved. Two terms were added to the pattern to compensate, but the structural fix is to **sweep the whole tree**; a scoped grep that cannot see the package it guards will report clean while leaving a symbol permanently importable with zero consumers.

## Import checklist — settled, and the repo builds

Only **five** files outside the deleted directories imported anything deleted: `main.ts:9,29` and `import-ops-data.ts:15,23` (both rewired to `ConfigLoader` + `CONFIG_PATH`), `import-composition.ts:16-23` (rewired to `config` + `kpi-generator`, losing `loader?`/`knowledgeMapPath?` and gaining `force?`), `import-composition.test.ts:10` (rewritten against `GenerateKPIsResult`, 144 lines), and `verify-discovery.ts:50-56` (deleted). `service-context.test.ts` and `data-integration-factory.test.ts` imported nothing deleted. **`config-path.ts` was kept, not deleted — and for a stronger reason than recorded: it has two consumers, `main.ts:9` *and* `import-ops-data.ts:24`, so it is shared by the reading and the writing process.**

## Next delivery: server integration — out of scope, do not lose this

Committed to `docs/research/server-adoption-blockers.md` (**must be committed** so it survives). It is the only surviving specification of this surface, so it must not point at deleted files:

1. **Tool surface to rebuild.** `GetKPIListTool(configLoader).list(domain?): Promise<KPIListEntry[]>` — `list` **must** be async, or it re-opens the two-memo staleness hole. `QueryKPITool(configLoader, data, …).query(kpiId, parameters)`, formatting via **a formatter equivalent to the deleted `KPIResultFormatter` — 7 output formats — which does not exist in the repo and must be rewritten**, not "the existing" one. The parameter validator is likewise deleted: `ParameterSubstitution`'s injection-prevention and type checks must be rebuilt, and the bag must be **exact**. One identifier field — a readable slug already *is* the name. `KPIListEntry = { id, name, description, outputFormat, domain, parameters: { name, type, required, values?, default? }[] }`; `parameters` is `[]`, never undefined. Shape reference: `packages/config`'s committed fixture. `queryKPIToolSimple` is not to be rebuilt. Tools take the `ConfigLoader`, never a snapshot.
2. **Composition point.** `main.ts` constructs the single `ConfigLoader`, awaits `get()`, then constructs and wraps both tools.
3. **Memoization caveat.** The first HTTP route that triggers generation in-process makes one process *both*. `write` updates the memo, so the common case is correct **provided that route receives the same injected loader**; it must not construct its own and must not add a TTL. If out-of-process config edits ever matter, that is the moment to add `reload`.
4. **The lost capability**, named: `KPIQueryTool`, `ParameterSubstitution`, `KPIResultFormatter` — deleted, not unwired.

> **SUPERSEDED.** This section records what the fingerprint trigger was and why it was chosen, kept
> as history per the `0004` convention. The mechanism is **deleted**: the trigger is now the existence
> of `generated.log`, generation runs at **boot** rather than on an import hook, and `--force` is gone
> from `db:ops:import` in favour of `--force-gen` on the entry point. See
> `docs/adr/0005-generate-the-layer-once-at-boot.md` and
> `docs/stories/server-boot-pipeline-and-layout.md`. Not rewritten.

## Landed after the six slices: empty-result idempotence

**Chosen by the user and implemented: a data fingerprint replaces the trigger.** The old condition
`config.kpis.length > 0 && force !== true` was **removed, not supplemented** — keeping both would have
let the old guard block regeneration when new data arrives, the case the fingerprint exists to serve.
`generateKPIs` now has no `force` option and no trigger at all: it is a worker that runs when asked and
pays for every call it makes.

The decision lives in the server's import composition, not the generator, because it needs a filesystem
and an application path and `packages/kpi-generator` may have neither — its own `surface.test.ts`
asserts production modules import nothing outside `config`, `data-integration` and `@langchain/openai`.
The marker is `apps/server/data/generation-marker.json`, beside the derived database: gitignored by
construction, and it keeps `packages/config` at `{ domains, kpis }`.

Three consequences, all deliberate. The **false positive is inherent** (a hash of the file is not a hash
of the data, so re-exporting the same rows regenerates) and is mitigated by logging every decision with
its reason. **Stickiness is conditional on a result existing at all**, on the exact field
`llmCalls` — calls that *completed* — which is the same number the marker reports: a run that ran and
certified nothing is **sticky** (`--force` is the only override), while a run where **no call completed**
records nothing, so a wrong `OPENCODE_API_KEY` cannot make itself permanent. A *partial* result is
sticky, since a partial result is a result and the marker carries the attempt count and summary. A
**crashed** run records nothing either.

Measured to make it work: a DuckDB main file written from identical input is **byte-identical** across
repeated writes, so the hash is a stable proxy — while the `.wal` beside it **grows on every import**
(4,284 → 8,168 → 12,052 bytes over three identical imports) and is never checkpointed, so the
fingerprint reads the main file **only**. Hashing the `.wal` would make every run differ and regenerate
forever, which is the bug this closes.

The byte-stability claim above is a **measurement on one DuckDB build, not a file-format guarantee**, so
the marker also records the file's **size** — free, since the bytes are already in memory to be hashed.
It makes a suspected regression self-diagnosing instead of visible only by reading the log closely:
*same size, different hash* can only be a non-byte-stable write, and the `data changed` reason says so
and adds that generation is being re-paid for without a reason; a *different size* is the data really
having changed. The failure mode it guards is a **cost regression, not a correctness one**.

Writing the marker is a **cache write and must never fail the write that succeeded**. An unwritable
marker path — a read-only mount, a permissions change, `apps/server/data/` existing as a file — leaves
the KPIs on disk and the import **successful**, and warns that **the loop is back**: nothing was
recorded, so the next import over the same data pays for a full run again and every one of those ends
the same way. The only failure mode that legitimately fails the import is the **import** throwing, which
propagates with no fingerprint, no marker and no generation.

Full reasoning, the measured cost that motivated it, the `bad-response` asymmetry (the one sticky class
whose remedy is a code change rather than different data, and why the skip log carries the previous
run's summary), the round ladder's role in converting a transient into a decision, and the
`rm -rf apps/server/data/` failure mode: `docs/research/server-adoption-blockers.md` §6.4.

## Delivery slices — all six landed

1. **`packages/config`** — moved the reader/schema/validator in, collapsed to `get`/`write` with memoization, derived the zod enums from the const arrays, added both refinements and `CONFIG_FORMAT_VERSION`, added the committed fixtures. Beyond its brief it applied the slug rule to `domain`, made `provenance.source` required, and added the `certifier.ts` stop-gap.
2. **The `describe` value sets** — 14 tests; both the one-statement fold and the no-default contract **mutation-verified**; **it falsified the card's cost reasoning**.
3. **`ConfigLoader.write`** — all four original assertions covered, plus the `k > 1` boundary and its mutation-verified pinning.
4. **Pilot gate** — four real `mimo-v2.5` pilots, six domains, nothing written; 20 tests. **It retired the card's own ~50% decision rule.**
5. **`packages/kpi-generator`** — `generateKPIs`, the execute-validate probe, retry grounding, budget.
6. **Delete, rewire, migrate, document — LANDED.** 92 code/config files (13,624 lines) + 8 markdown (558). **10 test suites deleted rather than migrated**, including the two that hung forever under bare `bun test` and the one that failed, so **bare `bun test` in `apps/server` is now safe** — a direct reversal of a standing `AGENTS.md` warning.

**Pilot, four runs, nothing written:**

| run | prompt | round-1 survival | SQL failures | retries |
|---|---|---|---|---|
| 1 | no comparison clause | 17/30 = **57%** | 12 | 2 calls |
| 2 | full | 29/30 = **97%** | 0 | none |
| 3 | full | 21/30 = **70%** | 8 | 2 calls |
| 4 | full | 27/30 = **90%** | 3 | none |

**The ~50% threshold is retired as a decision instrument.** Run-to-run spread is **~40 points at n=30** — larger than any effect attributable to a change — so the gate cannot distinguish 70% from 97% with six domains and one run per configuration. Roughly 30 calls were spent establishing that. The gate's reproducible outputs are the **failure-reason split** and **`no-rows`**, not the rate. The decision the rule guarded is settled by the better signal: 0 id-format rejections across four runs and two families. The retry ladder was exercised **once in four runs**, mixed — `rentabilidad` 3 of 5, `inventario` 0 of 15 — so the fix is verified **by construction and one mixed observation, not by a before/after on the same failures**.

## Verification

- **The gate commands are a trap. Always write `run`.** `bun --filter=<pkg> test` **without** `run` invokes Bun's *builtin* runner at the repo root and reports an identical **339 pass / 964 assertions / 26 files** for **every** package — **including `server`, which has no test script at all**. It **succeeds**, which is what makes it silent. The `run` form is the real gate: `bun --filter=config run test` → 39/126 · `bun --filter=data-integration run test` → 161/465 · `bun --filter=kpi-generator run test` → 123/344 · `apps/server` suites run individually → 16/29 · `bun run test` (turbo) → **3/3**, because `apps/server` defines no `test` script by design.
- **Type gate: a named allowlist, not a count.** `tsc` exits 2 on any error, so `bun run check-types` is *red either way*; a precise count of unrelated debt is brittle by construction. The gate is that `bun --filter=<pkg> run check-types` for `server`, `config` and `kpi-generator` each report no error outside `{packages/data-integration/src/v2/ingestion/documents/text-extractor.ts:5, TS7016}`, and `bun --filter=data-integration run check-types` passes. Verified: **1** error, and it is that one. `bun run check-types` **fails early** — the first package to fail is `kpi-generator` on that same error, so **`server:check-types` is never reached** and the root output says nothing about the server.
- **The server type-error count went 42 → 10 → 1, not 42 → 1.** The 10 was a hidden ambient-types dependency: `"types": ["node"]` meant `@types/bun` was never auto-included, and the *only* line in the whole server that ever imported the bare string `"bun"` was one line in the deleted `infra/config/resolve.ts`. That accidental import was the entire reason `Bun.*` and `bun:test` resolved — **a real dependency satisfied by luck**, and any future deletion in that package could have silently reintroduced nine errors. The card predicted the endpoint (1) correctly and could not have known the path.
- **The `.env` precondition is false.** Both `.env` files carry a byte-identical, non-empty 51-character `OPENCODE_API_KEY`. This card recorded `apps/server/.env` as empty across three rounds; it was measured stale rather than trusted. The cwd rule and the throws-by-design behaviour stand.
- **The live config tree hash was dropped, not fixed.** Four plausible recipes over the same six files give four different digests, so a hash quoted without its recipe invites a reader to "verify" it, get a different number, and conclude the tree is wrong. The reproducible check — 6 files, 24 lines, 6 domain ids — replaced it.
- **Never open `apps/server/data/bi.db` to measure anything.** A read-only DuckDB open replays and then checkpoints the WAL, which **rewrites the main file**. That happened once during this work: md5 changed and the 6.3 MB WAL was absorbed. Data was verified intact and `apps/server/data/` is gitignored (`.gitignore:41`), so nothing was lost — but **copy the file and any `.wal` to `/tmp` first**. Every pilot run followed this and the md5 is unchanged since that single incident.
- Rationale: the risks are DuckDB behaviour and model behaviour, and both are observable against real instances. A fake `DataIntegration` would replace the source of truth with a weaker approximation — which is how the earlier claim that execution catches a hallucinated literal survived a challenge the real engine contradicted.

## Module Map

| Responsibility | `packages/config` | `packages/kpi-generator` | `packages/data-integration` | `apps/server` |
|---|---|---|---|---|
| KPI / domain contract | **owns** (types, zod incl. slug + `enum ⇒ values`, private `SQLValidator`) | consumes | — | consumes types |
| Layout read | **owns** (`ConfigLoader.get`, memoized) | reads the domain catalogue | — | `main.ts` via `CONFIG_PATH` |
| Layout write | **owns** (`ConfigLoader.write`, last-wins) | calls it | — | `import-ops-data.ts` via `CONFIG_PATH` |
| Value sets + statistics | — | consumes `describe(valuesLimit)` | **owns** (one statement per column) | — |
| LLM context, prompt, probe, retry, `generateKPIs` | — | **owns** | consumes `catalog`/`read`/`describe`/`probeQuery` | — |
| Unknown-domain + existing-slug policy | enforces `domain` | **owns as policy** | — | — |
| LLM transport | — | **owns** `LLMClient` + the Zen `ChatOpenAI` adapter | — | — |
| Import trigger + failure isolation | — | — | — | **owns** `import-composition` |
| Config path | — | — | — | **owns** `CONFIG_PATH` (2 consumers) |
| Data access | — | — | **owns** (unchanged) | `ServiceContext` |

`kpi-generator → {config, data-integration}`, `server → {config, kpi-generator, data-integration}`, `config → {}`. The server imports `ConfigLoader` + the config types, `generateKPIs` / `createLLMClient` / `LLMClient`, and `DataIntegration` — against a `KPILoader` singleton with eleven accessors, an eight-module discovery pipeline, a 630-line visualization map and 2,503 lines of tool code before.

## Constraints

- **No process both generates and serves** — the memoization safety argument. Deferred risk in the research doc.
- **Sequential only, never `Promise.all`.** `DuckDBStructuredEngine` shares one `DuckDBConnection` with no mutex.
- **`catalog()` returns reference ids, not table names**, and the pilot showed the builder therefore **cannot fail loudly on an unresolvable relation** — it validates the id is a plain SQL identifier and carries it forward. The real names are recoverable only because the ops importer registers `{ id: table, targetTable: table }`; closing the gap needs a `data-integration` capability this change does not add.
- **Nothing from the data layer escapes `generateKPIs`.** Every probe is wrapped in try/catch inside the per-candidate attempt. Context build ≈ **273 statements** and ~**300 ms** with value sets; budget the doubling.
- `schema.sql` is documentation nothing executes: `executeScript`'s only production caller was `test-data-importer.ts:69`, and `createTable` dropped and recreated all 17 tables moments later.
- Packages ship raw TS like `data-integration`; each lists ambient types in **`tsconfig.json`'s `compilerOptions.types`**, not `package.json`'s `"types"` (which is the entry point). `apps/server` declares `["node","bun"]`; the workspace packages `["@types/bun","node"]`. **Match the file you are editing** — without `bun` in that array, `Bun.*` and `bun:test` do not resolve and the `TS2868` errors that follow are unrelated to your change.
- **Residual limitations, honestly.** The server cannot execute a KPI (rebuild, not port). The layer **may be empty on arrival**. Every written KPI has been **executed once** and admitted on `rowCount > 0` — a filter matching the wrong *subset* ships silently. Concept-level duplicates are **narrowed, not solved**. `parameter.values` and the `enum` refinement guard a **deferred** consumer. **The gate cannot read a survival rate as a model property** (~40 points of spread at n=30). The retry fix rests on the provider honouring the session header. `write()`'s one cosmetic defect: a `stage()` failure surfaces a raw `EISDIR` naming the `.kpi-staging-*` path the `finally` then deletes.
- **The delivery's own figure is stated, not verified.** Only **4,067** of the deleted lines are recomputable from git today. After the commit the rest goes to **zero**: the 761-line shim, `src/config/sql-validator.ts` (139 lines, never in git at all) and `src/discovery/`'s 4,925 lines will exist in **no commit and no reflog entry**, because nothing was committed during the six slices. The pre-slice-6 baseline is unrecoverable — hence the per-component table with its confidence column, and hence no single net.
