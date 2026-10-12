# Examples

All examples use the public facade. Type-check them against the package exports.

## 1. Ingest CSV/Excel and read

```typescript
const data = new DataIntegration();
await data.initialize();

const orders = await data.ingest(
	{ type: "csv", path: "./data/orders.csv" },
	{ id: "orders", tag: "comercial" },
);
// orders: { id: "orders", kind: "base", schema, rowCount, provenance, createdAt }

const sheet = await data.ingest(
	{ type: "xlsx", path: "./data/ops.xlsx", sheet: "Order Items" },
	{ id: "order_items" },
); // default table name includes the sheet, so multi-sheet workbooks never collide

const page = await data.read("orders", { limit: 20, offset: 40 });
// { rows, schema, rowCount }
```

## 2. Typed operations compose (all lineage-recorded)

```typescript
const highValue = await data.filter(orders, [
	{ field: "amount", operator: "gte", value: 100 },
	{ field: "region", operator: "eq", value: "south", logicalOperator: "or" },
]);
const byRegion = await data.aggregate(highValue, {
	groupBy: ["region"],
	aggregations: { total: { fn: "sum", field: "amount" }, n: { fn: "count", field: "order_id" } },
	orderBy: [{ field: "total", direction: "desc" }],
	limit: 10,
});
const joined = await data.join(byRegion, targets, {
	joinType: "inner",
	on: [{ leftField: "region", rightField: "region" }],
});
const sample = await data.sample(joined, { size: 100, method: "random", seed: 42 });
const stats = await data.describe(byRegion, { fields: ["total", "n"] });
```

## 3. KPI-style parameterized SQL

```typescript
// Root query (no parent) — the origin of a provenance chain
const kpi = await data.query(
	undefined,
	'SELECT region, SUM(amount) AS total FROM "orders" WHERE created_at > ? GROUP BY region',
	["2026-01-01"],
	{ tag: "comercial", session: "chat-42" },
);

// Reads execute the SQL with bound parameters — no view needed
const { rows } = await data.read(kpi, { limit: 5 });

// KPI results are first-class references: filter a KPI result
const bigOnly = await data.filter(kpi, [{ field: "total", operator: "gt", value: 1000 }]);
```

## 4. Dataset checkpoints across restarts

```typescript
// Session 1: create lineage, process ends
const top = await data.aggregate(/* ... */);
// store top.id somewhere (chat message, checkpoint metadata)

// Session 2 (after a restart):
const data2 = new DataIntegration();
await data2.initialize();
const restored = await data2.resolve(top.id); // rebuilds views from lineage
const { rows } = await data2.read(restored);  // identical data
```

## 5. Session-scoped retention

```typescript
// Uploads for a single conversation can be ephemeral
const upload = await data.ingest(
	{ type: "csv", path: "/tmp/adhoc.csv" },
	{ id: "adhoc_1", session: "chat-42", ephemeral: true },
);

// Deleting the chat session deletes its references (guarded)
const report = await data.purge({ session: "chat-42" });
// report: { deleted: [...], droppedBases: [...], kept: [{ id, reason }] }
// - durable bases are never touched ("durable base")
// - nodes other sessions depend on are kept ("external dependents: ...")
```

## 6. Documents and semantic search

```typescript
const refs = await data.ingestDocuments(
	{ type: "pdf", path: "./reports/q3.pdf" },
	{ collection: "reports", chunkSize: 800, chunkOverlap: 150 },
);
const hits = await data.search("reports", "quarterly revenue", { nResults: 5 });
// An unknown collection REJECTS instead of being silently created:
//   await data.search("absent", …)  →  OperationError: Unknown collection "absent"
// Re-ingesting one source removes that source's earlier chunks first.
// Each file becomes its own replace identity:
await data.ingestDocuments({ type: "pdf", path: "./reports/q3.pdf" }, { collection: "reports", replaceSource: true });
```

## 7. Injecting engines for testing (no infra)

```typescript
import { DataIntegration } from "data-integration";
import { MemoryVectorStore, MemoryStructuredStore } from "data-integration/src/v2/engines/memory";

const data = new DataIntegration({
	engines: { vector: new MemoryVectorStore(), structured: new MemoryStructuredStore() },
});
```

## 8. Explicit schema script + ingest (operational import pattern)

```typescript
await data.executeScript(schemaSql); // DDL for the operational schema
for (const sheet of sheetNames) {
	await data.ingest(
		{ type: "xlsx", path: exportPath, sheet },
		{ id: sheet.toLowerCase(), targetTable: sheet.toLowerCase() },
	); // re-running overwrites id-stably
}
```
