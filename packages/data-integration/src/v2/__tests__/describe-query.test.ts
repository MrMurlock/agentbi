import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { MemoryStructuredStore } from "../engines/memory/structured-store";
import { OperationError, UnknownReferenceError } from "../kernel/errors";

let dir: string;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeRealFacade(): DataIntegration {
	dir = mkdtempSync(join(tmpdir(), "di-query-"));
	return new DataIntegration({ config: { structured: { databasePath: join(dir, "query.db") } } });
}

const ORDERS_CSV = `order_id,region,amount,discounted
1,south,100.5,true
2,south,200,false
3,north,50.25,true
4,north,300,false
5,east,80.75,false
6,west,,true
`;

describe("describe: per-field statistics (real DuckDB)", () => {
	test("numeric fields get full statistics; empty values count as nulls", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const description = await data.describe("orders", { fields: ["amount"] });
			const amount = description.statistics.amount;
			expect(amount.count).toBe(6);
			expect(amount.nullCount).toBe(1);
			expect(amount.uniqueCount).toBe(5);
			expect(amount.min).toBe(50.25);
			expect(amount.max).toBe(300);
			expect(amount.mean).toBeCloseTo((100.5 + 200 + 50.25 + 300 + 80.75) / 5, 5);
			expect(amount.median).toBe(100.5);
			expect(typeof amount.stddev).toBe("number");
		} finally {
			await data.close();
		}
	});

	test("varchar fields get counts, unique and lexicographic min/max, no mean", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const description = await data.describe("orders", { fields: ["region"] });
			const region = description.statistics.region;
			expect(region.count).toBe(6);
			expect(region.nullCount).toBe(0);
			expect(region.uniqueCount).toBe(4);
			expect(region.min).toBe("east");
			expect(region.max).toBe("west");
			expect(region.mean).toBeUndefined();
			expect(region.median).toBeUndefined();
			expect(region.stddev).toBeUndefined();
		} finally {
			await data.close();
		}
	});

	test("describe without fields covers the whole schema", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const full = await data.describe("orders");
			expect(Object.keys(full.statistics).sort()).toEqual(["amount", "discounted", "order_id", "region"]);
			expect(full.reference.id).toBe("orders");
		} finally {
			await data.close();
		}
	});

	test("unknown describe fields rejected before any SQL executes", async () => {
		const dirTmp = mkdtempSync(join(tmpdir(), "di-desc-fake-"));
		try {
			const store = new MemoryStructuredStore();
			const { MemoryLineageStore } = await import("../engines/memory/lineage-store");
			const data = new DataIntegration({ engines: { structured: store, lineageStore: new MemoryLineageStore() } });
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			store.clearCannedResults();

			await expect(data.describe("orders", { fields: ["nope"] })).rejects.toBeInstanceOf(OperationError);
			expect(store.statements).toEqual([]);
			await data.close();
		} finally {
			rmSync(dirTmp, { recursive: true, force: true });
		}
	});
});

describe("describe: query-derived references carry real type strings (regression)", () => {
	test("query-derived schema reports canonical DuckDB type strings, never '[object Object]'", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const kpi = await data.query("orders", 'SELECT region, SUM(amount) AS total FROM "orders" GROUP BY region', []);
			const types = Object.fromEntries(kpi.schema.map((column) => [column.name, column.type]));
			expect(types.region).toBe("VARCHAR");
			expect(types.total).toMatch(/^(DOUBLE|FLOAT|REAL|DECIMAL)/i);
			for (const column of kpi.schema) {
				expect(column.type.length).toBeGreaterThan(0);
				expect(column.type.includes("object Object")).toBe(false);
			}
		} finally {
			await data.close();
		}
	});

	test("describe on a query-derived reference produces numeric statistics (mean/median/stddev)", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const kpi = await data.query("orders", 'SELECT region, SUM(amount) AS total FROM "orders" GROUP BY region', []);
			const description = await data.describe(kpi);
			const total = description.statistics.total;
			expect(total.mean).toBeDefined();
			expect(total.median).toBeDefined();
			expect(typeof total.stddev).toBe("number");
		} finally {
			await data.close();
		}
	});
});

describe("query: user-defined parameterized SQL (real DuckDB)", () => {
	test("executes KPI-style SQL, returns derived reference, reads via bound execution", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const kpi = await data.query(
				"orders",
				'SELECT region, SUM(amount) AS total FROM "orders" WHERE amount > ? GROUP BY region',
				[80],
				{ session: "s1" },
			);
			expect(kpi.kind).toBe("derived");
			expect(kpi.rowCount).toBe(3);
			expect(kpi.schema.map((column) => column.name)).toEqual(["region", "total"]);
			expect(kpi.provenance).toBeUndefined();

			const result = await data.read(kpi);
			expect(result.rowCount).toBe(3);
			const totals = Object.fromEntries(result.rows.map((row) => [row.region, row.total]));
			expect(totals.south).toBe(300.5);
			expect(totals.north).toBe(300);
			expect(totals.east).toBe(80.75);

			// identical derivation collapses
			const again = await data.query(
				"orders",
				'SELECT region, SUM(amount) AS total FROM "orders" WHERE amount > ? GROUP BY region',
				[80],
			);
			expect(again.id).toBe(kpi.id);
		} finally {
			await data.close();
		}
	});

	test("read honors limit/offset with bound parameters on query-derived references", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const kpi = await data.query(
				"orders",
				'SELECT region, COUNT(*) AS n FROM "orders" GROUP BY region',
				[],
			);
			const page = await data.read(kpi, { limit: 2, offset: 1 });
			expect(page.rows).toHaveLength(2);
			expect(page.rowCount).toBe(4);
		} finally {
			await data.close();
		}
	});

	test("typed operations compose over query-derived references (view materialization)", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const kpi = await data.query(
				"orders",
				'SELECT region, SUM(amount) AS total FROM "orders" WHERE discounted = ? GROUP BY region',
				[true],
			);
			const bigOnly = await data.filter(kpi, [{ field: "total", operator: "gt", value: 90 }]);
			const rows = (await data.read(bigOnly)).rows;
			// discounted=true rows: south 100.5, north 50.25, west NULL -> totals: south 100.5, north 50.25, west NULL
			expect(rows.map((row) => row.region).sort()).toEqual(["south"]);
			expect(rows[0]?.total).toBe(100.5);
		} finally {
			await data.close();
		}
	});

	test("invalid SQL fails with the engine cause and records no lineage node", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			await expect(
				data.query("orders", "SELECT nope FROM \"orders\"", []),
			).rejects.toBeInstanceOf(OperationError);
			const dependents = await (data as unknown as { lineage: { dependents: (id: string) => Promise<unknown[]> } })[
				"lineage"
			].dependents("orders");
			expect(dependents).toEqual([]);
		} finally {
			await data.close();
		}
	});

	test("fake-adapter observation: query executions bind parameters, never interpolate", async () => {
		const dirTmp = mkdtempSync(join(tmpdir(), "di-query-fake-"));
		try {
			const store = new MemoryStructuredStore();
			const { MemoryLineageStore } = await import("../engines/memory/lineage-store");
			const data = new DataIntegration({ engines: { structured: store, lineageStore: new MemoryLineageStore() } });
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			store.clearCannedResults();
			store.enqueueCannedSchema((sql) => sql.includes("__di_q"), [{ name: "region", type: "VARCHAR" }]);
			store.enqueueCannedResult((sql) => sql.includes("__di_count"), [{ n: 3 }]);
			store.enqueueCannedResult((sql) => sql.includes("__di_read"), [{ region: "south", total: 300.5 }]);

			const kpi = await data.query(
				"orders",
				'SELECT region, SUM(amount) AS total FROM "orders" WHERE region = ? GROUP BY region',
				["south'; DROP TABLE orders; --"],
			);
			expect(kpi.rowCount).toBe(3);
			await data.read(kpi);

			for (const statement of store.statements) {
				expect(statement.sql.includes("DROP TABLE")).toBe(false);
				if (statement.parameters.length > 0) {
					expect(statement.parameters[0]).toBe("south'; DROP TABLE orders; --");
				}
			}
			const count = store.statements.find((statement) => statement.sql.includes("__di_count"));
			expect(count?.parameters).toEqual(["south'; DROP TABLE orders; --"]);
			await data.close();
		} finally {
			rmSync(dirTmp, { recursive: true, force: true });
		}
	});

	test("root query (no parent) creates a lineage root with origin tag and reads back", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const kpi = await data.query(
				undefined,
				'SELECT region, SUM(amount) AS total FROM "orders" WHERE amount > ? GROUP BY region',
				[80],
				{ tag: "comercial", session: "chat-1" },
			);
			expect(kpi.kind).toBe("derived");
			expect(kpi.provenance).toBe("comercial");
			expect(kpi.session).toBe("chat-1");

			const result = await data.read(kpi, { limit: 2 });
			expect(result.rows).toHaveLength(2);
			expect(result.rowCount).toBe(3);
		} finally {
			await data.close();
		}
	});

	test("a '?' inside a SQL comment is not a placeholder when materializing as a parent", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const kpi = await data.query(
				"orders",
				"SELECT order_id -- total? subtotal? just an id\nFROM \"orders\" WHERE amount > ?",
				[90],
			);
			// materialize as a typed-op parent: the comment must survive inlining untouched
			const filtered = await data.filter(kpi, [{ field: "order_id", operator: "gt", value: 0 }]);
			const rows = await data.read(filtered);
			expect(rows.rowCount).toBe(3); // orders 1, 2, 4 exceed 90
		} finally {
			await data.close();
		}
	});

	test("empty SQL is rejected; unknown reference rejected", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			await expect(data.query("orders", "   ", [])).rejects.toBeInstanceOf(OperationError);
			await expect(data.query("ref_missing", "SELECT 1", [])).rejects.toBeInstanceOf(UnknownReferenceError);
		} finally {
			await data.close();
		}
	});
});
