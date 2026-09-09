import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { DuckDBStructuredEngine, buildInsertSql } from "../engines/duckdb/structured-engine";
import { structuredStoreContractSuite } from "../testing/structured-store-contract";
import { quoteIdentifier } from "../kernel/sql";

function makeEngine(): { engine: DuckDBStructuredEngine; path: string; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), "di-engine-"));
	const path = join(dir, "test.db");
	const engine = new DuckDBStructuredEngine({
		databasePath: path,
		readonly: false,
		threads: 2,
	});
	return { engine, path, dir };
}

structuredStoreContractSuite<DuckDBStructuredEngine>(
	async () => {
		const { engine, dir } = makeEngine();
		await engine.initialize();
		return { store: engine, dispose: async () => { engine.close(); rmSync(dir, { recursive: true, force: true }); } };
	},
	{
		prepareExecute: async () => {
			// the real engine executes genuinely; nothing to prepare
		},
		probeSql: "SELECT 42 AS answer",
		probeRows: [{ answer: 42 }],
	},
);

describe("duckdb engine specifics", () => {
	test("parameterized schema introspection (no identifier interpolation)", async () => {
		const { engine, dir } = makeEngine();
		try {
			await engine.initialize();
			await engine.createTable("people", [
				{ name: "id", type: "BIGINT" },
				{ name: "name", type: "VARCHAR" },
			]);
			const schema = await engine.getTableSchema("people");
			expect(schema).toEqual([
				{ name: "id", type: "BIGINT" },
				{ name: "name", type: "VARCHAR" },
			]);
			expect(await engine.getTableSchema("missing_table")).toEqual([]);
		} finally {
			engine.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("bulk insert: single statement per chunk, all rows land", async () => {
		const { engine, dir } = makeEngine();
		try {
			await engine.initialize();
			const columns = ["id", "value"];
			const rows = Array.from({ length: 1200 }, (_, index) => ({ id: index, value: `v${index}` }));
			await engine.createTable("bulk", [
				{ name: "id", type: "BIGINT" },
				{ name: "value", type: "VARCHAR" },
			]);
			await engine.insertRows("bulk", rows);
			expect(await engine.getRowCount("bulk")).toBe(1200);

			const sql = buildInsertSql("bulk", columns, 1200);
			expect(sql.includes("INSERT INTO")).toBe(true);
			expect(sql.split("VALUES").length).toBe(2);
			expect((sql.match(/\(\?, \?\)/g) ?? []).length).toBe(1200);
		} finally {
			engine.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("multi-statement script execution", async () => {
		const { engine, dir } = makeEngine();
		try {
			await engine.initialize();
			await engine.executeScript(`
				CREATE TABLE script_a ("id" BIGINT);
				CREATE TABLE script_b ("id" BIGINT);
				INSERT INTO script_a VALUES (1);
			`);
			expect(await engine.getRowCount("script_a")).toBe(1);
			expect(await engine.getRowCount("script_b")).toBe(0);
		} finally {
			engine.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("views: temp views survive within the persistent connection", async () => {
		const { engine, dir } = makeEngine();
		try {
			await engine.initialize();
			await engine.createTable("base_t", [{ name: "id", type: "BIGINT" }]);
			await engine.insertRows("base_t", [{ id: 1 }]);
			await engine.createView("my_view", `SELECT * FROM ${quoteIdentifier("base_t")}`);
			expect(await engine.viewExists("my_view")).toBe(true);
			const rows = await engine.execute(`SELECT * FROM ${quoteIdentifier("my_view")}`);
			expect(rows).toEqual([{ id: 1 }]);
		} finally {
			engine.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("bound LIMIT and OFFSET parameters", async () => {
		const { engine, dir } = makeEngine();
		try {
			await engine.initialize();
			await engine.createTable("paged", [{ name: "id", type: "BIGINT" }]);
			await engine.insertRows(
				"paged",
				Array.from({ length: 10 }, (_, index) => ({ id: index })),
			);
			const page = await engine.execute(`SELECT * FROM ${quoteIdentifier("paged")} LIMIT ? OFFSET ?`, [3, 2]);
			expect(page).toHaveLength(3);
			expect(page[0]?.id).toBe(2);
		} finally {
			engine.close();
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
