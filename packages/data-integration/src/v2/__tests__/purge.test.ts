import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { MissingDependencyError, OperationError } from "../kernel/errors";

let dir: string;
const createdPaths: string[] = [];

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
	for (const path of createdPaths.splice(0)) {
		rmSync(path, { force: true });
	}
});

const CSV = `order_id,region,amount
1,south,100
2,north,300
3,east,80
`;

function makeFacade(databasePath?: string): DataIntegration {
	dir = mkdtempSync(join(tmpdir(), "di-purge-"));
	const path = databasePath ?? join(dir, "purge.db");
	if (databasePath) {
		createdPaths.push(path);
	}
	return new DataIntegration({ config: { structured: { databasePath: path } } });
}

describe("purge: criteria validation", () => {
	test("unqualified purge is rejected", async () => {
		const data = makeFacade();
		try {
			await expect(data.purge({} as never)).rejects.toBeInstanceOf(OperationError);
		} finally {
			await data.close();
		}
	});
});

describe("purge: session scoping (real DuckDB file)", () => {
	test("session purge deletes own derivations, keeps shared durable base, other session intact", async () => {
		const path = join(tmpdir(), `di-purge-s1-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		createdPaths.push(path);
		const first = makeFacade(path);
		await first.ingest(
			{ type: "csv", content: CSV },
			{ id: "orders", tag: "ventas", session: "s1" }, // durable: no ephemeral flag
		);
		const s1Derived = await first.filter(
			"orders",
			[{ field: "amount", operator: "gt", value: 90 }],
			{ session: "s1" },
		);
		const s2Derived = await first.filter(
			"orders",
			[{ field: "region", operator: "eq", value: "south" }],
			{ session: "s2" },
		);
		await first.close();

		const second = makeFacade(path);
		const report = await second.purge({ session: "s1" });
		expect(report.deleted).toEqual([s1Derived.id]);
		expect(report.kept).toEqual([{ id: "orders", reason: "durable base" }]);

		// s2 is fully intact
		const s2Rows = await second.read(s2Derived.id);
		expect(s2Rows.rows).toHaveLength(1);
		// s1's derivation is gone
		await expect(second.read(s1Derived.id)).rejects.toBeInstanceOf(Error);
		// the durable base survives
		const base = await second.resolve("orders");
		expect(base.id).toBe("orders");
		await second.close();
	});

	test("durable base with a session key is never deleted by that session's purge", async () => {
		const path = join(tmpdir(), `di-purge-durable-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		createdPaths.push(path);
		const first = makeFacade(path);
		await first.ingest({ type: "csv", content: CSV }, { id: "orders", session: "s1" });
		await first.close();

		const second = makeFacade(path);
		const report = await second.purge({ session: "s1" });
		expect(report.droppedBases).toEqual([]);
		expect(report.kept).toEqual([{ id: "orders", reason: "durable base" }]);
		expect((await second.resolve("orders")).id).toBe("orders");
		const schema = await second.read("orders");
		expect(schema.rows).toHaveLength(3);
		await second.close();
	});

	test("ephemeral base solely owned by the session is dropped with its table", async () => {
		const path = join(tmpdir(), `di-purge-eph-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		createdPaths.push(path);
		const first = makeFacade(path);
		await first.ingest(
			{ type: "csv", content: CSV },
			{ id: "upload", session: "s1", ephemeral: true },
		);
		const derived = await first.filter("upload", [{ field: "amount", operator: "gt", value: 90 }], {
			session: "s1",
		});
		await first.close();

		const second = makeFacade(path);
		const report = await second.purge({ session: "s1" });
		expect(report.deleted.sort()).toEqual([derived.id, "upload"].sort());
		expect(report.droppedBases).toEqual(["upload"]);
		await expect(second.resolve("upload")).rejects.toBeInstanceOf(Error);
		await second.close();
	});

	test("ephemeral base with external dependents is kept and reported; the other session keeps working", async () => {
		const path = join(tmpdir(), `di-purge-guard-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		createdPaths.push(path);
		const first = makeFacade(path);
		await first.ingest(
			{ type: "csv", content: CSV },
			{ id: "upload", session: "s1", ephemeral: true },
		);
		const s2Derived = await first.filter("upload", [{ field: "amount", operator: "gt", value: 90 }], {
			session: "s2",
		});
		await first.close();

		const second = makeFacade(path);
		const report = await second.purge({ session: "s1" });
		expect(report.deleted).toEqual([]);
		expect(report.kept[0]?.id).toBe("upload");
		expect(report.kept[0]?.reason).toContain(s2Derived.id);

		// the dependent session continues to resolve
		const rows = await second.read(s2Derived.id);
		expect(rows.rows).toHaveLength(2);
		await second.close();
	});
});

describe("purge: global purge (age / all)", () => {
	test("purge by age removes bases; dependents become unresolvable with the named error", async () => {
		const path = join(tmpdir(), `di-purge-age-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		createdPaths.push(path);
		const first = makeFacade(path);
		await first.ingest({ type: "csv", content: CSV }, { id: "orders" });
		await new Promise((resolve) => setTimeout(resolve, 10));
		const cutoff = new Date().toISOString();
		await new Promise((resolve) => setTimeout(resolve, 10));
		const derived = await first.filter("orders", [{ field: "amount", operator: "gt", value: 90 }]);
		await first.close();

		const second = makeFacade(path);
		const report = await second.purge({ olderThan: cutoff });
		expect(report.droppedBases).toEqual(["orders"]);
		expect(report.deleted).toEqual(["orders"]);

		// the newer dependent survives in lineage but its base is gone -> named missing dependency
		const error = await second.resolve(derived.id).catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(MissingDependencyError);
		expect((error as MissingDependencyError).missingId).toBe("orders");
		await expect(second.resolve("orders")).rejects.toBeInstanceOf(Error);
		await second.close();
	});

	test("purge all clears everything; report matches store state", async () => {
		const path = join(tmpdir(), `di-purge-all-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
		createdPaths.push(path);
		const first = makeFacade(path);
		await first.ingest({ type: "csv", content: CSV }, { id: "orders" });
		await first.ingest({ type: "csv", content: CSV }, { id: "customers", ephemeral: true });
		await first.close();

		const second = makeFacade(path);
		const report = await second.purge({ all: true });
		expect(report.deleted.sort()).toEqual(["customers", "orders"].sort());
		expect(report.droppedBases.sort()).toEqual(["customers", "orders"].sort());
		expect(report.kept).toEqual([]);

		// store-level verification: everything unresolvable
		await expect(second.resolve("orders")).rejects.toBeInstanceOf(Error);
		await expect(second.resolve("customers")).rejects.toBeInstanceOf(Error);
		await second.close();
	});

	test("in-session purge drops the deleted node's live view", async () => {
		const data = makeFacade();
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "orders", session: "s1" });
			const derived = await data.filter("orders", [{ field: "amount", operator: "gt", value: 90 }], {
				session: "s1",
			});
			await data.purge({ session: "s1" });
			// node gone -> unknown reference (not a stale readable view)
			await expect(data.read(derived.id)).rejects.toBeInstanceOf(Error);
		} finally {
			await data.close();
		}
	});
});
