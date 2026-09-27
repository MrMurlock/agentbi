# Project Context

> Shared language and compact project knowledge for agents. Keep this document concise.

## Ubiquitous language

**KPI**:
A vetted business metric defined declaratively in its own YAML file (id, owning domain, name, description, parameterized SQL, parameters, outputFormat, visualizationType, required provenance) and owned by exactly one subagent. A KPI is never "just a number" — it resolves to a result with value/unit/period/dimensions/comparison/breakdown plus a visualization hint. KPIs are **machine-written**: an LLM proposes, the SQL is executed against the real data, and only a proposal that returns rows is committed. The layer **arrives empty** — there is no hand-written set, and producing one is a paid generation run. _Avoid_: metric (ambiguous with raw column aggregation), indicator, query.

**Subagent**:
A domain specialist (comercial, rentabilidad, inventario, abastecimiento, fulfillment, devoluciones) that owns a set of KPIs and answers exactly one responsibility question (e.g. inventario: "do we have too much, too little, or the wrong inventory?"). Subagents are information providers, not report types. The domain catalogue is fixed: these 6 ids are architecture, **not** generation output — they are 6 committed YAML files, and a KPI naming any other domain is rejected at write time. _Avoid_: category, agent (ambiguous with the orchestrator).

**Report**:
A deliverable that combines KPIs from multiple subagents according to its purpose. Three classes exist: **Executive** (fixed structure, five windows: daily/weekly/monthly/quarterly/semester), **Anomaly** (fixed structure — anomaly, impact, evidence, possible cause, recommendation — triggered by a critical KPI event), and **Analysis** (fixed contract, user-defined objective, dynamic KPI selection).
_Avoid_: dashboard, category.

**Reference (DataReference / DocumentReference)**:
What data-integration operations return by default: a handle to a dataset or document, never raw rows. A **base** reference points to ingested data persisted in the DuckDB file (caller-named id, durable across sessions unless marked `ephemeral`); a **derived** reference is a recorded operation over other references and is reconstructible from lineage at any time. Agents operate on references; raw data is resolved deliberately via `read`.
_Avoid_: result set, table (it is not a schema table).

**Lineage (dataset checkpoint)**:
The persistent record of every derived reference: parents, operation, canonical parameters, provenance, session, schema. Derived results are never stored — resolving a reference replays one deterministic statement per lineage node over resolvable parents. Derived ids are deterministic (content hash), so identical derivations collapse and ids cited in old conversations always resolve to the same dataset.

**Origin provenance**:
The caller supplies an optional provenance tag (e.g. a subagent id) once, at ingest or at a root SQL query; every derived reference inherits it. There are no per-operation identifiers (`operationId` is gone); correlation comes from deterministic reference ids.

**Session key**:
An optional caller-supplied key recorded per lineage node — the performing context (e.g. a chat session id), not inherited. The lineage store indexes by session; purging a session deletes its derivations under a dependency guard and drops only explicitly `ephemeral` bases.

**Operational DB**:
The fixed e-commerce-style source schema (`data_example/schema.sql`, exported to `ops_db_export.xlsx`) imported into DuckDB by the server-side operational import (server composition over the package's public operations; the SQLite-dialect schema is translated, the XLSX export carries the data). Import translation strips FK constraints, so all relational knowledge must be derived from naming patterns, value-overlap evidence, and column semantics — never database FK metadata. KPI SQL runs against those durable base references.

**KPI generation**:
The explicit hook at the end of a successful operational import, and the only way the metric layer is ever produced. It reads the committed domain catalogue, builds a data context (relations, columns, statistics, value sets) **once**, asks an LLM to propose KPIs per domain, **executes every proposal's SQL against the real data**, feeds the engine's own error text back for up to 3 attempts, and commits what returns rows through `ConfigLoader.write`. Read-only toward data; failure never fails the import. Its trigger is **a fingerprint of the input data**, not the layer's contents: a `sha256` of the database the import just wrote, recorded beside it, so the same data is never paid for twice and new data always regenerates. A run that **completed at least one LLM call** is recorded whatever it produced — including one that certified nothing, which is what makes the cost stop. A run where **no call completed**, or that crashed, records nothing, so a wrong API key or a transient outage is not made permanent. `db:ops:import --force` regenerates regardless, and is the only way to retry a run that produced nothing. _Formerly_ the "discovery pipeline", which persisted a knowledge map, ran a deterministic certifier and deployed atomically against a marker file — all deleted.

**Generation acceptance bar**:
`rowCount > 0` on a real read-only execution probe, plus a well-formed id (a readable slug) and a declared `domain`. It is **not** semantic correctness: DuckDB does not validate enum membership on a `VARCHAR` column, so a filter naming a value the column never takes returns 5,952 of 5,972 rows with no error and passes the bar. The bar is also only as good as the **parameters** the probe binds — an earlier run bound every date to a pre-data window and rejected 16 of 21 candidates for a reason unrelated to the model, which reads as a 19% survival rate. _Avoid_: certification (deleted, and nothing certifies anything now).

**MetricResult** (design term):
The presentation structure a KPI resolves to: metric, value, unit, period, dimensions, comparison, breakdown, visualization. **It is not realized in code anywhere in this repository**: the types that implemented it (`KPIQueryResult`, `FormattedKPIResult`) and the formatter that rendered it were deleted with the tool surface. `outputFormat` and `visualizationType` still exist on every KPI file, so the *declaration* survives while the *rendering* does not. The name MetricResult comes from the design doc.

## Domain concepts

- Layer separation (design rationale in `docs (deprecated)/kpi.md`): the KPI layer (one machine-written file per KPI over a fixed 6-domain catalogue) is the **metric layer**, subagents are **domain specialization**, the three report classes are the **delivery layer**. Reports never own KPIs; they select them.
- The same KPI appears in all report classes with different roles: evidence (Anomaly), status/evolution (Executive), answer support (Analysis).
- An anomaly is not a KPI value alone: it is value + baseline + variation + persistence + impact + segmentation.
- A KPI's outputFormat (value, timeSeries, ranking, distribution, breakdown, comparison, matrix, table) determines its presentation, and its visualizationType (line, bar, heatmap, card, …) is configured explicitly.
- The metric layer's content is produced at import time by generation; nothing else writes it, and the runtime only ever selects, parameterizes, and executes — never generates. **At present nothing executes it either**: the tool surface is deleted and must be rebuilt.

## Architecture summary

- `apps/server` (Hono + LangChain/LangGraph/deepagents): entrypoint `src/main.ts` initializes services and reads the metric layer after data init completes; HTTP routes not wired yet. It owns **composition only**.
  - `src/services/` — `ServiceContext` / `DataIntegrationFactory` singletons over data-integration; the operational import composition (`import-composition.ts`) hosts the generation hook; `TestDataImporter`.
  - `src/scripts/import-ops-data.ts` — the `db:ops:import` entry point: one process, one `ConfigLoader`, one LLM session. `src/config-path.ts` — the app's only statement of where the metric layer lives.
  - `src/infra/` — Prisma (multi-file schema incl. LangGraph checkpoint tables).
  - **Not here:** the metric layer's contract, reader or writer (`packages/config`), its generator (`packages/kpi-generator`), and any KPI-execution tool surface (deleted; to be rebuilt).
- `packages/config` — the metric layer's **contract, reader and writer**, and the only place that decides what a valid KPI file is. `ConfigLoader.get` (deterministic directory scan, zod + SQL validation, cross-file consistency, memoized) and `ConfigLoader.write` (staged-replica validation, last-wins overwrite, memo updated to match disk). Consumes nothing.
- `packages/kpi-generator` — the metric layer's **LLM half**: data context (with observed value sets), proposal prompt, read-only execution probe, targeted retry grounding, and the generation loop. Writes only through `ConfigLoader`. Consumes `config` + `data-integration` and nothing else.
- `packages/data-integration`: standalone data layer, agent-agnostic. Kernel (`DataIntegration` facade, types, ports), engines (DuckDB structured + Chroma vector + in-memory test adapters), ingestion (parser registry: CSV/Excel; document pipeline: PDF/TXT/MD → Chroma), and the lineage/checkpoint model (deterministic reference ids, lazy view reconstruction, session-scoped purge). Public surface also includes a dataset inventory (`catalog()`), a non-recording read-only query probe (`probeQuery()`), and bounded column value sets on `describe`. See its `ARCHITECTURE.md` and `docs/adr/0003`.

## Boundaries

- `packages/data-integration` knows nothing about agents, LLMs, or KPIs. It is a generic reference-based data API whose additions stay schema-generic (dataset inventory, read-only query probe, column statistics and value sets); the BI semantics live in `packages/config` and `packages/kpi-generator`.
- `packages/config` depends on **nothing** — not on the data layer, not on an LLM. `packages/kpi-generator` depends on `config` and `data-integration` only, and imports no filesystem or YAML serialiser of its own: it can only write the metric layer *through* `ConfigLoader.write`.
- KPI definitions live only in the per-file metric-layer layout under `apps/server/config/kpis/` (per-domain, per-KPI). Code reads and validates them; it never hardcodes a KPI, and there is no second config system beside it.
- The LLM never writes SQL at query time. At generation time it may propose SQL, but a proposal is executed against the real data before it can become configuration, and the acceptance bar is `rowCount > 0` — **not** semantic correctness (see *Generation acceptance bar*).
- Adding or changing a KPI is a file change within the config layout, not a code change. Generation **skips** an id the layer already holds, and `ConfigLoader.write` **overwrites** a file carrying that id; the two are consistent because the generator never proposes a clash.

## Invariants

- Every KPI's SQL is parameterized (`:param` placeholders). **Validation and safe substitution of those parameters is a deleted capability** (`ParameterSubstitution`); the invariant is currently unenforced in code and must be rebuilt with the tool surface.
- Every KPI in the layer is machine-written: proposed by an LLM, executed against the real data, and committed only if it returned rows. There is no hand-written set and no certifier.
- Visualization type comes from configuration; the system never infers or recommends one at runtime.
- Data operations return references by default; raw data is resolved only deliberately; generation access is read-only and lineage-non-recording.
- KPIs must be computable from the operational (or ingested) schema — a proposal that cannot be executed against the data is discarded, not approximated.
- A KPI belongs to exactly one subagent; the 6 domain identities are fixed and committed; reports may combine across subagents.
- `ConfigLoader.write` commits only after the **complete** post-commit layout validates on a staged replica, and is **last-wins** on collision; the memo always equals what is on disk, including after a partial commit. Every failure mode is monotone in the added direction, so a partial commit cannot produce a layout the reader rejects.
- **One `ConfigLoader` per process.** `get()` memoizes with no `reload` and no TTL, so a second instance is a second memo — divergence with no error to notice it by. No process both generates and serves.
- No automatic data import at server startup; imports are explicit (`db:ops:import`, future API endpoints), and generation hooks the import, not startup. Generation failure never fails the import.

## Conventions

- Bun workspaces + Turborepo; package deps use `workspace:*`. `@/*` is declared in `packages/data-integration/tsconfig.json` and used by **zero files** — do not read a failure as an alias problem. Every package declares `"types": ["@types/bun", "node"]` in its `tsconfig.json`; dropping that from one of them makes `Bun.*` and `bun:test` stop resolving with `TS2868`/`TS2307` errors unrelated to the change that caused them.
- Biome: tabs, width 120, double quotes, semicolons, trailing commas; `useImportType` and unused imports/variables are errors. **Enforcement is currently absent** — `biome.json` targets schema 1.9.4 against a 2.5.8 CLI, so `bun run format:check` fails before reading a file.
- Docs are English; historical design docs in `docs (deprecated)/` are Spanish.
- Tests are colocated `__tests__` dirs, run with `bun test`.

## Operational notes

See `AGENTS.md` at the repo root for commands, test quirks (which suites hang), env/infra requirements, and known-broken tooling.

## Known constraints / traps

- `docs (deprecated)/` is superseded as a living-docs location but remains the source of truth for KPI/report design rationale — do not delete it. Its `DATA_INTEGRATION_TOOLS_PLAN.md` carries a historical `src/tools/` inventory; that is a record of a plan, not a claim about the current tree.
- `data_example/` holds the operational schema (`schema.sql`) and export (`ops_db_export.xlsx`) used by `db:ops:import` (the script defaults to these paths).
- `docs/` is git-tracked as of 2026-09-08 (the bare `docs` ignore was removed intentionally).
- **`apps/server/data/bi.db` must not be opened directly to measure anything.** A read-only DuckDB open replays and checkpoints the WAL, which rewrites the main file. Copy the file and any `.wal` to `/tmp` first, and use absolute paths.
- A filter matching the wrong *subset* of a column ships silently: DuckDB does not validate enum membership on a `VARCHAR` column, so a wrong `IN` list returns a plausible row count and passes the `rowCount > 0` bar.

## Decision index

See `docs/adr/` for rationale and alternatives.
