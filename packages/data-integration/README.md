# data-integration

A standalone, agent-agnostic data layer built around **dataset checkpoints**: every
operation returns a lightweight reference, every derived reference is a recorded
operation that can be deterministically reconstructed after a restart, and ingested
base data persists immutably in the DuckDB database file.

- **Structured data** (DuckDB): ingest CSV/Excel, filter/aggregate/join/sample,
  describe, run parameterized SQL, read small results in one call.
- **Documents** (Chroma): ingest PDF/TXT/MD/DOCX as embedded chunks, semantic search.
- **Deterministic references**: derived ids are content hashes — the same derivation
  always collapses onto the same reference, and ids cited in old conversations
  resolve to the same dataset after a restart.
- **No data duplication**: derived results are never stored — only their lineage
  (one SQL statement per node).
- **Inventory & probe** (`catalog()`, `probeQuery()`): list the durable base datasets
  and run read-only, non-recording `SELECT` probes (output schema + row count + optional
  sample rows). Schema-generic surface for callers that inspect what was imported.

See `ARCHITECTURE.md` for the design and `EXAMPLES.md` for runnable flows. The
package knows nothing about agents, LLMs, or KPIs (see `docs/CONTEXT.md` boundaries).

## Quickstart

```typescript
import { DataIntegration } from "data-integration";

const data = new DataIntegration(); // engines from env (DUCKDB_PATH, CHROMA_*)

await data.initialize();

// Ingest — the caller names the base dataset; durable by default
const orders = await data.ingest({ type: "csv", path: "./orders.csv" }, {
	id: "orders",
	tag: "comercial",      // provenance: which subagent produced this data
});

// Operate — typed operations return derived references (lineage-recorded)
const filtered = await data.filter(orders, [
	{ field: "amount", operator: "gt", value: 100 },
]);
const byRegion = await data.aggregate(filtered, {
	groupBy: ["region"],
	aggregations: { total: { fn: "sum", field: "amount" }, n: { fn: "count", field: "order_id" } },
});

// Read — rows + schema + rowCount in one call (raw data is deliberate)
const { rows, schema, rowCount } = await data.read(byRegion, { limit: 50 });

// User-defined SQL — parameterized, scoped to a reference (KPI-style)
const kpi = await data.query(undefined,
	'SELECT region, AVG(amount) AS avg_amount FROM "orders" WHERE amount > ? GROUP BY region',
	[80],
	{ tag: "comercial", session: "chat-1" },
);

// Inventory & probe — read-only and non-recording (creates no lineage nodes)
const bases = await data.catalog(); // durable base references + schema + rowCount
const probe = await data.probeQuery(
	'SELECT region, SUM(amount) AS total FROM "orders" WHERE amount > :floor GROUP BY region',
	{ floor: 80 },
	{ limit: 5 },
); // -> { schema, rowCount, sample }

// Documents
await data.ingestDocuments({ type: "pdf", path: "./report.pdf" }, { collection: "reports" });
const hits = await data.search("reports", "quarterly revenue", { nResults: 5 });
// an unknown collection REJECTS (`OperationError: Unknown collection "…"`) —
// it is never silently created by a search
// re-ingest one source cleanly: replaceSource removes that source's chunks first
await data.ingestDocuments({ type: "pdf", path: "./report.pdf" }, { collection: "reports", replaceSource: true });

// Restart-proof references: an id from a previous run resolves again
const restored = await data.resolve(byRegion.id); // rebuilds views from lineage

// Housekeeping: explicit, criteria-based purge
await data.purge({ session: "chat-1" }); // deletes that session's derivations
await data.purge({ all: true });         // full reset

await data.close();
```

## Configuration

Defaults <- environment variables <- explicit overrides (validated with zod at
construction). Environment keys: `DUCKDB_PATH` (default `./data/bi.db`),
`DUCKDB_READONLY`, `DUCKDB_MEMORY_LIMIT`, `DUCKDB_THREADS` (4), `CHROMA_HOST`
(localhost), `CHROMA_PORT` (8000), `CHROMA_TLS` (false), `INGESTION_CHUNK_SIZE`
(1000), `INGESTION_CHUNK_OVERLAP` (200), `INGESTION_BATCH_SIZE` (100),
`INGESTION_VALIDATE_SCHEMA` (true).

Engines and the lineage store are injectable via `engines` options for testing
(in-memory adapters ship with the package; kernel tests run without docker).

## Testing

```bash
bun test            # kernel + parser suites + the Chroma integration file (it
                    # probes the heartbeat first and describe.skip-s everything
                    # when Chroma is down) — no docker needed either way
bun run check-types # strict TypeScript (strict + noUncheckedIndexedAccess)
```
