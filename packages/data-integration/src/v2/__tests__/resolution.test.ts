import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { MissingDependencyError, UnknownReferenceError } from "../kernel/errors";
import { MemoryStructuredStore } from "../engines/memory/structured-store";

let dir: string;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

const CSV = `order_id,region,amount,discounted
1,south,100.5,true
2,south,200,false
3,north,50.25,true
4,north,300,false
5,east,80.75,false
`;

const facades: DataIntegration[] = [];

function makeFacade(databasePath?: string): DataIntegration {
	dir = mkdtempSync(join(tmpdir(), "di-resolve-"));
	const data = new DataIntegration({
		config: { structured: { databasePath: databasePath ?? join(dir, "resolve.db") } },
	});
	facades.push(data);
	return data;
}

afterEach(async () => {
	while (facades.length > 0) {
		const data = facades.pop();
		await data?.close().catch(() => {});
	}
});

describe("resolution: dataset checkpoints across restarts (real DuckDB file)", () => {
	test("chain of depth 3 rebuilds identically after close/reopen", async () => {
		const path = join(tmpdir(), `di-resolve-chain-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		try {
			const first = new DataIntegration({ config: { structured: { databasePath: path } } });
			await first.ingest({ type: "csv", content: CSV }, { id: "orders", tag: "comercial" });
			const filtered = await first.filter("orders", [{ field: "amount", operator: "gte", value: 80 }]);
			const aggregated = await first.aggregate(filtered, {
				groupBy: ["region"],
				aggregations: { total: { fn: "sum", field: "amount" }, n: { fn: "count", field: "order_id" } },
			});
			const top = await first.filter(aggregated, [{ field: "total", operator: "gt", value: 100 }]);
			const beforeRestart = await first.read(top);
			await first.close();

			const second = new DataIntegration({ config: { structured: { databasePath: path } } });
			const resolved = await second.resolve(top.id);
			expect(resolved.kind).toBe("derived");
			expect(resolved.provenance).toBe("comercial");
			expect(resolved.schema.map((column) => column.name)).toEqual(top.schema.map((column) => column.name));

			const afterRestart = await second.read(resolved);
			expect(afterRestart.rows).toEqual(beforeRestart.rows);
			expect(afterRestart.rowCount).toBe(beforeRestart.rowCount);

			// intermediate references resolve too
			const mid = await second.resolve(aggregated.id);
			const midRows = await second.read(mid);
			expect(midRows.rows).toHaveLength(3);
			await second.close();
		} finally {
			rmSync(path, { force: true });
		}
	});

	test("read alone (without explicit resolve) reconstructs after restart", async () => {
		const path = join(tmpdir(), `di-resolve-read-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		try {
			const first = new DataIntegration({ config: { structured: { databasePath: path } } });
			await first.ingest({ type: "csv", content: CSV }, { id: "orders" });
			const filtered = await first.filter("orders", [{ field: "region", operator: "eq", value: "south" }]);
			const before = await first.read(filtered);
			await first.close();

			const second = new DataIntegration({ config: { structured: { databasePath: path } } });
			const after = await second.read(filtered.id);
			expect(after.rows).toEqual(before.rows);
			await second.close();
		} finally {
			rmSync(path, { force: true });
		}
	});

	test("cross-session typed operation over a prior-session derived reference", async () => {
		const path = join(tmpdir(), `di-resolve-chain2-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		try {
			const first = new DataIntegration({ config: { structured: { databasePath: path } } });
			await first.ingest({ type: "csv", content: CSV }, { id: "orders" });
			const aggregated = await first.aggregate("orders", {
				groupBy: ["region"],
				aggregations: { total: { fn: "sum", field: "amount" } },
			});
			await first.close();

			const second = new DataIntegration({ config: { structured: { databasePath: path } } });
			const bigOnly = await second.filter(aggregated.id, [{ field: "total", operator: "gt", value: 200 }]);
			const rows = await second.read(bigOnly);
			const byRegion = Object.fromEntries(rows.rows.map((row) => [row.region, row.total]));
			expect(byRegion.north).toBe(350.25);
			expect(byRegion.south).toBe(300.5);
			expect(rows.rows).toHaveLength(2);
			await second.close();
		} finally {
			rmSync(path, { force: true });
		}
	});
});

describe("resolution: failure modes", () => {
	test("unknown reference id fails with unknown-reference error", async () => {
		const data = makeFacade();
		try {
			await expect(data.resolve("ref_nope")).rejects.toBeInstanceOf(UnknownReferenceError);
		} finally {
			await data.close();
		}
	});

	test("purged base data fails resolution naming the missing parent", async () => {
		const path = join(tmpdir(), `di-resolve-purge-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		try {
			const first = new DataIntegration({ config: { structured: { databasePath: path } } });
			facades.push(first);
			await first.ingest({ type: "csv", content: CSV }, { id: "sales" });
			const derived = await first.filter("sales", [{ field: "amount", operator: "gt", value: 90 }]);
			await first.close();

			const second = new DataIntegration({ config: { structured: { databasePath: path } } });
			facades.push(second);
			// simulate a purge: base table gone, lineage intact, no live view
			await second.executeScript('DROP TABLE IF EXISTS "sales"');

			const error = await second.resolve(derived.id).catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(MissingDependencyError);
			const missing = error as MissingDependencyError;
			expect(missing.missingId).toBe("sales");
			expect(missing.message).toContain("sales");
		} finally {
			rmSync(path, { force: true });
		}
	});

	test("missing lineage node fails resolution naming the missing parent", async () => {
		const path = join(tmpdir(), `di-resolve-missing-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		try {
			const first = new DataIntegration({ config: { structured: { databasePath: path } } });
			facades.push(first);
			await first.ingest({ type: "csv", content: CSV }, { id: "sales" });
			const filtered = await first.filter("sales", [{ field: "amount", operator: "gt", value: 90 }]);
			const aggregated = await first.aggregate(filtered, {
				aggregations: { total: { fn: "sum", field: "amount" } },
			});
			await first.close();

			const second = new DataIntegration({ config: { structured: { databasePath: path } } });
			facades.push(second);
			await second.initialize();
			const lineage = (second as unknown as { lineage: { delete: (id: string) => Promise<void> } }).lineage;
			await lineage.delete(filtered.id);

			const error = await second.resolve(aggregated.id).catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(MissingDependencyError);
			expect((error as MissingDependencyError).missingId).toBe(filtered.id);
		} finally {
			rmSync(path, { force: true });
		}
	});
});

describe("resolution: session reuse", () => {
	test("second resolve in-session executes no SQL for the node (no-op reuse)", async () => {
		const store = new MemoryStructuredStore();
		const { MemoryLineageStore } = await import("../engines/memory/lineage-store");
		const lineage = new MemoryLineageStore();
		const data = new DataIntegration({ engines: { structured: store, lineageStore: lineage } });
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "sales" });
			store.clearCannedResults();
			store.enqueueCannedResult((sql) => sql.includes("COUNT(*)"), [{ n: 2 }]);
			store.enqueueCannedResult((sql) => sql.includes("__di_q"), []);
			store.enqueueCannedResult((sql) => sql.includes("__di_count"), [{ n: 2 }]);

			const derived = await data.filter("sales", [{ field: "amount", operator: "gt", value: 90 }]);
			store.statements.length = 0;
			await data.resolve(derived.id);
			const afterFirst = store.statements.length;
			expect(afterFirst).toBe(0);
			await data.resolve(derived.id);
			expect(store.statements.length).toBe(0);
		} finally {
			await data.close();
		}
	});
});

async function makeFakeWithBase(): Promise<{
	data: DataIntegration;
	store: MemoryStructuredStore;
	lineage: import("../engines/memory/lineage-store").MemoryLineageStore;
}> {
	const store = new MemoryStructuredStore();
	const { MemoryLineageStore } = await import("../engines/memory/lineage-store");
	const lineage = new MemoryLineageStore();
	const data = new DataIntegration({ engines: { structured: store, lineageStore: lineage } });
	facades.push(data);
	await data.ingest({ type: "csv", content: CSV }, { id: "sales" });
	store.enqueueCannedResult((sql) => sql.includes("COUNT(*)"), [{ n: 3 }]);
	return { data, store, lineage };
}
