# ADR-0001: Reference-based data layer in a standalone package (DuckDB + ChromaDB)

- Status: Accepted — amended by ADR-0003 (derived references are lineage-backed dataset checkpoints; provenance redefined as an origin tag; `operationId` removed)
- Date: 2026-09-08

## Context

AgentBI's agent must answer BI questions over an operational dataset and support semantic search over documents. An LLM writing SQL directly against the operational database is unreliable, unsafe, and saturates agent context with raw rows. The data access layer needed to be testable independently of any agent framework and to keep raw data out of LLM context.

## Decision

Isolate all data access in `packages/data-integration`, a standalone package with no agent/LLM dependencies:

- **DuckDB** (embedded, columnar) for structured data: operational DB import (from `schema.sql` + XLSX export), querying, filtering, aggregation, joins, sampling.
- **ChromaDB** for unstructured documents: chunking, embedding, semantic search.
- **Reference-first API**: operations return `DatasetReference` / `DocumentReference` handles to materialized data (internal temp tables / collections), never raw rows by default.
- **Caller-owned semantics**: `agentId` / `operationId` are provided by the caller; UUIDs and temp-table names are internal.
- **No query reconstruction**: references point to materialized data, not stored queries.

## Alternatives considered

### LLM-generated SQL against the operational Postgres

Rejected: unsafe (injection, arbitrary reads), non-reproducible, floods agent context, and hard to evaluate in a thesis setting.

### Data access code inside apps/server

Rejected: couples BI semantics with storage concerns and makes the data layer untestable without the agent stack.

### API returning raw data

Rejected: any multi-row result would be poured into LLM context; references keep context bounded and let callers resolve data deliberately.

## Rationale

The reference-based package was built and documented first (`packages/data-integration/ARCHITECTURE.md`), and the server consumes it through `openDataLayer()` and the instance registry in `src/services.ts` — *superseding* the `ServiceContext` singleton this line originally named, which ADR-0005's boot path replaced. Keeping it framework-free lets it be unit-tested without Chroma/LLM infrastructure and reused by scripts (`db:ops:import`).

## Consequences

### Positive

- Agent context stays bounded; answers are grounded in materialized data.
- Data layer is independently testable and reusable (scripts, tests).
- Clear seam for the KPI tooling: tools operate on references + config, never on raw connections.

### Negative / trade-offs

- Indirection cost: callers must resolve references to inspect data.
- Two storage engines (DuckDB file + Chroma service) to initialize and health-check; Chroma must be running for anything that initializes the service.
- `DUCKDB_PATH` is cwd-relative, so scripts must run from a consistent directory. *Mitigated by
  ADR-0005: `resolvePaths()` resolves the path explicitly and it is passed into `DataIntegration` as
  `structured.databasePath`, so it no longer depends on the cwd the process happened to start in.*

## Related

- `packages/data-integration/ARCHITECTURE.md` (full design)
- ADR-0002 (configuration-driven KPI layer)
