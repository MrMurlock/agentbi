import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { OperationError } from "../kernel/errors";
import { MemoryLineageStore } from "../engines/memory/lineage-store";
import { MemoryStructuredStore } from "../engines/memory/structured-store";

const PRODUCTS_CSV = `id,product,price
1,widget,9.99
2,gadget,24.5
3,gizmo,7.25
`;

const REGIONS_CSV = `code,label
south,South
north,North
`;

const ORDERS_CSV = `order_id,region,amount
1,south,100.5
2,south,200
3,north,50.25
4,north,300
5,east,80.75
6,west,
`;

let dir: string;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeRealFacade(): DataIntegration {
	dir = mkdtempSync(join(tmpdir(), "di-catalog-probe-"));
	return new DataIntegration({ config: { structured: { databasePath: join(dir, "catalog.db") } } });
}

interface LineageProbe {
	listAll(): Promise<unknown[]>;
}
const lineageOf = (data: DataIntegration): LineageProbe =>
	(data as unknown as { lineage: LineageProbe }).lineage;

describe("catalog: durable base inventory", () => {
	test("lists ingested bases with live schema, row count and provenance", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: PRODUCTS_CSV }, { id: "products", tag: "inventario" });
			await data.ingest({ type: "csv", content: REGIONS_CSV }, { id: "regions" });

			const catalog = await data.catalog();
			expect(catalog).toHaveLength(2);

			const products = catalog.find((entry) => entry.id === "products");
			expect(products).toBeDefined();
			expect(products?.rowCount).toBe(3);
			expect(products?.provenance).toBe("inventario");
			expect(products?.schema).toEqual([
				{ name: "id", type: "BIGINT" },
				{ name: "product", type: "VARCHAR" },
				{ name: "price", type: "DOUBLE" },
			]);

			const regions = catalog.find((entry) => entry.id === "regions");
			expect(regions?.rowCount).toBe(2);
			expect(regions?.provenance).toBeNull();
		} finally {
			await data.close();
		}
	});

	test("excludes derived references and ephemeral bases", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			await data.query("orders", 'SELECT region, SUM(amount) AS total FROM "orders" GROUP BY region');
			await data.ingest({ type: "csv", content: REGIONS_CSV }, { id: "scratch", ephemeral: true });

			const catalog = await data.catalog();
			expect(catalog.map((entry) => entry.id)).toEqual(["orders"]);
		} finally {
			await data.close();
		}
	});
});

describe("probeQuery: read-only, non-recording probe (real DuckDB)", () => {
	test("returns output schema, count and bounded sample for a parameterized SELECT", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const result = await data.probeQuery(
				'SELECT region, SUM(amount) AS total FROM "orders" WHERE amount > :min GROUP BY region ORDER BY region',
				{ min: 80 },
				{ limit: 2 },
			);

			expect(result.schema.map((column) => column.name)).toEqual(["region", "total"]);
			// The COUNT wrap counts the query's output rows (3 region groups), not source rows.
			expect(result.rowCount).toBe(3);
			expect(result.sample).toHaveLength(2);
			expect(result.sample?.[0]?.region).toBe("east");
		} finally {
			await data.close();
		}
	});

	test("records nothing in lineage and creates no derived reference", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const before = (await lineageOf(data).listAll()).length;

			await data.probeQuery('SELECT * FROM "orders" WHERE region = :region', { region: "south" });

			expect((await lineageOf(data).listAll()).length).toBe(before);
			expect(await data.catalog()).toHaveLength(1);
		} finally {
			await data.close();
		}
	});

	test("probes CTE (WITH) statements, as used by configured KPI SQL", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const result = await data.probeQuery(
				'WITH totals AS (SELECT region, SUM(amount) AS total FROM "orders" GROUP BY region) SELECT region, total FROM totals WHERE total > :min',
				{ min: 100 },
			);
			expect(result.schema.map((column) => column.name)).toEqual(["region", "total"]);
			expect(result.rowCount).toBe(2); // south 300.5, north 350.25
		} finally {
			await data.close();
		}
	});

	test("optionally omits sample rows when no limit is given", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const result = await data.probeQuery('SELECT * FROM "orders"');
			expect(result.rowCount).toBe(6);
			expect(result.sample).toBeUndefined();
		} finally {
			await data.close();
		}
	});

	test("binds a malicious parameter value without altering SQL semantics", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const malicious = "south'; DROP TABLE orders; --";
			const result = await data.probeQuery('SELECT * FROM "orders" WHERE region = :region', {
				region: malicious,
			});
			expect(result.rowCount).toBe(0);
			// The base table survives; the value was bound, not interpolated.
			expect(await data.catalog()).toHaveLength(1);
			expect((await data.read("orders")).rowCount).toBe(6);
		} finally {
			await data.close();
		}
	});

	test("leaves :: casts and semicolons inside string literals untouched", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const cast = await data.probeQuery('SELECT \'1\'::INTEGER AS n FROM "orders"');
			expect(cast.rowCount).toBe(6);
			const literal = await data.probeQuery(`SELECT * FROM "orders" WHERE region = 'a;b'`);
			expect(literal.rowCount).toBe(0);
		} finally {
			await data.close();
		}
	});

	test("rejects a negative sample limit before executing anything", async () => {
		const data = makeRealFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			await expect(data.probeQuery('SELECT * FROM "orders"', {}, { limit: -1 })).rejects.toBeInstanceOf(
				OperationError,
			);
		} finally {
			await data.close();
		}
	});
});

describe("probeQuery: guards and parameter binding (memory engine)", () => {
	function makeMemoryFacade(): { data: DataIntegration; store: MemoryStructuredStore; lineage: MemoryLineageStore } {
		const store = new MemoryStructuredStore();
		const lineage = new MemoryLineageStore();
		const data = new DataIntegration({ engines: { structured: store, lineageStore: lineage } });
		return { data, store, lineage };
	}

	test("rejects INSERT/UPDATE/DELETE/DDL and empty SQL without touching the engine", async () => {
		const { data, store } = makeMemoryFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			store.clearCannedResults();
			store.statements.length = 0;

			const rejected = [
				"",
				"   ",
				"INSERT INTO orders VALUES (1)",
				"UPDATE orders SET amount = 0",
				"DELETE FROM orders",
				"CREATE TABLE evil (a INTEGER)",
				"DROP TABLE orders",
				"ALTER TABLE orders ADD COLUMN x INTEGER",
				'SELECT 1; DROP TABLE orders',
			];
			for (const sql of rejected) {
				await expect(data.probeQuery(sql)).rejects.toBeInstanceOf(OperationError);
			}
			expect(store.statements).toEqual([]);
		} finally {
			await data.close();
		}
	});

	test("binds named parameters positionally and records nothing in lineage", async () => {
		const { data, store, lineage } = makeMemoryFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			store.clearCannedResults();
			store.statements.length = 0;
			store.enqueueCannedSchema((sql) => sql.includes("WHERE region = ?"), [
				{ name: "region", type: "VARCHAR" },
				{ name: "amount", type: "DOUBLE" },
			]);
			store.enqueueCannedResult((sql) => sql.includes("__di_probe_count"), [{ n: 2 }]);
			store.enqueueCannedResult((sql) => sql.includes("__di_probe_sample"), [{ region: "south", amount: 100.5 }]);

			const result = await data.probeQuery(
				'SELECT region, amount FROM "orders" WHERE region = :region',
				{ region: "south" },
				{ limit: 1 },
			);

			expect(result.schema.map((column) => column.name)).toEqual(["region", "amount"]);
			expect(result.rowCount).toBe(2);
			expect(result.sample).toEqual([{ region: "south", amount: 100.5 }]);

			const describe = store.statements.find((statement) => statement.sql.includes("WHERE region = ?"));
			expect(describe?.parameters).toEqual(["south"]);
			expect(describe?.sql.includes(":region")).toBe(false);

			const count = store.statements.find((statement) => statement.sql.includes("__di_probe_count"));
			expect(count?.parameters).toEqual(["south"]);

			const sample = store.statements.find((statement) => statement.sql.includes("__di_probe_sample"));
			expect(sample?.parameters).toEqual(["south", 1]);

			// No view is created; only the ingested base node exists (no lineage writes).
			for (const statement of store.statements) {
				expect(statement.sql.includes("VIEW")).toBe(false);
			}
			expect((await lineage.listAll()).map((node) => node.id)).toEqual(["orders"]);
		} finally {
			await data.close();
		}
	});

	test("a malicious parameter value is bound, never interpolated", async () => {
		const { data, store } = makeMemoryFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			store.clearCannedResults();
			store.statements.length = 0;
			store.enqueueCannedSchema((sql) => sql.includes("WHERE region = ?"), [{ name: "region", type: "VARCHAR" }]);
			store.enqueueCannedResult((sql) => sql.includes("__di_probe_count"), [{ n: 0 }]);

			const malicious = "south'; DROP TABLE orders; --";
			const result = await data.probeQuery('SELECT region FROM "orders" WHERE region = :region', {
				region: malicious,
			});
			expect(result.rowCount).toBe(0);

			const count = store.statements.find((statement) => statement.sql.includes("__di_probe_count"));
			expect(count?.parameters).toEqual([malicious]);
			for (const statement of store.statements) {
				expect(statement.sql.includes("DROP TABLE")).toBe(false);
			}
		} finally {
			await data.close();
		}
	});

	test("missing parameter values fail before any statement executes", async () => {
		const { data, store } = makeMemoryFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			store.clearCannedResults();
			store.statements.length = 0;

			await expect(data.probeQuery('SELECT * FROM "orders" WHERE region = :region')).rejects.toBeInstanceOf(
				OperationError,
			);
			expect(store.statements).toEqual([]);
		} finally {
			await data.close();
		}
	});
});
