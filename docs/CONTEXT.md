# Project Context

> Shared language and compact project knowledge for agents. Keep this document concise.

## Ubiquitous language

**KPI**:
A vetted business metric defined declaratively in its own YAML file (id, owning domain, name, description, parameterized SQL, parameters, outputFormat, visualizationType, required provenance) and owned by exactly one subagent. A KPI is never "just a number" — it resolves to a result with value/unit/period/dimensions/comparison/breakdown plus a visualization hint. KPIs are **machine-written**: an LLM proposes, the SQL is executed against the real data, and only a proposal that returns rows is committed. The layer **arrives empty** — there is no hand-written set, and producing one is a paid generation run. _Avoid_: metric (ambiguous with raw column aggregation), indicator, query.

**Subagent**:
A domain specialist that owns a set of KPIs and answers exactly one responsibility question (e.g. comercial: "how is the business behaving commercially?"). Subagents are information providers, not report types. The domain catalogue is **tracked, hand-authored YAML** committed at `data/config/kpis/domains/*.yaml` — Stage A (`generateDomains`) is only the **fallback rung** that produces a catalogue when there is none (cold start, or an operator cascade). A KPI naming a domain the catalogue does not declare is rejected at write time. _Avoid_: category, agent (ambiguous with the orchestrator).

**Report**:
A deliverable that combines KPIs from multiple subagents according to its purpose. Three classes exist: **Executive** (fixed structure, five windows: daily/weekly/monthly/quarterly/semester), **Anomaly** (fixed structure — anomaly, impact, evidence, possible cause, recommendation — triggered by a critical KPI event), and **Analysis** (fixed contract, user-defined objective, dynamic KPI selection). Delivery, since the redactor subagent: the classes are **request-driven** — the orchestrator delegates the composed task, the class procedure lives in the tracked `agents/skills/reporting/*` SKILL.md files, and the deliverable is an `.md` file written by the `write_report` tool into the conf's `reports:` directory.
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
The fixed e-commerce-style source schema (`data/import/schema.sql`, exported to `ops_db_export.xlsx`) imported into DuckDB by the server-side operational import (server composition over the package's public operations; the SQLite-dialect schema is translated, the XLSX export carries the data). Import translation strips FK constraints, so all relational knowledge must be derived from naming patterns, value-overlap evidence, and column semantics — never database FK metadata. KPI SQL runs against those durable base references.

**KPI generation**:
A **boot-time, two-rung production** of the metric layer, and the way the layer's KPIs are ever produced.
The **database is fixed**: its schema never changes and data is only ever added on top of the same
initial dataset, so a KPI that exists and works keeps working and new data never regenerates. **Rung 1**
(`generateDomains`, Stage A) is the **fallback** that produces the domain catalogue only when there is
none — the committed, hand-authored catalogue at `data/config/kpis/domains/*.yaml` makes it skip;
a cascade (`--force-domain-gen`) is the operator override that regenerates it. **Rung 2** (`generateKPIs`,
Stage B) proposes the KPIs over exactly that catalogue. Both rungs spend one shared `CallBudget`.
`rowCount > 0` on a real read-only execution probe, plus a well-formed id (a readable slug) and a declared `domain`. It is **not** semantic correctness: DuckDB does not validate enum membership on a `VARCHAR` column, so a filter naming a value the column never takes returns 5,952 of 5,972 rows with no error and passes the bar. The bar is also only as good as the **parameters** the probe binds — an earlier run bound every date to a pre-data window and rejected 16 of 21 candidates for a reason unrelated to the model, which reads as a 19% survival rate. _Avoid_: certification (deleted, and nothing certifies anything now).

**MetricResult** (design term):
The presentation structure a KPI resolves to: metric, value, unit, period, dimensions, comparison, breakdown, visualization. **It is not realized in code anywhere in this repository**: the types that implemented it (`KPIQueryResult`, `FormattedKPIResult`) and the formatter that rendered it were deleted with the tool surface. `outputFormat` and `visualizationType` still exist on every KPI file, so the *declaration* survives while the *rendering* does not. The name MetricResult comes from the design doc.

## Domain concepts

- Layer separation (design rationale in `docs (deprecated)/kpi.md`): the KPI layer (one machine-written file per KPI, over a tracked, hand-authored domain catalogue) is the **metric layer** and is written only through `ConfigLoader`; anything that would let a second writer in is a bug by construction. The catalogue's size is the operator's `conf.yaml` `count`, bounded at 9 by the shared call budget — load-bearing only where rung 1 actually runs.
- The same KPI appears in all report classes with different roles: evidence (Anomaly), status/evolution (Executive), answer support (Analysis).
- An anomaly is not a KPI value alone: it is value + baseline + variation + persistence + impact + segmentation.
- A KPI's outputFormat (value, timeSeries, ranking, distribution, breakdown, comparison, matrix, table) determines its presentation, and its visualizationType (line, bar, heatmap, card, …) is configured explicitly.
- The metric layer's content is produced **at boot** by generation; nothing else writes it, and the runtime only ever selects, parameterizes, and executes — never generates. Both the domain catalogue and the KPIs are machine-written by that one boot, so "content" is not a hand-written/`import`-time split any more.

## Architecture summary

- `apps/server` (Hono + LangChain/LangGraph/deepagents): `src/main.ts` resolves the paths, opens the data layer and calls `boot()` at module top level; `src/boot.ts` owns the order (root, publish, read, maybe generate, serve) and is where the instances are published. HTTP routes are not wired yet.
  - `src/services.ts` — the process-wide instance registry (`publish` / `getDataLayer()` / `getConfigLoader()`); `src/data-access.ts` — `openDataLayer()`; `src/import-ops.ts` — the operational import. `src/services/` is deleted.
  - `src/scripts/import-ops-data.ts` — the `db:ops:import` entry point: the operational import, one process, no LLM session (generation moved to boot). `src/resolve-paths.ts` — the app's only statement of where the layer, the database and the import inputs live.
  - `src/infra/` — Prisma (multi-file schema incl. LangGraph checkpoint tables).
  - **Not here:** the metric layer's contract, reader or writer (`packages/config`), and its generator (`packages/kpi-generator`). The KPI execution surface IS here: `src/agents/tools/` (six KPI tools + `search_company_context` + the redactor's `write_report`).
- `packages/config` — the metric layer's **contract, reader and writer**, and the only place that decides what a valid KPI file is. `ConfigLoader.get` (deterministic directory scan, zod + SQL validation, cross-file consistency, memoized), `ConfigLoader.write` (staged-replica validation, last-wins overwrite), `ConfigLoader.writeDomains` (whole-catalogue replace) and `ConfigLoader.getConf` (the root's seed, read fresh, never touching the memo) — plus the module-level `readConf(root)` export `getConf()` delegates to. The conf schema carries optional `embeddings: { provider, model }` and `reports: { path }` sections. Consumes nothing.
- `packages/kpi-generator` — the metric layer's **LLM half**: data context (with observed value sets), proposal prompt, read-only execution probe, targeted retry grounding, and the generation loop. Writes only through `ConfigLoader`. Consumes `config` + `data-integration` and nothing else.
- `packages/data-integration`: standalone data layer, agent-agnostic. Kernel (`DataIntegration` facade, types, ports), engines (DuckDB structured + Chroma vector + in-memory test adapters), ingestion (parser registry: CSV/Excel; document pipeline: PDF/TXT/MD/DOCX → Chroma), and the lineage/checkpoint model (deterministic reference ids, lazy view reconstruction, session-scoped purge). Public surface also includes a dataset inventory (`catalog()`), a non-recording read-only query probe (`probeQuery()`), and bounded column value sets on `describe`. See its `ARCHITECTURE.md` and `docs/adr/0003`.

## Boundaries

- `packages/data-integration` knows nothing about agents, LLMs, or KPIs. It is a generic reference-based data API whose additions stay schema-generic (dataset inventory, read-only query probe, column statistics and value sets); the BI semantics live in `packages/config` and `packages/kpi-generator`.
- `packages/config` depends on **nothing** — not on the data layer, not on an LLM. `packages/kpi-generator` depends on `config` and `data-integration` only, and imports no filesystem or YAML serialiser of its own: it can only write the metric layer *through* `ConfigLoader.write`.
- KPI definitions live only in the per-file metric-layer layout under `data/config/kpis/` (per-domain, per-KPI). Code reads and validates them; it never hardcodes a KPI, and there is no second config system beside it.
- The LLM never writes SQL at query time. At generation time it may propose SQL, but a proposal is executed against the real data before it can become configuration, and the acceptance bar is `rowCount > 0` — **not** semantic correctness (see *Generation acceptance bar*).
- Adding or changing a KPI is a file change within the config layout, not a code change. The generation path **clears `kpis/` and `domains/` before it runs**, so "an id the layer already holds" cannot be true of it and the skip is vacuous there; `ConfigLoader.write` is still last-wins, so a hand edit is a hand edit.

## Invariants

- Every KPI's SQL is parameterized (`:param` placeholders). **Parameter validation and safe substitution is rebuilt** (`src/agents/tools/kpi-parameters.ts`: a per-KPI zod bag, defaults after validation, enum membership), and on the `get_kpi` path injection prevention is structural: KPI parameter values reach the engine only as bound engine parameters through `bindNamedParameters` — the one named→positional binder, exported by `packages/data-integration` — never as SQL text. (On the derivation-tool path (`filter_reference` / `aggregate_reference` / `join_reference` / `sample_reference`) the values are kernel-escaped SQL literals inlined into the derived view's SQL — `formatLiteral`, escape-safe rather than bind-safe; the kernel's own component.)
- Every KPI in the layer is machine-written: proposed by an LLM, executed against the real data, and committed only if it returned rows. There is no hand-written set and no certifier.
- Visualization type comes from configuration; the system never infers or recommends one at runtime.
- Data operations return references by default; raw data is resolved only deliberately; generation access is read-only and lineage-non-recording.
- KPIs must be computable from the operational (or ingested) schema — a proposal that cannot be executed against the data is discarded, not approximated.
- A KPI belongs to exactly one subagent; the domain identities are **tracked, hand-authored YAML** committed at `data/config/kpis/domains/*.yaml` (Stage A regenerates a catalogue only on a cold start or an operator cascade), and the domain-to-subagent mapping is what makes the orchestrator's domain table and routing directory the same list; reports may combine across subagents.
- `ConfigLoader.write` commits only after the **complete** post-commit layout validates on a staged replica, and is **last-wins** on collision. Every failure mode is monotone in the added direction, so a partial commit cannot produce a layout the reader rejects.
- **One `ConfigLoader` per process — enforced by tests, not by convention.** The gate suite asserts one `new ConfigLoader` call site, one `publish` call site, that a second `publish` throws, and that the app contains no global test reset. `boot` publishes each instance as it constructs it and `getDataLayer()` / `getConfigLoader()` read it back, so every production call site shares one instance.
- The metric layer is **produced at boot by a two-rung ladder**: `main.ts` calls `boot()` at module top level. Rung 1 runs Stage A only on a cold start (the both-empty `get()` throw) or an operator cascade (`--force-domain-gen`, the pre-clear archive of both directories); the tracked catalogue makes the fallback skip. Rung 2 runs Stage B; a populated layer serves; **the trigger is the log's existence** beside an empty `kpis/` — and that state is a **hard boot failure** naming both recoveries (`--force-kpi-gen`, or `rm generated.log` after fixing the cause), not a silent serve. A Stage B failure fails the boot too; the log (`generated.log`) records the error either way, which still makes a wrong `OPENCODE_API_KEY` permanent until the named recovery. The log's contents are never parsed.

## Conventions

- Bun workspaces + Turborepo; package deps use `workspace:*`. `@/*` is declared in `packages/data-integration/tsconfig.json` and used by **zero files** — do not read a failure as an alias problem. Every package declares `"types": ["@types/bun", "node"]` in its `tsconfig.json`; dropping that from one of them makes `Bun.*` and `bun:test` stop resolving with `TS2868`/`TS2307` errors unrelated to the change that caused them.
- Biome: tabs, width 120, double quotes, semicolons, trailing commas; `useImportType` and unused imports/variables are errors. **Enforcement is currently absent** — `biome.json` targets schema 1.9.4 against a 2.5.8 CLI, so `bun run format:check` fails before reading a file.
- Docs are English; historical design docs in `docs (deprecated)/` are Spanish.
- Tests are colocated `__tests__` dirs, run with `bun test`.

## Operational notes

See `AGENTS.md` at the repo root for commands, test quirks (which suites hang), env/infra requirements, and known-broken tooling.

## Known constraints / traps

- `docs (deprecated)/` is superseded as a living-docs location but remains the source of truth for KPI/report design rationale — do not delete it. Its `DATA_INTEGRATION_TOOLS_PLAN.md` carries a historical `src/tools/` inventory; that is a record of a plan, not a claim about the current tree.
- `data/import/` holds the operator-staged operational inputs (`schema.sql`, `ops_db_export.xlsx`, `company-context/`) used by `db:ops:import` / `db:docs:import` (gitignored; the package scripts default to these paths).
- `docs/` is git-tracked as of 2026-09-08 (the bare `docs` ignore was removed intentionally).
- **`data/duckdb/bi.db` must not be opened directly to measure anything.** A read-only DuckDB open replays and checkpoints the WAL, which rewrites the main file. Copy the file and any `.wal` to `/tmp` first, and use absolute paths.
- A filter matching the wrong *subset* of a column ships silently: DuckDB does not validate enum membership on a `VARCHAR` column, so a wrong `IN` list returns a plausible row count and passes the `rowCount > 0` bar.

## Decision index

See `docs/adr/` for rationale and alternatives.
