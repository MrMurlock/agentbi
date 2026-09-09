import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { MemoryStructuredStore } from "../engines/memory/structured-store";
import { MemoryLineageStore } from "../engines/memory/lineage-store";
import { OperationError } from "../kernel/errors";

let dir: string;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const CSV = "id,region,price\n1,south,10\n2,north,20\n";

function makeFacade(): { data: DataIntegration; store: MemoryStructuredStore; lineage: MemoryLineageStore } {
	dir = mkdtempSync(join(tmpdir(), "di-safety-"));
	const store = new MemoryStructuredStore();
	const lineage = new MemoryLineageStore();
	const data = new DataIntegration({ engines: { structured: store, lineageStore: lineage } });
	return { data, store, lineage };
}

function enqueueCount(store: MemoryStructuredStore, rowCount: number): void {
	store.enqueueCannedResult((sql) => sql.includes("COUNT(*)"), [{ n: rowCount }]);
}

function lastViewSelect(store: MemoryStructuredStore): string | undefined {
	const created = store.statements.filter((statement) => statement.sql.startsWith("CREATE TEMP VIEW")).at(-1);
	if (!created) {
		return undefined;
	}
	const viewName = created.sql.replace("CREATE TEMP VIEW ", "").split(" AS ")[0] ?? "";
	return store.viewSelectSql(viewName);
}

async function ingestSales(data: DataIntegration): Promise<void> {
	await data.ingest({ type: "csv", content: CSV }, { id: "sales" });
}

describe("typed operations: field validation (pre-execution)", () => {
	test("filter with unknown field is rejected before any SQL executes", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			await expect(
				data.filter("sales", [{ field: "prize", operator: "gt", value: 5 }]),
			).rejects.toBeInstanceOf(OperationError);
			expect(store.statements).toEqual([]);
		} finally {
			await data.close();
		}
	});

	test("aggregate rejects unknown and non-grouped order fields before SQL", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			await expect(
				data.aggregate("sales", { aggregations: { total: { fn: "sum", field: "cost" } } }),
			).rejects.toBeInstanceOf(OperationError);
			await expect(
				data.aggregate("sales", {
					groupBy: ["region"],
					aggregations: { total: { fn: "sum", field: "price" } },
					orderBy: [{ field: "price", direction: "asc" }],
				}),
			).rejects.toBeInstanceOf(OperationError);
			expect(store.statements).toEqual([]);
		} finally {
			await data.close();
		}
	});

	test("join validates on-fields per side before SQL", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			await data.ingest({ type: "csv", content: "id,label\n1,x\n" }, { id: "labels" });
			await expect(
				data.join("sales", "labels", { joinType: "inner", on: [{ leftField: "cost", rightField: "id" }] }),
			).rejects.toBeInstanceOf(OperationError);
			await expect(
				data.join("sales", "labels", { joinType: "inner", on: [{ leftField: "id", rightField: "nonexistent" }] }),
			).rejects.toBeInstanceOf(OperationError);
			expect(store.statements).toEqual([]);
		} finally {
			await data.close();
		}
	});

	test("sample rejects non-positive or fractional sizes", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			await expect(data.sample("sales", { size: 0 })).rejects.toBeInstanceOf(OperationError);
			await expect(data.sample("sales", { size: 1.5 })).rejects.toBeInstanceOf(OperationError);
			expect(store.statements).toEqual([]);
		} finally {
			await data.close();
		}
	});
});

describe("typed operations: view definitions use canonically-escaped literals", () => {
	test("filter embeds escaped literals; injection attempts stay data", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 1);
			await data.filter("sales", [
				{ field: "region", operator: "eq", value: "south'; DROP TABLE sales; --" },
			]);
			const viewSql = lastViewSelect(store);
			expect(viewSql).toBeDefined();
			expect(viewSql).toBe(
				"SELECT * FROM \"sales\" WHERE \"region\" = 'south''; DROP TABLE sales; --'",
			);
		} finally {
			await data.close();
		}
	});

	test("logical operators connect conditions in declared order", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 2);
			await data.filter("sales", [
				{ field: "region", operator: "eq", value: "south" },
				{ field: "price", operator: "lt", value: 20, logicalOperator: "or" },
				{ field: "id", operator: "gt", value: 0 },
			]);
			expect(lastViewSelect(store)).toBe(
				'SELECT * FROM "sales" WHERE "region" = \'south\' OR "price" < 20 AND "id" > 0',
			);
		} finally {
			await data.close();
		}
	});

	test("in/notIn and LIKE variants inline lists and patterns as literals", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 1);
			await data.filter("sales", [{ field: "region", operator: "in", value: ["north", "south"] }]);
			expect(lastViewSelect(store)).toBe('SELECT * FROM "sales" WHERE "region" IN (\'north\', \'south\')');

			await data.filter("sales", [{ field: "region", operator: "contains", value: "ou'" }]);
			expect(lastViewSelect(store)).toBe("SELECT * FROM \"sales\" WHERE \"region\" LIKE '%ou''%'");

			await data.filter("sales", [{ field: "region", operator: "notIn", value: [] }]);
			expect(lastViewSelect(store)).toBe(
				'SELECT * FROM "sales" WHERE "region" NOT IN (SELECT NULL WHERE TRUE)',
			);
		} finally {
			await data.close();
		}
	});

	test("aggregate records grouped select with inlined limit", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 2);
			await data.aggregate("sales", {
				groupBy: ["region"],
				aggregations: { total: { fn: "sum", field: "price" }, n: { fn: "count", field: "id" } },
				orderBy: [{ field: "total", direction: "desc" }],
				limit: 5,
			});
			expect(lastViewSelect(store)).toBe(
				'SELECT "region", COUNT("id") AS "n", SUM("price") AS "total" FROM "sales" GROUP BY "region" ORDER BY "total" DESC LIMIT 5',
			);
		} finally {
			await data.close();
		}
	});

	test("sample random uses deterministic hash ordering with the seed inlined", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 2);
			await data.sample("sales", { size: 1, method: "random", seed: 42 });
			expect(lastViewSelect(store)).toBe('SELECT * FROM "sales" ORDER BY hash("id", 42), "id" LIMIT 1');
		} finally {
			await data.close();
		}
	});
});

describe("typed operations: deterministic ids and lineage", () => {
	test("eq/ne with null use IS (NOT) NULL semantics", async () => {
		const { data, store } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 0);
			await data.filter("sales", [{ field: "region", operator: "eq", value: null }]);
			expect(lastViewSelect(store)).toBe('SELECT * FROM "sales" WHERE "region" IS NULL');
			await data.filter("sales", [{ field: "region", operator: "ne", value: null }]);
			expect(lastViewSelect(store)).toBe('SELECT * FROM "sales" WHERE "region" IS NOT NULL');
		} finally {
			await data.close();
		}
	});

	test("identical re-derivation collapses onto the same reference and one node", async () => {
		const { data, store, lineage } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 1);
			const conditions = [{ field: "price", operator: "gt" as const, value: 5 }];
			const first = await data.filter("sales", conditions);
			const second = await data.filter("sales", conditions);

			expect(second.id).toBe(first.id);
			const node = await lineage.get(first.id);
			expect(node).not.toBeUndefined();
			expect((await lineage.dependents("sales")).map((entry) => entry.id)).toEqual([first.id]);
		} finally {
			await data.close();
		}
	});

	test("different parameters yield different ids", async () => {
		const { data, store, lineage } = makeFacade();
		try {
			await ingestSales(data);
			enqueueCount(store, 0);
			const cheap = await data.filter("sales", [{ field: "price", operator: "lt", value: 15 }]);
			const all = await data.filter("sales", [{ field: "price", operator: "lt", value: 100 }]);
			expect(cheap.id).not.toBe(all.id);
			expect((await lineage.get(cheap.id))?.rowCount).toBe(0);
		} finally {
			await data.close();
		}
	});

	test("provenance is inherited from the origin; session is per-node", async () => {
		const { data, store, lineage } = makeFacade();
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "sales", tag: "comercial", session: "s1" });
			enqueueCount(store, 2);
			const derived = await data.filter("sales", [{ field: "price", operator: "gt", value: 0 }], {
				session: "s2",
			});
			const node = await lineage.get(derived.id);
			expect(node?.provenance).toBe("comercial");
			expect(node?.session).toBe("s2");
			expect(derived.provenance).toBe("comercial");
			expect(derived.session).toBe("s2");
		} finally {
			await data.close();
		}
	});

	test("join produces aliased schema for duplicate column names", async () => {
		const { data, store } = makeFacade();
		try {
			await data.ingest({ type: "csv", content: "id,price\n1,10\n2,20\n" }, { id: "sales" });
			await data.ingest({ type: "csv", content: "id,label\n1,x\n" }, { id: "labels" });
			enqueueCount(store, 2);
			const joined = await data.join("sales", "labels", {
				joinType: "inner",
				on: [{ leftField: "id", rightField: "id" }],
			});
			expect(joined.schema.map((column) => column.name)).toEqual(["id", "price", "id_right", "label"]);
		} finally {
			await data.close();
		}
	});
});
