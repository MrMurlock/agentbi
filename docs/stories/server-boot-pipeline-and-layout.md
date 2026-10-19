# Generate the layer once at boot — domains first, then KPIs — and delete the fingerprint

- Status: Shaping
- Classification: **architectural.** The trigger becomes a one-bit presence flag, generation moves
  to the boot path and to two stages, the metric layer loses its committed artefacts, and
  `packages/config` and `packages/kpi-generator` each gain public surface.

## Outcome

**The layer is generated once, against a fixed database, and never again.** `boot` reads the layer
and, if it is empty, generates the **domain catalogue** first and the KPIs second, then writes a
`generated.log` whose *existence* is the whole trigger. The `sha256` fingerprint over the DuckDB
main file, the versioned marker, the size diagnostics and the corrupt-marker recovery are deleted
and **do not come back**.

Settled, not gaps:

- **New data never regenerates.** The schema is fixed and rows are only added on top, so a KPI that
  exists and works keeps working.
- **A wrong `OPENCODE_API_KEY` becomes permanent** — the log is written on a throw too. Recovery is
  `rm generated.log` plus clearing `kpis/`, or `--force-gen`.
- **A crash mid-run is recoverable by the operator** from the backup, so no ceremony is built to
  prevent it.

**The layer root is untracked and stays that way.** `apps/server/.gitignore:35` ignores `config/`;
`44fc1e7` removed the config files, `abd8c89` untracked the folder and added that line, and
`git ls-files apps/server/config` is empty. `domains/` is **generated**. No committed artefact exists
in the root, so there is nothing for this delivery to ignore — and **it adds no gitignore rule**:
`git log -S 'config/' -- apps/server/.gitignore` attributes line 35 to `abd8c89`, which precedes the
first delivery commit, and no commit from `edd0578` onward touches the file.

**Non-goals:** no HTTP server, no bundler, no Dockerfile, no agent or tool surface, **no fingerprint
in any form**, and **no discussion of the `packages/config` memo divergence** — permanently out of
scope, and no "memo equals disk" claim appears anywhere in this card.

## The invariant that replaces the old one

> **The database is fixed. Its schema never changes. Data is only ever added on top of the same
> initial dataset.**

The fingerprint existed to answer *"is the data different from last time?"* — a question this design
never asks. Generation is a one-shot reaction to *"is the layer empty?"* The probe at generation time
(`probe.ts:63-72`, bar `rowCount > 0`) is a one-time admission test, not a standing guarantee, which
was already true and is now load-bearing.

## Scenarios

- Given a root that already holds KPIs, when the process boots, then generation is **not** run, no
  LLM client is constructed, `OPENCODE_API_KEY` is never read, and the layer is read once and held.
- Given a root with no catalogue, when the process boots, then Stage A proposes the catalogue (count
  from `conf.yaml`, names optional), `writeDomains` commits it whole, Stage B proposes KPIs over
  exactly that catalogue, and `generated.log` is written.
- Given an empty root **and** a `generated.log`, when the process boots, then nothing is generated —
  the no-loop case.
- Given a run that clears the layer — `--force-gen` **or** the ordinary path on a catalogue with no
  KPIs — when the process boots, then `domains/` and `kpis/` are **both** copied to `layer.bak` before
  either is removed, the whole layer is regenerated, and the log is rewritten. The **user** restores
  from the backup if the run fails.
- Given generation that **throws**, when the process boots, then **the boot fails**: it names the
  cause, states that the layer directories were cleared, and points at `--force-gen` and the backup.
  It does not serve the memo, and it does not serve a freshly-read empty layer.
- Given `policies`-free hand-cleared `kpis/` with the log deleted, when the process boots, then
  generation is **skipped** — step 5 fires before the log is consulted. See *Manual regeneration*.
- Given a future tool that needs the data layer or the metric layer, when it asks, then
  `getDataLayer()` / `getConfigLoader()` return **the same objects the generator used**.

## Boot order

```
1. root    ← CONFIG_ROOT env, else the default; created if absent
2. open the data-integration instance          keep the instance; publish it
3. new ConfigLoader(root)                      keep the instance; publish it
4. get()  → the layer into memory, memo populated
5. kpis.length > 0      → skip generation, go to 7
6. kpis.length === 0
     generated.log exists → skip generation, go to 7          ← the no-loop case
     absent              → back up domains/ + kpis/ to layer.bak; clear both
                          → Stage A (writeDomains) → Stage B
                          → write generated.log, success or throw
7. serve. config + data-integration are the SAME objects the generator used.
   A failed generation stops here: the boot throws (see *Step 7 on failure*).
```

**First lines of boot: the absolute resolved root**, and on **every** run that clears the layer, the
backup path. One line each, observability only.

**Step 7 on success: the memo is what the run committed.** `ConfigLoader.write()` assigns `this.memo`
on both exits — `config-loader.ts:334` on success, `:330` on a partial commit — and `writeDomains()`
likewise, so the read at step 7 returns the run's own work with no reload. The *equality* between
memo and disk is not a claim this card makes.

**Step 7 on failure: the boot fails.** When the generation outcome is `failed`, boot throws, naming
the cause, that the layer directories were cleared, and the two recoveries — `--force-gen`, or the
`layer.bak` the run took. It does **not** serve the memo, and it does **not** serve a freshly-read
empty layer. The reasoning: serving an empty layer silently under-reports the metric layer, which is
the exact hazard *The `get()` triage* exists to prevent — the same hazard reached from the other side.
Failing loudly is the posture this design already takes everywhere else, and `--force-gen` is a
reliable recovery. A `get()` on a root whose directories were just cleared would throw the both-empty
error, so the only two things boot could serve are the pre-run memo (**stale** — it still describes the
directories step 6 removed) or nothing. Neither is acceptable; the boot fails.

**The ordinary path is not a soft `--force-gen`, and that is deliberate.** A root holding a catalogue
with **no KPIs** takes step 6 on every boot, and step 6 clears it. That is what step 5's `kpis.length
> 0` test means: the layer is either complete, or it is regenerated. Recovery from an ordinary run
that fails is the backup or `--force-gen` — the same two options as a forced one.

**Manual regeneration is two deletions, not one.** Deleting `generated.log` alone does **not**
regenerate a populated layer, because step 5 short-circuits before the log is read. The normal path is
`rm generated.log && rm -r kpis/*` — or `--force-gen`, which does both. Stated plainly because the
one-deletion version is the obvious guess and it silently does nothing.

### The `get()` triage

`get()` (`:229-239`) catches **every** `readConfig` failure and leaves `this.memo === null`.
`readConfig` throws for at least nine causes: a missing root (`:164`), both-empty (`:171`), a YAML
parse failure (`:102`), an invalid domain file (`:115`), a duplicate domain id (`:120`), an invalid
KPI file (`:139`), a duplicate KPI id (`:144`), cross-file consistency (`:184`), and SQL validation
(`:196`). So `null` does **not** imply the both-empty predicate.

**Triage, and it is the app's whole cold-start policy: the both-empty throw ⇒ cold start; every
other `get()` throw ⇒ fail fast, naming the cause.** The fail-fast branch matters beyond tidiness: a
non-both-empty throw that fell through to cold start would reach `writeDomains` with `kpis: []`
seeded over a root that holds KPIs, and the memo would under-report the layer for the life of the
process. **The app distinguishes the two by message**, since `packages/config` keeps its contract and
only the app changes what the both-empty case means.

## Resolved paths

| Path | Source | Default |
|---|---|---|
| layer root | `CONFIG_ROOT` | `join(base, "config", "kpis")`, `base` = cwd. **Created if absent.** |
| data file | `DUCKDB_PATH` | `join(base, "data", "bi.db")`, passed **explicitly** into `DataIntegration` as `structured.databasePath` |
| import schema | `OPS_SCHEMA_PATH` | **none in app code** — the package script supplies one |
| import workbook | `OPS_EXCEL_PATH` | **none in app code** — the package script supplies one |

`CONFIG_ROOT` and `DUCKDB_PATH` go into `apps/server/.example_env` together; `DUCKDB_PATH` is
currently absent while every other key is present. **`CONFIG_ROOT` does not exist ⇒ create it.** That
is the entire policy; there is no guard, no window analysis and no expected-id variable. A mistyped
path gets a fresh layer, which is visible in the boot log's root line.

**The import inputs have no default in app code.** `data_example/` is untracked and unignored, so a
fresh clone does not have it, and `apps/server/data_example` does not exist. The four byte-identical
wrong literals in `import-composition.ts:96-97` and `test-data-importer.ts:17-18` are **deleted, not
relocated**. The default moves into the package script, keeping the existing `bun run` form so the diff
stays to the two variables (both `bun` and `bun run` work here; the current script is
`"bun run src/scripts/import-ops-data.ts"`):

```jsonc
"db:ops:import": "OPS_SCHEMA_PATH=${OPS_SCHEMA_PATH:-../../data_example/schema.sql} OPS_EXCEL_PATH=${OPS_EXCEL_PATH:-../../data_example/ops_db_export.xlsx} bun run src/scripts/import-ops-data.ts"
```

Bare literals in the script **fail** — `bun run` appends, so argv becomes
`[<default1>, <default2>, <operator's…>]` and a positional parser reads the defaults. `${1:-…}`
**fails** the same way: `$1` is not bound to the appended args. Precedence: **positional > operator
ENV > script default**, and the default exists only on the package-script path.

## Two stages

The generator **consumes** a catalogue today: `get()` at `generate.ts:367`, `knownDomains` at `:375`,
`const domains` at `:389`, the budget check at `:402-408`. Stage A **inverts** that: the catalogue
becomes output.

**Stage B reuses `generateKPIs` unchanged in every part that matters** — the ladder, the probe, the
retry grounding, the `accepted`-only commit, the skip accounting. Once Stage A has written the
catalogue, `:367` reads a layer that has domains and `:375`/`:389`/`:402-408` work as written. **One
change is required and it is the budget** (below); nothing else. Everywhere else this card said
"unchanged" about `generateKPIs`, it means **unchanged except that the budget is injected** — the
only edits are the three budget reads and the `budget` option, and the last of those is the one that
makes `maxCalls` mean the ceiling of a *shared* budget rather than of this function alone.

**Stage A runs the same ladder.** *(An earlier draft justified the opposite with "a domain has no
SQL, so the ladder has nothing to retry". That was falsified twice: the ladder is a general feedback
channel — see below — and the deciding argument is an asymmetry rather than a mechanism.)*
`runDomain`'s doc is *"propose, then re-propose the failures with their reasons"*, and `:559` feeds
`retryPrompt(feedback, groundingFor(...), domain)` — a general feedback channel, not an SQL
mechanism. So Stage A proposes the catalogue, validates each entry
against the schema and the count, turns every rejection into a failure with a reason, and re-prompts
up to `maxRetries + 1` rounds. Stage B degrades gracefully when one candidate fails; Stage A does not
degrade at all, and its single failure is made permanent by the log, so it is the stage that needs
the retries. **Transport failures are handled outside the ladder**, per `runDomain`'s own precedent at
`:564-565` — reported, not re-prompted, and fatal to the run.

A count or name-length mismatch is a **hard failure**: the operator set `count` and a short catalogue
ignores it silently, and the domain↔subagent mapping is fixed, so a 3-domain layer means three
subagents have no metrics. *(Not* a budget reason: `:413` computes `callCeiling` from the actual
catalogue and `:402-408` states `maxCalls` is deliberately not derived from it — a shorter catalogue
yields a *smaller* ceiling.)

### The budget is shared, and that is what changes in `generateKPIs`

`llmCalls`, `llmAttempts`, `budgetExhausted` are closure-local to `generateKPIs` (`:398-400`), and
`reserveCall` / `releaseCall` / `hasBudget` are built inside it (`:460-465`). **A separate exported
`generateDomains` cannot reach them.** So: **Stage A spends the same `maxCalls`**, through an
**injected budget object** — `{ max, spent, reserve(), release(), hasBudget(), exhausted }` —
constructed by `boot` and passed to both. `generateKPIs` then reads the injected budget where it
previously read its closure locals (`:393-400`, `:425`, `:460-465`); **the ladder, the prompts, the
probe and the commit are untouched.** This is the only change to `generateKPIs`, and every place that
said "unchanged" is corrected here.

`maxCalls` is a **hard cap** (`:425`), and exhaustion is **reported, not silent** — `:781-788` adds a
clause naming the ceiling, the spend and the shortfall. So an operator who hits the cap is told, in
the run's own summary and in the log.

### The count bound, recomputed

Each Stage A round calls `reserveCall()` before `llm.generate` (`:552-556`), and Stage A runs up to
`maxRetries + 1` rounds, so **Stage A's worst case is 3 calls, not 1.** The bound is therefore
**`3 + count × 3 ≤ 30`**, with `maxRetries: 2` and `maxCalls: 30` (`generate.ts:156-162`):

| `count` | worst case | verdict |
|---:|---:|---|
| 6 (shipped default) | `3 + 18 = 21` | fine |
| 9 | `3 + 27 = 30` | **the maximum, with zero headroom** — a fully-burned run truncates, and announces it |
| 10 | `3 + 30 = 33` | **truncates, silently.** The warning at `:414` is `if (maxCalls < callCeiling)` and `callCeiling` is Stage B's `count × 3` (`:413`), so `30 < 30` is **false** — nothing is logged while the run loses a domain |
| 11 | `3 + 33 = 36` | truncates **and** warns: `30 < 33` is true, so this is the first count whose shortfall is announced rather than silent |
| 100 | unsatisfiable in one proposal | would be a mismatch, a hard failure, **and the log written** — permanently empty |

**So there are two thresholds, and they are not the same number.** **10 is the first count that
truncates**, and it truncates *quietly*, because the warning compares `maxCalls` against Stage B's
ceiling alone and never sees Stage A's three calls. **11 is the first that truncates loudly.** An
earlier draft of this card said the opposite on both counts — that `count: 10` did not truncate and
that "the first truncation point is 11" — which contradicted its own row two lines above. The
truncation criterion is `budget.spent >= budget.max` on a *shared* budget, not the `callCeiling`
comparison that only drives the warning. `.max(9)` is therefore right, and the gap it leaves is the
silent-truncation window at exactly one value.

So: **`count` is validated as `z.number().int().min(1).max(9)`**, and the headroom at 9 is **zero**,
stated plainly. An operator who wants headroom uses a smaller count; nothing in the design assumes one.

## `conf.yaml` is owned by `ConfigLoader`

**Decision: `ConfigLoader` owns `conf.yaml`.** It is configuration, the class reads files, holds their
data on memory, and updates memo and files on disk — that is the class's job, and the name says so.
The two couplings below are two small edits, not an architecture.

### The shape

```ts
// kpi.schema.ts, beside DomainDefinitionSchema (:260)
const ConfDefinitionSchema = z.object({
  domains: z.object({
    count: z.number().int().min(1).max(9),
    names: z.array(z.string().min(1)).optional(),
  }),
});
export type ConfDefinition = z.infer<typeof ConfDefinitionSchema>;

// kpi.schema.ts:195-200
export interface Config {
  /** The root's global config, or null when the file is absent. */
  conf: ConfDefinition | null;
  domains: DomainDefinition[];
  kpis: KPIDefinition[];
}
```

That is the minimum: the only two knobs are the count and the optional names, and **LLM model and chat
language stay in env**, so no keys exist for them — inventing any would be a second source of truth
for a setting `.env` already owns. No format-version key: `CONFIG_FORMAT_VERSION` describes the
*layer*, and this file is a seed, so a version here would be a second format version.

### Three edits in `packages/config`, all required

1. **`Config` + schema + reader.** `readConf(root)` beside `readDomains` (`:107`) and `readKpis`
   (`:131`), wired into `readConfig` (`:162-200`) and its return literal (`:199`). **The reader must be
   explicit** — a `readConfFile(join(root, "conf.yaml"))` — because the scan at `:89-96` is
   directory-and-suffix based and enumerates only `domains/` and `kpis/`, non-recursively, so the root
   is never listed and a directory listing would silently return nothing.
2. **`stage()` must copy the root file** (`:347-352` copies only those two directories). **What goes
   wrong without it is not what an earlier draft of this card said.** The staged replica at
   `readConfig(stagingRoot)` (`:306`) would read as a root with no seed, and because `conf.yaml` is
   *optional* that is **not an error** — `readConf` returns `null` for an absent file, so the validation
   passes, the commit renames, and the write **succeeds**. What actually breaks is the memo, which is
   assigned from the staged layer (`:334`): `conf` would be dropped from it on **every** successful
   write, silently, with `conf.yaml` still on disk to contradict it. The copy is load-bearing for
   `write()`'s *memo*, not for its success, and case **C6** is what pins that.
   Conditional on presence, because the file is optional — and copied **unconditionally** it is wrong
   the other way: `cp` throws `ENOENT` on any root that has never had the file, which is the normal
   cold start and the first write of every first run. Both directions are mutations that go red.
3. **`withoutIds` must preserve the key** (`:76-78` rebuilds a two-key literal, so a third key is
   silently dropped on every write). It rebuilds `{ conf: config.conf, domains, kpis }`. This is the
   other half of the same silent loss C6 covers, and it fails **independently**: with the `stage()`
   copy present and this one absent, the replica is faithful and the memo still loses the key.

### Optional on disk; absent ⇒ `null`

`conf.yaml` is **optional**. Absent ⇒ `conf: null`, no throw, no default written by the package.
*Justification:* an absent `conf.yaml` is a fresh root, not an error — the same reasoning that already
governs a layer with domains and no KPIs.

### `getConf()` — a public accessor, and the two constraints on it

**Decision: `ConfigLoader` exposes `getConf(): ConfDefinition | null`.** This is **not** new
machinery and **not** a second reader: `readConfFile` (`config-loader.ts:147`) already reads that one
named file with no layer validation, so the method exposes an internal that already exists. The ruling
forbids **the app reading `conf.yaml` itself** — a second reader of the file — not **the app calling
`ConfigLoader`**. An earlier version of this card conflated the two and called the fix forbidden; it
is not.

The defect it fixes: `readConfig` parses the seed at `:228` and then throws the both-empty error at
`:238`, **discarding it**, so `boot.ts:288`'s `seedFrom(layer.conf)` fell through to
`DEFAULT_DOMAIN_COUNT = 6` and a fresh root's `conf.yaml` was ignored on the one boot that creates the
layer.

**Constraint 1 — `getConf()` must not touch `this.memo`.** If it populated the memo, the `kpis: []`
fallback in `writeDomains` stops being sound: the triage guarantees a cold-start `writeDomains` follows
a both-empty throw, and a memo set from a *conf-only* read would no longer mean "the root held no
KPIs". It reads and returns, and nothing more.

**Constraint 2 — it reads the file, not the memo.** That is what makes it useful on the boot that
needs it, where the memo is `null` or the pre-run layer.

So `boot` reads its seed as `configLoader.getConf()?.domains ?? { count: DEFAULT_DOMAIN_COUNT }`, where
the default stays an app constant. The app still never opens `conf.yaml`.

### The second place: `writeDomains` must leave `conf` in the memo

`config-loader.ts:471` assigns `{ conf: this.memo?.conf ?? null, … }`, so on a cold start **after Stage
A commits**, the served memo reports `conf: null` for a root whose `conf.yaml` is on disk. `get()` and
disk disagree about `conf` after every first run. Latent today because nothing read it — until
`getConf()` did.

**Fix: `writeDomains` sets `conf` from disk at commit time** — `conf: readConf(this.configPath)`. It is
already an I/O verb, the file is already on disk and is the truth, and the alternative (a
`getConf()`-shaped read) is the same read by another name. This is the only correct source: a root
with `conf.yaml` *and* domains and no KPIs loads, so `layer.conf` is present there, while a cold
start's memo is `null` — only the file answers both.

**Exact memo behavior on every `write()` exit.** `write()` assigns at `:334` on success and `:330` on
a partial commit from the staged layer, and `stage()` copies `conf.yaml` when present, so `conf` flows
through unchanged. `writeDomains` assigns
`{ conf: readConf(root), domains: committed, kpis: this.memo?.kpis ?? [] }`.

### The surface

`writeDomains` is a **method**, so the value count does not move at slice 3. Exporting
`ConfDefinition` moves the type count: `index.ts:4` goes from **"six values and nine types"** to
**"six values and ten types"** — the file exported exactly 6 values (`ConfigLoader`,
`CONFIG_FORMAT_VERSION`, `KPIDefinitionSchema`, `OUTPUT_FORMATS`, `PARAMETER_TYPES`,
`VISUALIZATION_TYPES`) and 9 types, and both counts were verified against the real export lists
rather than the sentence. `README.md:12,19-20` needs the surface sentence and the cold-start
description corrected.

**Slice 4 then moves the value count, to seven, and this card did not see it coming.** Stage A has
to decide whether a proposed entry is a valid domain on *every retry round* — long before anything is
committed — and the only authority on the domain shape is `DomainDefinitionSchema`, which was
package-private (*"nobody outside does"*). D1 says entries satisfy `DomainDefinitionSchema`; without
an export, a generator must either **restate the shape locally** (a second authority on the domain
contract, which is the one thing `config` exists to prevent) or **skip per-round validation** and
discover a bad entry only at commit time, as an unhandled throw. So `DomainDefinitionSchema` is
exported and the count becomes **"seven values and ten types"**. Exported for *validation*; nothing
outside the package writes a domain file, which stays `writeDomains`' alone.

## The new `ConfigLoader` verb

**`writeDomains(domains: DomainDefinition[]): Promise<WriteResult>`**, mirroring `write`'s shape.

- **A separate verb cannot break the KPI write path**, and the widest failure mode in `write` is
  structurally unreachable from it: `writeDomains` has no "proposed but rejected" case, so it never
  touches `withoutIds`'s id filtering.
- **`write(kpis)`'s no-domains precondition is preserved and becomes meaningful.** `:263-272` still
  throws when the root declares no domains, and now that precondition *means* something: Stage A ran
  first, so a throw is a loud bug rather than a bootstrap path.
- **It commits the directory as a whole.** `write(kpis)` stages a copy of `kpis/` (`:350-352`) and
  renames per id (`:376-393`) — *merge-with-per-file-replacement, never deleting*. Inheriting that
  would be wrong here: a domain the new proposal omits would survive forever, accumulating orphans
  across regenerations. A KPI not re-proposed *should* survive — that is "an existing id means it was
  already decided" — but a catalogue is a **whole that Stage A owns**. So `writeDomains` stages an
  **empty** `domains/`, validates the staged catalogue standalone (through `readDomains`, *not*
  `readConfig` — on a cold start there is no whole layer to demand), and commits it by renaming that
  directory into place.

**The commit is one `rename` only where no target exists, and an earlier draft of this card was wrong
that it is always one.** `rename(2)` **cannot replace a non-empty directory**: it fails `ENOTEMPTY`, and
it will not atomically swap two populated directories. Verified rather than assumed — a rename onto an
absent target changes the directory's inode, and the same rename onto a populated `domains/` returns
`ENOTEMPTY`. So the commit branches:

- **No live `domains/`** — cold start, which is every first run and the only path Stage A takes: one
  `rename`, the target does not exist, and the install is atomic.
- **A live `domains/`** — regeneration: the live directory is renamed aside, the staged one renamed
  into its place, and the retired copy left inside the staging directory for the caller's `rm`.

**What the second path costs, stated rather than glossed:** between the two renames there is an instant
where `domains/` does not exist. What it does **not** cost is a *partial* catalogue, which is the
property this section was after. A reader sees the old catalogue whole, nothing at all, or the new one
whole, and never a mix. The window is reachable only on regeneration and never on a first run, and it
is recoverable by moving the retired directory back — which the implementation does automatically if
the second rename fails, because a verb that promised a replacement must not deliver a removal.

That choice means a partially populated `domains/` is unrepresentable, so no completeness check is
needed and no case has to defend one. **W6 asserts the invariant rather than the mechanism** — a
wholesale replacement, witnessed by the inode changing — because the mechanism is the part that could
not be as stated.

### The null memo, and why the fallback is sound

On cold start — the **normal** first run — step 4's `get()` **threw**, and `:234-238` assigns
`this.memo` only on success, so `this.memo` is `null`. `writeDomains` is then the first verb ever
called, and `{ kpis: memo.kpis }` on null is a `TypeError`. This is the guaranteed path for every
fresh root, and the only path on which Stage A runs.

**Rule: `this.memo = { conf: this.memo?.conf ?? null, domains: committed, kpis: this.memo?.kpis ?? [] }`.**
The `kpis` fallback is sound **only because the app fails fast on every non-both-empty `get()` throw**
(see *The `get()` triage*) — `writeDomains` is reachable only when the root genuinely held no KPIs, and
with no triage a developer letting, say, an SQL-validation failure fall through to cold start would
seed `[]` over a populated root and under-report the layer for the life of the process. It is not a
property of `get()`; it is a property of the triage.

**Cold start, end to end: both-empty `get()` throws → `writeDomains` → `get()` returns
`{ conf: null, domains: N, kpis: [] }`.** No case anywhere covers this today, and it is the path every
first run takes.

## `--force-gen`: a simple backup, restored by the user

`--force-gen` is a plain boolean on `main.ts` (no `=` parsing, not on `db:ops:import`). It skips
steps 5 and 6a and **regenerates the whole layer**, because Stage A regenerates the catalogue too —
so it clears `domains/` **and** `kpis/`, together.

**The backup is taken whenever the layer is cleared — not only under the flag.** Step 6 clears
`domains/` and `kpis/` on the ordinary path too (a catalogue with no KPIs fails step 5), and an
unbacked `rm -rf` there is an irrecoverable destruction of a catalogue that may be the only copy. The
user's ruling was *"do simple backup, restore manual by user"*; "only when a flag is set" was a
refinement nobody asked for, and it is the difference between a recoverable and an unrecoverable
destruction. One fixed name, `layer.bak`, **overwritten by every run that clears** — a fixed name
because the operator restores *the last attempt* under pressure, and a pile of timestamped
directories is a second thing to choose between. The cost: only one generation back is retained.

Because generation is guarded by `generated.log`, the cost is paid **once per layer, not per boot**:
a complete layer never reaches step 6.

**Procedure, exactly as an operator runs it:**

```sh
# after a run has gone wrong; the boot log named the root and the backup path
mv "$CONFIG_ROOT/layer.bak/domains" "$CONFIG_ROOT/domains"
mv "$CONFIG_ROOT/layer.bak/kpis"    "$CONFIG_ROOT/kpis"      # only if you want the old KPIs back
rm "$CONFIG_ROOT/generated.log"                                  # so the next boot regenerates
```

**The boot log names the backup path on every run that clears**, forced or not — the same one-line
observability as the root line, and unconditional for the same reason: an operator restoring needs to
know the backup exists without guessing the name.

**There is no automatic restore.** The restore-on-throw mechanism, the `kpis.bak`-exists refusal and
every ceremony attached to them are deleted. The user restores by hand. This is also why the
crash-window concern resolves: a partial catalogue, a half-cleared layer, or a failed run is
recoverable from the backup by the operator, so it need not be designed away.

**"Rejected candidates can have no file on any path" still holds**, and now for a simpler reason: the
directories are *copied aside and then removed* before the run, so `generateKPIs` sees an empty layer.
Rejected candidates are never written (`generate.ts:663-690` commits only `accepted`), and the layer
the run starts from is empty.

## Services module

**The mechanism is module-registry caching, not the garbage collector.** An ES module is evaluated
once per module graph, so every importer receives the *same* binding; the GC is irrelevant, and if it
ran, the module binding would keep the value alive. Stated so nobody "optimizes" the singleton away on
GC reasoning.

`boot` **publishes** each instance as it constructs it, and `getDataLayer()` / `getConfigLoader()`
read it back through a registry with lazy accessors — no import-time side effects. An eager
`export const` at module scope is rejected: importing would construct, so a tool importing for a type
would open real DuckDB and heartbeat real ChromaDB, making the only automated tripwire in this
repository infra-dependent.

**Isolation without a global reset: `boot(deps, registry = servicesModule)`.** The registry is a
second parameter with a process-wide default; the test supplies its own. Production never passes it,
so every production call site shares the single instance — exactly what the requirement asks — and
because a test-supplied registry needs no reset, **`resetServicesForTests` does not exist**. That is
not option (c) (defaulting the *data and config* deps), which is rejected for a different reason: those
two are precisely what the suite substitutes, so defaulting them would make the tested path differ
from the production path where it matters.

**"One `ConfigLoader` per process" — enforced, by tests.** One `publish` call site, a second call
throws, and one `new ConfigLoader` in `src/`. All are **assertions in the gate suite**, not
conventions — which is what earns the word, and what `docs/CONTEXT.md:78` will be corrected to say.
Not enforceable, and not claimed: anything outside the app, since the CLI is a separate process.

**The `publish` call site arrives with `boot`, not with the registry.** Slice 4 lands the module, the
interface and the second parameter, so it measures **zero** `publish` call sites in `src/`; slice 5
lands the one. G3 is pending either way — it also requires one `new ConfigLoader`, and there are
still two (`main.ts:34`, `import-ops-data.ts:63`) until slice 5.

**S1 and S2 have a load-bearing order.** S1 publishes into the real `servicesModule` and nothing can
un-publish it, so S2 — whose claim is that a test-supplied registry leaves the process-wide one
untouched — must run first, and can only observe that claim while the real module is still empty.
Bun runs every file in one process, so this is a real constraint and not a stylistic one. It is the
strongest available statement that no global reset exists: a reset would have made S1's registry a
test double, and then the case would assert about an object production does not use.

**Forward-looking:** the services module is the seam a future agent layer will consume, and the only
module that answers "where does a tool get its data and its config from". **No agent work is in
scope.**

## Delivery slices

1. **Make the suite reachable, and two structural gates.** Add `"test": "bun test src"` to
   `apps/server/package.json` — root `bun run test` goes **3/3 → 4/4**, falsifying `AGENTS.md:16`.
   Lands **G2** (no test file transitively imports `src/main.ts`) and **G4**
   (`resetServicesForTests` does not exist): **both pass today**, and they are the gates that make
   G1 and G3 trustworthy later. **G1 and G3 are expected-red at this slice and must be recorded as
   such**: the tree currently has **4** `import.meta.` sites (`main.ts:103`,
   `generation-marker.ts:111`, `import-ops-data.ts:42`, `config-path.ts:17`) and **2**
   `new ConfigLoader` sites (`main.ts:34`, `import-ops-data.ts:63`), and both only reach one and one
   at slice 5. A suite that runs red is a broken gate, so the runner reports G1/G3 as **pending**
   rather than failing until slice 5 — stated here so that is a decision, not an accident.
   verification: the 59 existing cases run; G2 and G4 green; G1/G3 pending with the counts above.
   **Landed, and the pending state ended here.** G1 and G3 went green with this last slice: `import.meta.`
   reached 0 and the loader and `publish` call sites reached 1 and 1. The root run therefore has **0
   skips**, and any skip is a regression rather than a pending gate.

2. **One statement of where things live.** The resolver (`CONFIG_ROOT`, `DUCKDB_PATH`, import
   inputs); the data file passed explicitly into `DataIntegration`; the script default added; the
   four wrong literals deleted. **One file outside `apps/server`, deliberately:** `packages/config`
   gains a case asserting `new ConfigLoader(<a path that does not exist>)` returns without throwing
   and the **subsequent** `get()` rejects with `/Failed to load KPI configuration/`. `AGENTS.md:28`
   goes 39 → 40.
   verification: `pure` — the location/existence assertions and the new `packages/config` case. **No
   `import.meta` grep here:** the gates are cases in the G group, and `G1` is slice 5's.

3. **`writeDomains`, `conf.yaml`, and the triage.** The `Config.conf` key, its schema and `readConf`,
   the `stage()` copy, the `withoutIds` preservation; the new verb (stage empty → validate the
   catalogue standalone → install it by rename, branching on whether a live `domains/` exists → memo
   with the null fallback); `index.ts:4` → "six values and ten types" (**superseded by slice 4**,
   which exports `DomainDefinitionSchema` and makes it *seven* — see *The surface*); `README.md:12,19-20`
   corrected. verification: `pure` — the W, C and E groups.
   **This slice is `packages/config` only, and that is a ruling rather than an omission.** There is no
   app-side `conf.yaml` reader at all: `ConfigLoader` reads configuration, holds it in memory and keeps
   it on disk in step with that memory, so the seed is read where every other file is. And **a root
   that does not exist is created, not refused** — the whole policy, with no window analysis and no
   expected-id check; the one log line naming the absolute resolved root is observability, not a guard.
   Both are the app's to act on, and the app acts at **boot step 1**, which is where this card already
   places it. `boot.ts` is slice 5's file, so root creation has no slice-3 home, and putting it in
   `resolvePaths()` instead would contradict the no-I/O contract that module's own case pins. Likewise
   the both-empty / fail-fast **triage** is a `boot` step: this slice pins that the predicate is
   *unchanged* (E3) and that a nonexistent root is distinguishable (E1), which is everything the triage
   needs from the package.

4. **Stage A, the shared budget, and the services module.** `generateDomains` with the ladder, its
   schema and count validation, the transport path, and the `CallBudget` object; `generateKPIs` reads
   the injected budget instead of its closure locals; the services module with its registry and the
   `boot(deps, registry = …)` signature; `DataIntegrationFactory` relocated to the data-access module,
   so `openDataLayer()` — and `strictEngines: true` — have a real owner. The new ADR lands here.
   verification: `pure` — the D and S groups.

5. **The boot order, the entry point, the gates, and the deletions.** `boot.ts` exports the seven
   steps as `boot(deps, registry = servicesModule)` with deps **required** and **no defaults inside**;
   `main.ts` builds the real deps, parses `--force-gen`, and calls `boot` at module top level, so
   **`import.meta.main` is deleted**. The `start` scripts land. The generation branch takes the
   `layer.bak` backup, clears `domains/` and `kpis/`, runs Stage A then B, and writes the log.
   Deleted: `generation-marker.ts` (**286 lines, 12 exports** — 8 values and 4 types, counted before
   deleting; an earlier draft of this line said 13), `ServiceContext`, `DataIntegrationFactory`,
   `importCompositionWithGeneration`, the barrel, `skipGeneration`, `test-data-importer.ts` — with
   `translateSqliteSchemaToDuckdb` (`:24-42`) **surviving** into the new import module — and
   `clearTestData` / `hasTestData` / `importCSV` / `createTestTable` (0 callers each).
   `getImportedTables` survives: live at `import-ops-data.ts:69`.
   verification: `integration` — real `ConfigLoader` on a temp root, real filesystem, fakes for the
   two external systems, the B group, and **G1 and G3 turn green here**. The `import.meta.` count goes
   **4 → 2 at slice 2 → 0 here**, and the 2 is where an earlier draft of this card was wrong: it
   predicted 4 → 1. Slice 2 removed two of the four (`config-path.ts` went with the resolver, and
   `import-ops-data.ts` now takes its paths from it), and the two that remain are
   **`main.ts:103` `import.meta.main`**, deleted by this slice, and
   **`generation-marker.ts:111` `import.meta.url`**, which dies with that module here too. It is
   `defaultDataFile()`, one of the marker module's 13 exports, and it was left alone at slice 2
   precisely because `generation-marker.ts` is not on that slice's line list.

## Protection of the measured behavior

**This section is the single home of every count in this card.** Nothing below restates its numbers.

### The partition, re-derived from zero

Against the current tree: **`generation-marker.test.ts` 20, `import-composition.trigger.test.ts` 23,
`import-composition.test.ts` 6, `service-context.test.ts` 5, `data-integration-factory.test.ts` 5 =
59.**

| Bucket | Cases | What |
|---|---|---|
| **Dead — subject deleted** | **49** | 20 marker (module deleted); 13 trigger with no surviving intent (fingerprint branches, the fingerprint fail-open, `layerKpiCount`, size diagnostics, corrupt-marker recovery, `skipGeneration`); **all 6** composition cases, since `importCompositionWithGeneration` — the surface that isolates failure — is deleted with the marker and the singletons; 5 + 5 from the two deleted singletons |
| **Surviving intents, re-expressed** | **10** | mapped below |

**59 = 49 dead + 10 surviving.**

### The 10 surviving intents and where each went

| Old intent | Carried by |
|---|---|
| a skip costs nothing and says so | **B1** |
| force regenerates regardless | **B4** |
| a zero-KPI outcome is recorded, not retried silently | **B2** (log line) |
| a throw is recorded | **B5** |
| a wrong API key is recorded | **B5**, and the log is why it is *permanent* |
| a partial outcome is recorded as-is | **B2** |
| a flag-write failure never fails the run | **F5** |
| a failed flag-write does not claim the next run will skip | **F5** |
| a successful flag-write does claim it | **F1** |
| a failed *import* still propagates | **deleted** — no subject. `boot` does not import, and `db:ops:import` is a separate process, so there is no import failure inside a boot for the intent to describe |

### New case labels

**G — the gate suite** (`node:fs`, walks the tree)

- **G1** no `import.meta.` in `src/` outside `__tests__` — broader than the fragility it guards, so
  `import.meta.url`, `.main` **and** `.env` are all banned. **Lands at slice 5.**
- **G2** no test file transitively imports `src/main.ts` — the entry-import hazard, checked by
  walking the import graph from every file under `__tests__`. **Lands at slice 1.**
- **G3** exactly one `new ConfigLoader` and one `publish` call site outside `__tests__`. **Lands at
  slice 5.**
- **G4** `resetServicesForTests` does not exist anywhere. **Lands at slice 1.**

**Two properties of the gate suite itself, decided while landing it and recorded here so a later
slice cannot undo them by accident:**

- **It lives at `apps/server/src/__tests__/gates.test.ts`, not under `src/services/__tests__/`.** It
  describes the whole of `src/`, and `src/services/` is what slice 5 deletes — a gate suite filed
  inside the code it gates goes with that code, taking G1–G4 to **zero** precisely at the slice that
  is supposed to make them meaningful. This is the only placement under `src/` that satisfies both.
- **G3's `publish` pattern counts call sites, not declarations.** The registry's interface and its
  factory each *declare* `publish(services: Services): void`, so a pattern matching `publish(` blindly
  counted those two and G3 could never reach its asserted value of one — **unreachable, not merely
  red**, and silently so, since the gate would have read as a pending count rather than a broken
  pattern. The pattern now rejects the declaration shape (a parameter list closed by `)` and then a
  `:` for the return type). Measured: it sees `servicesModule.publish({ … })` and `publish(x)` and
  rejects both declarations. `new ConfigLoader` needed no such treatment — a class is *instantiated*
  with `new`, so the two spellings cannot collide.
- **Its tree walk excludes generated directories** (`generated/`, alongside `node_modules/`, `.turbo/`,
  `data/`, `dist/`, `out/`, `coverage/`). The Prisma client is generated *into* `src/`
  (`src/infra/db/prisma/generated/`), so a walk that included it would make G1 a statement about
  Prisma's runtime paths rather than about this app's. G1's subject is the app's own code.

**F — the flag** (`generated.log`)

- **F1** the log's **existence** alone decides: present ⇒ skip
- **F2** written after a successful run, replacing previous contents
- **F3** written after a **throw** — so a wrong `OPENCODE_API_KEY` is permanent until deleted. The
  case must run against a **loaded** root (a catalogue with no KPIs — what a crashed prior run or
  `--force-gen` leaves), not only `missingRoot()`: on a missing root the memo is `null` and the
  fallback happens to be right, which is how the stale-memo defect hid
- **F4** content is **never parsed**: arbitrary text is a valid log
- **F5** a log-write failure never fails the run

**W — the new verb** (`packages/config`)

- **W1** writes the catalogue and it becomes readable
- **W2** rejects an invalid definition and writes nothing
- **W3** the memo picks up the catalogue, and `conf` and `kpis` are preserved
- **W4** **null memo**: the both-empty `get()` threw, `writeDomains` seeds `conf: null` and
  `kpis: []`, and a subsequent `get()` returns `{ conf: null, domains: N, kpis: [] }`
- **W5** **replace, not merge**: a domain the new proposal omits does **not** survive
- **W6** the commit is one directory rename, so a partial catalogue is unrepresentable
- **W7** `write(kpis)` still throws on a root with no domains — the preserved precondition
- **W8** **`writeDomains` sets `memo.conf` from disk**, so a cold start's memo reports the root's
  `conf.yaml` instead of `null` — the second of the two places where `get()` and disk disagreed about
  `conf`, and the one `getConf()` exposed

**E — the empty-root triage** (`packages/config`)

- **E1** a nonexistent root throws the *distinguishable* "Configuration root does not exist"
- **E2** a root holding `conf.yaml` **and a domain**, with no KPIs, loads and reports the seed — the
  root file is invisible to the scan, so the reader is explicit. *(A root holding **only** `conf.yaml`
  does **not** load, and cannot: that is E3. This label originally said it did, which contradicts E3's
  unchanged predicate.)*
- **E3** the both-empty predicate is **unchanged**; the *app*, not the package, reads it as cold start

**C — `conf.yaml`**

- **C1** the minimum shape `{domains: {count}}` validates and comes back **as written** — the "reaches
  Stage A" half is slice 4's, since Stage A does not exist until then, so the label is **split** rather
  than dropped and both halves are named
- **C2** `names` is genuinely optional, and is read back verbatim when it is there
- **C3** a malformed `conf.yaml` fails **naming the file**, at read time — so before any LLM call
- **C4** an absent `conf.yaml` ⇒ `Config.conf` is `null`, `get()` still succeeds, and the package
  writes no file to stand in for it
- **C5** `count` is bounded: 0, negative, non-integer and 10 are all rejected, and 1 and 9 accepted
- **C6** **the seed survives a `write()`** — `stage()` copies the root file into the staged replica, so
  the memo rebuilt from it keeps `conf`. This is what makes the `stage()` copy and the `withoutIds`
  preservation load-bearing, and it is the case the card's own list was missing
- **C7** **`getConf()` returns the parsed seed without touching `this.memo`** — the two constraints
  stated above, both pinned: the memo is untouched, and the seed comes back even when the layer does
  not load, which is the only situation boot needs it in

**D — Stage A** (`packages/kpi-generator`)

- **D1** proposes exactly `count` domains, each satisfying `DomainDefinitionSchema`
- **D2** the count is adjustable — `count: 3` yields 3
- **D3** `names` seeds the identities; the model fills the remaining required fields
- **D4** `names` absent ⇒ the model proposes the identities
- **D5** a count or name-length mismatch is a hard failure, not a short catalogue
- **D6** the ladder is used: a rejected entry is re-prompted with its reason, up to `maxRetries + 1`
- **D7** a **transport** failure is reported, not re-prompted
- **D8** Stage A spends the **shared** budget, and `count: 9` is the documented ceiling — worst case
  `3 + 27 = 30`, **zero headroom**; `count: 6` is `21`. **`count: 10` would truncate silently** and
  `11` is the first count that even warns, so the bound at 9 is not conservative

**S — the registry**

- **S1** a second `publish` throws — **through the real `servicesModule`**, not a test-supplied one, so
  the object production uses is the object under test. This is only safe now that
  `resetServicesForTests` is gone: the case publishes twice, asserts the throw, and lets the process
  end. Deleting the global reset is what made the real registry testable, and this case is what closes
  the last gap in the "enforced, by tests" claim.
- **S2** a test-supplied registry leaves the process-wide one untouched — isolation proven by the
  **absence** of a reset rather than by a reset's behaviour

**B — the boot order, the flag, the instance** (each `boot()` with its own registry)

- **B1** `kpis.length > 0` ⇒ skip; no LLM client constructed
- **B2** empty layer + no log ⇒ Stage A then B, log written
- **B3** empty layer + log present ⇒ skip — the no-loop case
- **B4** **any** run that clears the layer backs up **both** directories to `layer.bak` and clears
  both — `--force-gen` and the ordinary path alike
- **B5** a throw during generation **fails the boot**: the cause is named, the cleared directories are
  named, and both recoveries (`--force-gen`, the backup) are pointed at. Neither the memo nor a
  freshly-read empty layer is served
- **B6** **an unreadable or invalid layer with a non-empty catalogue fails fast**, naming the cause —
  the triage's other branch, and the one that makes the `kpis: []` fallback sound
- **B7** the log names the backup path on **every** run that clears
- **B8** the **Stage A → `writeDomains` → Stage B handoff**: after Stage A the catalogue is on disk and
  readable and Stage B runs over exactly it. Boot performs no import — `db:ops:import` is a separate
  process
- **B9** the layer is read from disk exactly once per process, and `write()` refreshes the memo so a
  later read sees the new KPIs
- **B10** `getDataLayer()` / `getConfigLoader()` return the **same objects** the generator used —
  identity, not equality
- **B11** no fingerprint: a source-level assertion that the generation path hashes nothing
- **B12** the first lines of boot name the absolute resolved root
- **B13** a **loaded** root — a catalogue with no KPIs, which is what a crashed prior run or
  `--force-gen` leaves — is the case F3 and B5 are pinned against, because a missing root leaves
  `this.memo === null` and the fallback happens to be right, which is how the stale-memo defect hid
- **B14** a **fresh root's `conf.yaml` count reaches Stage A** — the seed is read through
  `getConf()` rather than from the layer memo, so an operator's `count` is honoured on the one boot
  that creates the layer

**60 labels = 9 re-expressed + 51 new subjects**, from the group lists above: G(4) + R9 + F5 + W8 +
E3 + C7 + D8 + S2 + B14 = 60. The tree goes **59 → 60** counting the gate suite. **All 60 are now
implemented**; the corrective pass added the four that the earlier delivery had left as prose — W8, C7,
B13 and B14 — and every figure below was re-measured after it. Two of the group
countdowns — R9, the nine `resolvePaths` location/existence cases, and C6, the case that makes the
`stage()` copy and `withoutIds` preservation load-bearing — were added by slices that had been
implemented before this list was re-derived, and their absence is why an earlier version of this
paragraph carried three competing totals.

**These are labels, not cases, and the two are not in step.** Most labels are one case; **D6 and D8 are
not.** D6 ("the ladder is used") is four cases and D8 ("the shared budget") five, because each is a
*mechanism* rather than a behaviour, and a mechanism needs its parts pinned separately: that the
ladder runs, that it stops at `maxRetries + 1`, that a schema rejection reaches the model with its
reason, that an unparseable answer is a failure rather than an empty catalogue; and for D8, one call
per round, the `3 + count × 3` arithmetic, an exhausted budget naming its own cause, the `count` bound,
and the seeded-name check. **Measured, at the review of this delivery and again after the review's fixes:** `apps/server` runs
**43 passing cases across 5 files** (`boot` 23, `resolve-paths` 9, `gates` 5, `data-access` 3,
`services-registry` 3), `packages/config` **58 across 1**, and `packages/kpi-generator` **139 across 6**
(`generate` 50, `prompt` 49, `context` 13, `domains` 16, `llm` 7, `surface` 4). D6 is **four** cases and
D8 **five** — counted from the `test("D6:` / `test("D8:` titles, not from the labels. Two earlier
versions of this paragraph were wrong: one claimed 75 across 8 for the server, and one gave D6 as five.
The review's own corrections moved every server figure (`boot` 18 → 23, `gates` 4 → 5, `data-access` 7 →
3) and `config` 55 → 58, which is why the numbers are re-measured rather than carried.

### The count, stated honestly

The deleted mechanism got **33** cases (20 marker + 13 trigger). The two new surfaces — catalogue
generation and the new verb — started at 6 and 5 and are now **8 and 7**, because both decide whether
the layer exists at all and both had uncovered defects: Stage A's single un-retried call,
`writeDomains`' null memo on the primary path, and the partial-catalogue hole. That is the asymmetry
stated head-on: the old design's coverage argument explains the deaths, but it is an argument about a
`sha256` comparison, not evidence about the new surfaces. The counts are raised, and only the
case-by-case list above is offered as evidence.

## Verification

- **Profile: `integration`** (with `pure` for slices 2–4).
- **Evidence:** the labelled cases above, the type criterion, and one real rehearsal through
  `bun run start`.
- **Rationale:** the risk is ordering, staging, atomicity, the budget and identity. The two things
  faked are the two external systems. Everything local is real, because a mocked filesystem would be a
  strictly weaker witness for a claim that is *about files and directories*.
- **The rehearsal is two boots and needs a key.** The first boot **pays twice over** — Stage A's
  ladder plus Stage B's, ≈10 minutes and ≈7 paid calls on the measured run. Only a second boot skips.
  Without a valid `OPENCODE_API_KEY` the first boot writes the log anyway (F3), so every subsequent
  boot skips into a permanently empty layer; the rehearsal must therefore verify that
  `rm generated.log` plus clearing `kpis/` restores generation, and that `layer.bak` is on disk when
  a forced run starts. A forced regeneration can legitimately produce a **different** layer against
  identical data, because round-1 survival measured **57–97% run to run** on an identical prompt.
- **Three accepted consequences at serve time:** `OPENCODE_API_KEY` is now a **serve-time**
  dependency and `.example_env` ships it empty, so documented setup fails to boot when generation is
  needed; without a key nothing is usable and the log makes it permanent; the first boot costs ≈10
  minutes.
- **Deployment precondition: a shared volume for the database and `CONFIG_ROOT`.** Otherwise each
  replica generates its own layer, and with that survival spread "disagree" means materially
  different layers from identical data.
- **No working linter, no working formatter, a 1-error type baseline in a dependency, no CI.** The
  test suite is the only automated tripwire, which is why slice 1 exists and why the structural claims
  are cases rather than greps. `bun --filter=server run check-types` **exits 2 and that is expected**:
  the criterion is the error *list* — **0 errors in `apps/server` files, total 1** — and **fixing that
  dependency error would read as a regression.**

## Module Map

| Responsibility | Owner | Interface / seam | Dependencies | Verified through |
|---|---|---|---|---|
| The boot order, once | `src/boot.ts` | `boot(deps, registry = servicesModule)`; deps **required, no defaults inside** | everything below | B group |
| Real wiring + launch | `src/main.ts` (entry) | top-level `boot(realDeps())`; **no export, no guard**; parses `--force-gen` | resolver, data-access, loader, factory | rehearsal |
| **Where a tool gets its instances** | `src/services.ts` | `publish({dataLayer, configLoader})` once; `getDataLayer()` / `getConfigLoader()` | nothing | S + B10 |
| Where things live | resolver | `resolvePaths(env?, base?)` → `{ root, dataFile, schema?, excel? }` | `node:path` | slice 2 |
| **The layer's global config** | **`ConfigLoader` (`packages/config`)** | `Config.conf`; `readConf`; preserved by `stage()` and `withoutIds` | `js-yaml`, `zod` | C + W3 + E2 |
| **Stage A — the catalogue** | `generateDomains` (`packages/kpi-generator`) | the ladder over the whole catalogue; a `CallBudget` and an `LLMClient`; **no filesystem** (`surface.test.ts` bans it) | data context, `config` | D group |
| **Stage B — the KPIs** | `generateKPIs` (`packages/kpi-generator`) | **unchanged except that the budget is injected**; its input catalogue now exists | as today | B group |
| What a run cost | the flag (`generated.log`) | existence only; never parsed | `node:fs` | F group |
| The destructive step | `boot` | `layer.bak` copy of both dirs whenever the layer is cleared, cleared together; **restored by the user** | `node:fs` | B4, B7 |
| The seed accessor | `ConfigLoader.getConf()` | `ConfDefinition | null`; **never touches `this.memo`** | `js-yaml`, `zod` | C7, B14 |
| The data layer's lifecycle | data-access module | `openDataLayer(): Promise<DataLayer>` | `data-integration` | B group; rehearsal |
| The operational dataset's shape | import module | `importOperationalData(data, …)`; `listImportedTables(data)` | `data-integration`, `xlsx` | B8; rehearsal |
| The catalogue on disk | `writeDomains` (`packages/config`) | one directory rename | staged-validate-commit | W group |
| The operational import CLI | `scripts/import-ops-data.ts` | 2 positionals; **no `--force-gen`** | resolver, data-access, import | rehearsal |
| The structural invariants | the gate suite | `node:fs` over the tree | — | G group |

`kpi-generator → {config, data-integration}`, `server → {config, kpi-generator, data-integration}`,
`config → {}` — **unchanged.** No new package edge is created.

## Routed to the corrective pass, not to this card

The review of the delivered tree raised six further findings. They are **corrective, not design** —
each is a defect in code the five slices already wrote — so a developer pass owns them and this card
records only that they are not lost:

- **G3's ternary hole** (`gates.test.ts:257`) — the pattern does not see a ternary call site, so G3
  can pass while a `publish` is hidden in one.
- **The un-deleted `DataIntegrationFactory`** (`data-access.ts:59-111`) — slice 5 was to delete it.
- **The dead `ran` field** (`generate.ts:88-95`).
- **`llmCalls` mis-reporting** in `domains.ts` and `generate.ts`, which makes `generated.log` record
  Stage A's calls as Stage B's.
- **The stale `docs/CONTEXT.md` glossary at `:11`**, which is the exact inverse of the invariant at
  `:79`.
- **The stale fingerprint copy** in `docs/research/server-adoption-blockers.md:354,374-380`.

## Open decisions needing the user's answer

1. **Manual regeneration needs two deletions** (`rm generated.log` *and* clear `kpis/`), because step 5
   short-circuits before the log is read. A one-deletion path would require consulting the log
   **before** `kpis.length`, reopening the settled "files present, log absent ⇒ skip" case.
2. **CLOSED at slice 4.** `apps/server/src/services/__tests__/data-integration-factory.test.ts:41`
   built `{ duckdb: { databasePath } }` when the real key is `structured` — `ConfigOverrides` in
   `packages/data-integration/src/v2/config/schema.ts:34-36` has no `duckdb`. The case asserted its
   own locally-built literal and never reached the real schema, so it **passed while asserting a shape
   the package had never had**, and would have kept passing after the key was renamed. Fixed in the
   slice that moved `DataIntegrationFactory` to the data-access module: the literal is now typed as
   the real `ConfigOverrides`, so a rename there reds the case, and it asserts on the value and on
   the absence of `duckdb` rather than on a local echo.
3. **A cold start cannot read `conf.yaml`, and this slice did not fix it** — `get()` parses the seed
   and then throws the both-empty error, so the seed is discarded with the throw and boot's cold-start
   sentinel has no `conf` to read. An operator who writes `conf.yaml` into a **fresh** root therefore
   gets the app's default count (6), silently and without an error. The seed is reachable only in the
   narrow window where the layer loads — a catalogue with no KPIs, which is what `--force-gen` leaves
   behind. The fix needs a decision this card does not contain: either `ConfigLoader` returns the seed
   alongside its both-empty throw, or the app is given a read for it, and the second is **forbidden** by
   the ruling that `ConfigLoader` owns the file. Pinned as a case in `boot.test.ts` so the behaviour is
   visible in the suite and not only here.
4. **`data_example/` and `docs (deprecated)/` are untracked and unignored** — a bare `git add -A`
   sweeps 3.4 MB of xlsx and 1,387 lines of Spanish design docs into a commit, and the boot script's
   default import paths point at a directory a fresh clone does not have. Ignored, committed, or left
   alone.

## Affected docs

The line-level table lives in **`docs/tasks/server-boot-pipeline/00-affected-docs.md`**. What stays
here is the decision those documents encode: **the fixed-database invariant, the one-bit flag trigger,
two-stage generation, the untracked layer root, `ConfigLoader` owning `conf.yaml`, and the simple
backup** — recorded in one new ADR that lands with slice 4.

---

## POSTSCRIPT (2026-10-19) — layout superseded by `docs/stories/data-root-one-mount.md`

The resolver CONTRACT this card establishes is unchanged (env verbatim over
base; defaults `join(base,"config","kpis")` / `join(base,"data","bi.db")`; no
app-code default for the import inputs). What relocated, pointers only: the
tracked layer now lives at the repo-root `data/config/kpis/` (conf.yaml INSIDE
the root), DuckDB at `data/duckdb/bi.db`, import inputs at `data/import/` —
routed entirely by the root `.env` (the ONE env file; `apps/server/.env` is a
symlink to it) whose five path keys are cwd-relative, and by the package
scripts' `../../data/import/…` defaults. The template is the root
`.example_env`; there is no `apps/server/.example_env` anymore.
