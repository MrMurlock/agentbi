# Architecture

> Terminology follows the design vocabulary: **module** (interface + implementation),
> **seam** (where an interface lives), **port** (a seam), **adapter** (a concrete
> implementation at a port). Decisions live in `docs/adr/0003-dataset-checkpoints-lineage.md`
> (amending ADR-0001); the implementation contract is `docs/specs/data-integration-kernel-rewrite.md`.

## One package, internal kernel/engines split

```
src/
├── index.ts        # public barrel (facade, config, types, errors, adapters)
└── v2/
    ├── kernel/     # THE external seam: facade + types + ports + SQL safety
    ├── engines/    # adapters: duckdb/, chroma/, memory/ (test fakes)
    ├── ingestion/  # parser registry (csv, xlsx) + document pipeline (pdf/txt/md/docx)
    ├── config/     # zod-validated config (defaults <- env <- overrides)
    └── testing/    # shared per-port contract suites
```

Engine adapters are reachable via subpath exports (`data-integration/src/v2/engines/...`);
the root barrel is facade-centric. A public-surface test locks the barrel contents.

## The facade (external seam)

`DataIntegration` is flat and small: `initialize`, `ingest`, `ingestDocuments`,
`filter`, `aggregate`, `join`, `sample`, `describe`, `catalog`, `probeQuery`,
`query`, `read`, `resolve`, `executeScript`, `purge`, `healthCheck`, `close`,
`search` (document search). Everything
else (types, config, ports, adapters) is public only as far as injection and error
handling require. Internal SQL builders and id helpers do not leak.

## Inventory and non-recording probe

Two schema-generic additions keep discovery callers from composing information-schema
SQL and from polluting lineage:

- **`catalog(): Promise<CatalogEntry[]>`** — the durable, non-ephemeral base references
  (`CatalogEntry = { id, schema, rowCount, provenance }`), read from the lineage store;
  derived nodes and ephemeral bases are excluded. This is the observation input for the
  server's discovery pipeline.
- **`probeQuery(sql, parameters?, options?): Promise<ProbeResult>`** — a read-only probe
  of arbitrary `SELECT` SQL with bound named parameters. It returns the output schema, a
  `COUNT`-wrapped row count, and (when `options.limit` is set) sample rows; it rejects
  non-`SELECT` statements, creates no view or derived reference, and records nothing in
  lineage, so a probe can never produce a reference the agent tooling would later cite.
  `ProbeOptions = { limit?: number }`, `ProbeResult = { schema, rowCount, sample? }`.

Both methods are exposed on the public facade and implemented against the DuckDB engine
and the memory test engines.

## Dataset checkpoints (lineage model)

- **Base references** (`ingest`): caller-named (`id` required), stored as real
  tables in the DuckDB database file, durable by default, immutable under derived
  operations. Re-ingesting with the same id **overwrites** the table and keeps the
  reference id stable (ids identify operations, not data snapshots).
- **Derived references** (typed ops, user SQL): never store data. A lineage node is
  recorded — `{ id, parents, operation, provenance, session, createdAt, schema,
  rowCount }` — and the relation is materialized as a session temp view.
- **Deterministic ids**: a derived reference's id is
  `hash(parents in order, canonical operation)`. Identical derivations collapse
  onto the existing reference; ids are stable across replays.
- **Resolution**: `resolve(id | ref)` (and any read/operation touching an
  unmaterialized derived reference) walks the lineage recursively — one deterministic
  SQL statement per node over already-resolvable parents — and recreates the temp
  view. After a process restart, references cited in old conversations work again.
- **Provenance & sessions**: an optional origin tag (e.g. a subagent id) is recorded
  at ingest or root-query time and inherited by derived references. An optional
  session key is recorded per node (the performing context, not inherited) and
  indexed for session-scoped purge.

## Ports and adapters

| Port | Default adapter | Test adapter |
|---|---|---|
| `StructuredStore` | DuckDB (single persistent connection, bulk inserts, parameterized introspection) | in-memory fake with SQL recording |
| `VectorStore` | Chroma (`upsert` + `deleteDocuments` (delete-by-where, used by `replaceSource`), custom-or-default embedding function) | in-memory fake with deterministic scoring |
| `LineageStore` | metadata tables inside the DuckDB file (one durable artifact) | in-memory map |

Every adapter must pass the shared contract suite for its port (`v2/testing/`) —
that is what makes the seams real (two real adapters each) and the kernel testable
without docker. The default vector engine is **lazy**: it is created and initialized
on first document use, so structured-only consumers never require Chroma; the server
opts into eager mode via `strictEngines`.

## SQL safety posture

- Field names: validated against the reference's schema, then quoted identifiers.
- Values in **direct executions** (reads, user SQL): bound parameters.
- Values in **materialized view definitions**: canonically escaped literals — view
  definitions cannot hold parameter placeholders; the escaping makes them
  injection-safe by construction (spec FR-10, amended).
- Pagination and sampling quantities: validated integers.
- User-defined SQL (`query`) is a designed escape hatch (ADR-0002's KPI SQL): the
  package does not sandbox it — validation belongs to the server's KPI layer.

## Determinism guarantees

- Same derivation → same id → one lineage node.
- Sampling uses deterministic pseudo-random ordering (`hash()` over a stable column
  plus optional seed) — repeated reads of the same reference return the same rows,
  even after reconstruction.
- Reconstruction uses the same builders as creation, so a rebuilt view is the view.

## Retention

Nothing evicts automatically. `purge` requires explicit criteria:

- `{ session }` — deletes the session's derivations under a dependency guard
  (nodes other sessions still depend on are kept and reported); drops only bases
  explicitly marked `ephemeral` at ingest time, tables included; never touches
  durable bases.
- `{ olderThan }` / `{ all: true }` — global cleanup; dependents of removed bases
  remain recorded and become unresolvable with an error naming the missing parent.

## Errors

Categorized with the cause preserved: `InitializationError`, `IngestionError`,
`OperationError`, `ResolutionError` (→ `UnknownReferenceError`,
`MissingDependencyError`), `ResourceError` — all extending `DataIntegrationError`.

## Testing approach

Kernel tests run through the facade against in-memory adapters (vector, lineage)
and DuckDB in-memory or temp-file engines — no docker. The checkpoint cycle tests
(close → reopen → resolve → read) use a real database file, which needs no external
service. Engine adapters additionally pass the shared contract suites; the Chroma
round-trip is opt-in (asserted during integration verification with infra up).
