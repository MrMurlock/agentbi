# ADR-0005: Generate the layer once, at boot — a presence flag, and two stages

- Status: **Accepted**
- Date: 2026-09-28
- Decides: how the metric layer comes to exist, and how often it is allowed to
- Relates to: ADR-0002 (configuration-driven KPI layer), ADR-0004 (superseded; the
  generation pipeline it describes, in an earlier shape), ADR-0001 (the data layer)

## Context

Generation was triggered by a `sha256` **fingerprint** of the derived DuckDB file, recorded in a
versioned `generation-marker.json` beside it (`988bf4a`). Whether a run happened was therefore a
function of whether the database bytes had changed since the last run that produced them.

That trigger asked a question this design never asks. It existed to answer *"is the data different
from last time?"* — and the data is not allowed to be different in the way that question implies.
Rows are **added on top of the same initial dataset**; the schema is fixed. So a fingerprint over
the file is a proxy for a fact about the world that does not hold, and it costs a great deal to
maintain: the digest algorithm, a versioned on-disk format, the file's **size** as a second signal,
a heuristic for "same size, different hash" being non-determinism, and a fail-open path when the
database could not be read at all. Six of the seven pieces of machinery exist to interpret a
comparison the design does not need.

It was also **expensive in a way the marker made permanent**. The stickiness rule was `llmCalls > 0`
— calls that *completed* — so a dataset the model could not certify was charged once and then
skipped, but so was a run that crashed, and a wrong `OPENCODE_API_KEY` was re-attempted on every
single import: 6 calls, ≈70k prompt tokens, ≈10 minutes, indefinitely, with "never tried" looking
exactly like "tried forty times".

## Decision

**1. The trigger is a one-bit presence flag.** Boot writes `generated.log`; the log's *existence*
alone decides whether generation runs. Its contents are **never parsed** — arbitrary text is a valid
log — so it cannot rot, cannot need a version, and cannot be half-written in a way that changes the
answer. A file is the cheapest possible representation of "this happened once", and unlike a digest
it costs nothing to read.

**2. The database is fixed, and that is now the invariant the rest rests on.** Its schema never
changes; data is only ever added on top of the same initial dataset. Therefore **new data never
regenerates**: a KPI that exists and works keeps working, and no trigger needs to detect a change
that cannot matter. This is the assumption the previous trigger was a proxy *for*, and stating it
directly is what makes the proxy unnecessary.

**3. Generation moves to boot, and runs in two stages.** An import is an operator action; a layer
that does not exist makes the process unable to serve. So boot reads the layer, and if it is empty,
generates it — **the domain catalogue first (Stage A), the KPIs second (Stage B)** — and then writes
the log. Once, at boot, not on an import hook.

**4. The catalogue is generated too.** Previously the six domain files were committed YAML and only
the KPIs were discovered. That is inconsistent with the layer being machine-only and with the fact
that the domain↔subagent mapping is fixed: a hand-written catalogue and a generated one are now the
same kind of artefact, produced by the same run, against the same data.

**5. The two stages share one call budget.** `maxCalls` is a hard cap for the *run*, not per stage.
Stage A's worst case is 3 calls (one per ladder round at the shipped `maxRetries: 2`) and Stage B's
is `count × 3`, so the bound is `3 + count × 3 ≤ 30` and **`count` is bounded at 9 with zero
headroom**. Truncation is reported, never silent.

**6. `ConfigLoader` owns `conf.yaml`.** The root's global configuration is read by the class that
reads configuration, holds it in memory and keeps disk in step with that memory. It is **optional**:
absent means `conf: null`, never an error, and the package writes no default — the same reasoning
that already lets a layer with domains and no KPIs load.

**7. A missing root is created, not refused.** If the resolved path does not exist, boot creates it.
There is no window analysis, no expected-id check, and no refusal path. Exactly **one** log line
names the absolute resolved root: observability, not a guard. A mistyped `CONFIG_ROOT` gets a fresh
layer, and the boot log's root line is how that is noticed.

**8. The layer root is untracked and stays that way.** No committed artefact exists in it, so there
is nothing to commit. `apps/server/.gitignore:35` ignores `config/`, and that line is **pre-existing**:
`git log -S 'config/' -- apps/server/.gitignore` attributes it to `abd8c89` "untrack config folder",
which precedes the first delivery commit, and no commit from `edd0578` onward touches the file. The
root is generated output, and this decision adds no ignore rule.

**9. Clearing the layer is one backup the operator restores by hand.** Step 6 clears `domains/` and
`kpis/` together — under `--force-gen` *and* on the ordinary path, since a catalogue with no KPIs
fails step 5 — and both are copied to `layer.bak` first: a single fixed name, overwritten by every
run that clears, because the operator restores the last attempt under pressure and a pile of
timestamped directories is a second thing to choose between. Backing up only under the flag was a
refinement nobody asked for, and it is the difference between a recoverable and an irrecoverable
destruction; the cost is paid once per layer, not per boot, because `generated.log` keeps a complete
layer out of step 6. There is **no automatic restore**: a partial catalogue, a half-cleared layer, or
a failed run is recoverable by the operator, so it need not be designed away. The boot log names the
backup path on every run that clears.

## Consequences

- **A wrong `OPENCODE_API_KEY` becomes permanent.** The log is written on a throw too, so a
  configuration error records itself as a decision. Recovery is `rm generated.log` plus clearing
  `kpis/`, or `--force-gen`. The old trigger deliberately did *not* do this, on the grounds that a
  configuration error must not be able to make itself permanent; the trade is accepted in exchange
  for the first run being the only one.
- **A crash mid-run is recoverable by the operator** from the backup, so no ceremony is built to
  prevent one.
- **The first boot pays twice over** — Stage A's ladder plus Stage B's, ≈10 minutes and ≈7 calls on
  the measured run. Only a second boot skips. The first boot is the expensive one, by design.
- **The domain catalogue is no longer reviewable in a diff**, because it is generated. Its
  reproducibility is bounded by what the model does: round-1 survival measured **57–97% run to run**
  on an identical prompt, so a forced regeneration can legitimately produce a *different* catalogue
  from identical data. Where the old design's reviewability was bought with a committed artefact,
  this one is bought with a stated, measured irreproducibility.
- **Deployment needs a shared volume** for the database and `CONFIG_ROOT`. Otherwise each replica
  generates its own layer, and with that survival spread "disagree" means materially different
  layers from identical data.

## Alternatives considered

- **Keep the fingerprint.** Rejected: it answers a question about data this design does not allow to
  vary, and its machinery is all interpretation of a comparison that cannot matter.
- **A generation state inside the metric layer** (a `meta.yaml` recording schema, model and prompt
  hash). Rejected: it is the fingerprint with better formatting — a set of fields that must be read,
  compared and migrated, where the flag's property is that it is *never read*.
- **Version the log and migrate it.** Rejected: there is nothing to migrate, because the contents
  are never parsed. This is the direct payoff of the one-bit decision.
- **Automatic restore on throw.** Rejected: the user restores, the backup is one directory, and the
  mechanism is one `mv`. A restore-on-throw ceremony is a second state machine for a case the
  operator can already fix.

## Where the design lives

`docs/stories/server-boot-pipeline-and-layout.md` is the delivery card and the single home of every
count. This ADR records the decision; the card records the arithmetic, the cases and the sequence.
