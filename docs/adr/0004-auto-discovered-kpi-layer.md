# ADR-0004: Auto-discovered KPI layer (semantic knowledge map + certified generation)

- Status: **Superseded** — the pipeline it describes was built, then deleted. See *What reversed this* below.
- Date: 2026-09-16
- Superseded by: the metric-layer extraction recorded in `docs/stories/kpi-generation-package.md`

## What reversed this

**This ADR's decision was implemented, measured, and then removed.** It is kept because the reasoning
is still partly true and because the failed shape is worth remembering. Every clause below that
describes a *mechanism* is false of the current tree; the clauses describing *intent* mostly survive.

**Reversed — these mechanisms do not exist:**

| This ADR | What replaced it |
|---|---|
| 1. The **knowledge map** (line 14): persisted semantic layer, its existence the one-time marker | **Deleted.** There is no knowledge map, no persisted semantic artifact, and no marker file. The data context is built in memory once per generation run and never written. |
| 1. **Deterministic certification** (line 14): static safety + structural validation + execution probe, "LLM proposes, code certifies" | **Deleted** with `src/discovery/certifier.ts`. What remains is the execution probe alone, and its bar is `rowCount > 0` — which a wrong enum filter passes (measured: 5,952 of 5,972 rows, no error). Nothing certifies anything now. |
| 2. **`options.yaml`** and the config **reload** after init (line 16) | `options.yaml` deleted; the loader memoizes with **no `reload`**, and `main.ts` reads the layer once. |
| 4. "all discovery logic lives on the server side" (line 20) | **Reversed.** The logic moved to `packages/kpi-generator`, which knows nothing about the app. |
| 5. "existing ids are **never overwritten**" (line 22) | **Reversed, and the direction matters.** `ConfigLoader.write` is **last-wins on collision**. The generator *skips* an id the layer already holds, so the two are consistent — but a reader who remembers only "id-protected" will mispredict `write`. |
| 5. Atomic deployment validated by "a full loader round-trip before commit" (line 22) | **Kept, and it is the durable part.** `ConfigLoader.write` validates the complete post-commit layout on a *staged replica* of the root before committing anything, and every failure mode is monotone in the added direction, so a partial commit cannot produce a layout the reader rejects. This is the one mechanism from this ADR that survived intact. |
| The **15 hand-written golden-reference KPIs** (line 28) | **Deleted** (lines 26–28 below describe a disposition that no longer exists). The layer is machine-only and arrives empty; there is no golden reference and no yardstick. |
| 6. Domain families (line 24) | **Kept, and now stronger:** the 6 ids are **committed YAML files** under `apps/server/config/kpis/domains/`, and a KPI naming an undeclared domain is rejected at write time. |

**Still true, and still the reason the project is shaped this way:**

- Discovery-time SQL generation is allowed; **query-time is not** (line 18). The invariant from
  ADR-0002 survives this ADR and its successor.
- Domain families stay fixed; discovery does not mint subagent identities (line 24).
- The data-integration package remains schema-generic and knows nothing about KPIs (line 20) — now
  load-bearing, since it is a dependency of the generator rather than a library the server calls into.
- Generated KPIs carry provenance (source, timestamps, source tables, confidence). `provenance.source`
  is now **required**, so a KPI cannot be read as having silently-empty provenance.

**Measured, and the reason the certification bar was dropped rather than rebuilt:** four real pilot runs
gave round-1 survival of 57% / 97% / 70% / 90% — a ~40-point spread at n=30, larger than any effect
attributable to a change. **A survival rate at this sample size is not a measurement of anything**, so
the gate built to police it could not police it. An earlier run scored 19% purely because the harness
bound every date parameter to a pre-data window; the parameters, not the model, were most of the bar.

**The capability this ADR assumed still exists does not.** The KPI query tool, the
parameter-substitution engine and the result formatter were deleted with `apps/server/src/tools/`. The
runtime still cannot answer a question, and that — not this ADR — is what the next task must close.

## Context

ADR-0002 established a configuration-driven KPI layer: 15 rigorously designed KPIs written by hand into a single `apps/server/config/kpis/kpi-config.yaml`, validated at startup, and executed verbatim by the agent tooling ("the LLM never writes SQL"). This works but requires KPI/SQL expertise: defining the metric layer is a human analyst task, the fixed KPI set is bound to one hand-analyzed schema, and adding a dataset means re-doing that analysis.

The product direction changed: the system must eliminate the need for SQL/KPI expertise by discovering the metric layer Automatically from the database schema during data initialization, building a full semantic-layer knowledge map, generating KPI definitions, and certifying them deterministically before deployment — fully autonomously, with no human approval gate.

## Decision

1. **Discovery, not curation, produces the metric layer.** An init step in the server's operational-import composition runs once on first data ingest: it observes the imported datasets, builds a persisted **semantic knowledge map** (tables, column semantics, statistics, sample values, name-pattern relationships confirmed by value-overlap, conventions), has an LLM **propose** KPI candidates mapped to the fixed 6-domain catalogue, and **deterministically certifies** each candidate before anything is deployed ("LLM proposes, code certifies").

2. **Configuration becomes multi-file.** The single monolithic `kpi-config.yaml` is removed; the metric layer is stored as one file per domain (`config/kpis/domains/*.yaml` — the fixed catalogue: comercial, rentabilidad, inventario, abastecimiento, fulfillment, devoluciones), one file per KPI (`config/kpis/kpis/*.yaml`), and an optional `options.yaml`. The loader scans directories, validates each file (zod + SQL checks), enforces cross-file consistency (unique ids, every KPI's declared domain exists), and is reloaded explicitly **after** data initialization completes — never assumed mid-init.

3. **Discovery-time SQL generation is allowed; query-time is not.** The invariant from ADR-0002 ("the LLM never writes SQL") narrows to: **the LLM never writes SQL at query time.** At discovery time the LLM may propose parameterized SQL, but a candidate reaches the config only after deterministic certification: static safety checks, structural validation (referenced tables/columns exist, every `:param` declared), and an execution probe (read-only, bound parameters, no dataset cost blow-up). Visualization type and outputFormat are still configuration artifacts — discovery writes them; the runtime never infers them.

4. **Data-integration remains agent-agnostic.** Any new package surface is schema-generic: a dataset inventory (durable base references with schema and row counts) and a non-recording read-only query probe. The package knows nothing about KPIs, knowledge maps, or agents; all discovery logic lives on the server side.

5. **Certified generation is atomic and traceable.** Discovery writes through staging: generated files are validated by a full loader round-trip before commit, per-KPI files are written atomically and existing ids are never overwritten, and every generated KPI carries provenance (source, timestamps, source tables, confidence). A failed discovery run leaves the previous config intact and does not fail the data import.

6. **Domain families stay fixed.** Discovery classifies into the existing 6 domains; it does not mint new subagent identities. The fixed domain catalogue (id, name, description, responsibility question) is data, loaded from config like everything else.

## Hand-written KPI disposition

**Historical.** The 15 hand-written KPIs were migrated into per-KPI files as the initial metric layer,
and were kept as the golden-reference yardstick for assessing generation quality. **All 15 have since
been deleted**, together with the yardstick itself. The layer is machine-only, and there is no committed
example of a valid KPI file anywhere except the test-only fixtures in `packages/config` — which must
never be restored into `apps/server/config/kpis/kpis/`, because a seed would bring back the
cross-references the loader tests no longer assert.

## Alternatives considered

### Keep hand-written monolith, discovery only Advising (report-writer–style)
Rejected: discovery output would be second-class data with no load path; the requirement is that discovery produces the actual metric layer.

### Fully dynamic domains (discovery mints subagent identities)
Rejected by product decision: subagent ids/responsibilities become non-deterministic across runs, weakening evaluation and report selection. Known ontologies win for thesis evaluation.

### Let the loader ignore generated files until success/`manual` review
Rejected: the autonomous no-human-gate decision requires deployment without review; safety comes from certification, not approval.

### Store the knowledge map in ChromaDB
Rejected for now: the map is structured and must reload deterministically as an auditable artifact; a versioned YAML file is the honest format. Vector retrieval augmentation remains future work.

## Rationale

Discovery pushes the analyst's skills into the system instead of the user: the semantic map is exactly the context that makes KPI design thoughtful, and certification converts probabilistic generation into vetted configuration — preserving ADR-0002's core win (a validated, auditable, YAML-only-changeable metric layer) while removing its cost (human SQL expertise per dataset).

## Consequences

- Positive: no KPI/SQL expertise needed for a new dataset; metric layer scales to any ingested schema; KPIs gain provenance; the fixed catalogue provides a deterministic test seam.
- Negative: discovery quality depends on LLM proposals (mitigated by certification + golden-reference tests); config gains one file per KPI; discarding candidates means an autonomous run may under-cover (a documented, accepted limitation, revisited by re-running discovery).
- Invariants replaced: the "fixed metric layer of 15 KPIs" invariant; the "agent never writes SQL" invariant narrows to query time (ADR-0002 remains authoritative for the runtime selection model, visualization-comes-from-config, and parameterized execution).

## Related

- ADR-0002 (configuration-driven KPI layer — partially superseded; the runtime-selection model, the visualization decision and parameterized execution are still authoritative)
- ADR-0001 (reference-based data layer), ADR-0003 (dataset checkpoints/lineage)
- **Deleted with this ADR's implementation:** the `docs/specs/auto-kpi-discovery.md` spec and `docs/tasks/auto-kpi-discovery/` (tasks 01 inventory/probe → 02 multi-file config → 03 knowledge map → 04 certifier → 05 generator → 06 pipeline/deployment → 07 real-LLM verification).
- Current state and the decisions the rebuild must make: `docs/research/server-adoption-blockers.md`
- The change that superseded this ADR: `docs/stories/kpi-generation-package.md`
