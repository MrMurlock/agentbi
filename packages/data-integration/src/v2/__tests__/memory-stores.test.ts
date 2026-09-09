import { describe, expect, test } from "bun:test";
import { MemoryLineageStore } from "../engines/memory/lineage-store";
import { MemoryStructuredStore } from "../engines/memory/structured-store";
import { MemoryVectorStore } from "../engines/memory/vector-store";
import { lineageStoreContractSuite, vectorStoreContractSuite } from "../testing/lineage-vector-contracts";
import { structuredStoreContractSuite } from "../testing/structured-store-contract";

lineageStoreContractSuite(async () => {
	const store = new MemoryLineageStore();
	return { store, dispose: async () => store.close() };
});

vectorStoreContractSuite(
	async () => {
		const store = new MemoryVectorStore();
		return { store, dispose: async () => store.close() };
	},
	"mem",
);

structuredStoreContractSuite(
	async () => {
		const store = new MemoryStructuredStore();
		return { store, dispose: async () => store.close() };
	},
	{
		prepareExecute: async (store, probeSql, rows) => {
			store.enqueueCannedResult((sql) => sql === probeSql, rows);
		},
		probeSql: "SELECT 42 AS answer",
		probeRows: [{ answer: 42 }],
	},
);

describe("memory structured store (fake-specific)", () => {
	test("records statements with bound parameters", async () => {
		const store = new MemoryStructuredStore();
		store.enqueueCannedResult((sql) => sql.includes("answer"), [{ answer: 42 }]);

		const rows = await store.execute("SELECT 42 AS answer", []);
		expect(rows).toEqual([{ answer: 42 }]);
		expect(store.statements).toEqual([{ sql: "SELECT 42 AS answer", parameters: [] }]);
		await store.close();
	});

	test("create/insert/schema/rowcount genuine behavior", async () => {
		const store = new MemoryStructuredStore();
		await store.createTable("t", [
			{ name: "id", type: "INTEGER" },
			{ name: "name", type: "VARCHAR" },
		]);
		await store.insertRows("t", [{ id: 1, name: "one" }, { id: 2, name: "two" }]);
		expect(await store.getRowCount("t")).toBe(2);
		expect(await store.getTableSchema("t")).toEqual([
			{ name: "id", type: "INTEGER" },
			{ name: "name", type: "VARCHAR" },
		]);
		expect(store.table("t").rows[0]).toEqual({ id: 1, name: "one" });
		await store.close();
	});

	test("execute without canned result throws", async () => {
		const store = new MemoryStructuredStore();
		await expect(store.execute("SELECT 1")).rejects.toBeInstanceOf(Error);
		await store.close();
	});
});
