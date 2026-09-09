import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { IngestionError } from "../kernel/errors";

let dir: string;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function makeFacade(): DataIntegration {
	dir = mkdtempSync(join(tmpdir(), "di-semantics-"));
	return new DataIntegration({ config: { structured: { databasePath: join(dir, "sem.db") } } });
}

const ORDERS_CSV = `order_id,region,amount,discounted
1,south,100.5,true
2,south,200,false
3,north,50.25,true
4,north,300,false
5,east,80.75,false
`;

const CUSTOMERS_CSV = `order_id,customer
1,acme
3,globex
5,initech
`;

describe("typed operations: semantic correctness (real DuckDB)", () => {
	test("filter results match a direct SQL computation", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const filtered = await data.filter("orders", [
				{ field: "amount", operator: "gte", value: 80 },
				{ field: "region", operator: "eq", value: "south", logicalOperator: "or" },
			]);
			expect(filtered.kind).toBe("derived");
			const rows = (await data.read(filtered, { limit: 100 })).rows.sort(
				(a, b) => Number(a.order_id) - Number(b.order_id),
			);
			expect(rows.map((row) => row.order_id)).toEqual([1, 2, 4, 5]);
		} finally {
			await data.close();
		}
	});

	test("aggregate matches direct SQL semantics (group, sum, count, avg, order, limit)", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const aggregated = await data.aggregate("orders", {
				groupBy: ["region"],
				aggregations: {
					total: { fn: "sum", field: "amount" },
					n: { fn: "count", field: "order_id" },
					avg_amount: { fn: "avg", field: "amount" },
				},
				orderBy: [{ field: "total", direction: "desc" }],
			});
			const rows = (await data.read(aggregated)).rows;
			expect(rows).toEqual([
				{ region: "north", total: 350.25, n: 2, avg_amount: 175.125 },
				{ region: "south", total: 300.5, n: 2, avg_amount: 150.25 },
				{ region: "east", total: 80.75, n: 1, avg_amount: 80.75 },
			]);
			expect(aggregated.schema.map((column) => column.name)).toEqual([
				"region",
				"avg_amount",
				"n",
				"total",
			]);
		} finally {
			await data.close();
		}
	});

	test("join aliases duplicate columns and returns correct rows", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			await data.ingest({ type: "csv", content: CUSTOMERS_CSV }, { id: "customers" });
			const joined = await data.join("orders", "customers", {
				joinType: "inner",
				on: [{ leftField: "order_id", rightField: "order_id" }],
			});
			expect(joined.schema.map((column) => column.name)).toEqual([
				"order_id",
				"region",
				"amount",
				"discounted",
				"order_id_right",
				"customer",
			]);
			const rows = (await data.read(joined)).rows.sort(
				(a, b) => Number(a.order_id) - Number(b.order_id),
			);
			expect(rows.map((row) => row.customer)).toEqual(["acme", "globex", "initech"]);

			const leftJoined = await data.join("orders", "customers", {
				joinType: "left",
				on: [{ leftField: "order_id", rightField: "order_id" }],
			});
			const leftRows = (await data.read(leftJoined)).rows;
			expect(leftRows).toHaveLength(5);
		} finally {
			await data.close();
		}
	});

	test("sample: first/last/random return the requested row count; seeded random is repeatable", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });

			const first2 = await data.sample("orders", { size: 2, method: "first" });
			let rows = (await data.read(first2)).rows;
			expect(rows.map((row) => row.order_id)).toEqual([1, 2]);

			const last2 = await data.sample("orders", { size: 2, method: "last" });
			rows = (await data.read(last2)).rows;
			expect(rows.map((row) => row.order_id)).toEqual([4, 5]);

			const random1 = await data.sample("orders", { size: 3, method: "random", seed: 7 });
			rows = (await data.read(random1)).rows;
			expect(rows).toHaveLength(3);

			const random2 = await data.sample("orders", { size: 3, method: "random", seed: 7 });
			const rows2 = (await data.read(random2)).rows;
			// same derivation collapses onto the same id; hash-ordered views read stably
			expect(random2.id).toBe(random1.id);
			expect(rows2).toEqual(rows);

			const differentSeed = await data.sample("orders", { size: 3, method: "random", seed: 8 });
			expect(differentSeed.id).not.toBe(random1.id);
		} finally {
			await data.close();
		}
	});

	test("chained derived operations inherit provenance and compose", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders", tag: "comercial" });
			const highValue = await data.filter("orders", [{ field: "amount", operator: "gte", value: 100 }]);
			const byRegion = await data.aggregate(highValue, {
				groupBy: ["region"],
				aggregations: { n: { fn: "count", field: "order_id" } },
			});
			expect(byRegion.provenance).toBe("comercial");
			const rows = (await data.read(byRegion)).rows.sort((a, b) =>
				String(a.region).localeCompare(String(b.region)),
			);
			expect(rows).toEqual([
				{ region: "north", n: 1 },
				{ region: "south", n: 2 },
			]);
		} finally {
			await data.close();
		}
	});

	test("join inherits the first defined provenance tag among parents", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" }); // untagged base
			await data.ingest({ type: "csv", content: CUSTOMERS_CSV }, { id: "customers", tag: "comercial" });
			const joined = await data.join("orders", "customers", {
				joinType: "inner",
				on: [{ leftField: "order_id", rightField: "order_id" }],
			});
			expect(joined.provenance).toBe("comercial");
		} finally {
			await data.close();
		}
	});

	test("read on derived references works in-session", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: ORDERS_CSV }, { id: "orders" });
			const filtered = await data.filter("orders", [{ field: "region", operator: "eq", value: "north" }]);
			const result = await data.read(filtered, { limit: 1 });
			expect(result.rowCount).toBe(2);
			expect(result.rows).toHaveLength(1);
			expect(result.rows[0]?.region).toBe("north");
		} finally {
			await data.close();
		}
	});
});

void IngestionError;
