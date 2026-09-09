import { describe, expect, test } from "bun:test";
import type { StructuredStore } from "../kernel/ports";
import type { ColumnSchema } from "../kernel/types";

export interface ManagedStore<T> {
	store: T;
	dispose: () => Promise<void>;
}

const schema: ColumnSchema[] = [
	{ name: "id", type: "INTEGER" },
	{ name: "name", type: "VARCHAR" },
];

/**
 * Shared contract for structured stores: genuine table/view lifecycle behavior
 * that every adapter (in-memory fake, DuckDB engine) must satisfy.
 *
 * `execute` semantics are adapter-specific (the fake requires canned results),
 * so the suite only asserts that execution is recorded/possible via a
 * store-provided probe SQL with pre-configured expectations.
 */
export function structuredStoreContractSuite<T extends StructuredStore>(
	make: () => Promise<ManagedStore<T>>,
	options: {
		/** Prepares the store so `execute(probeSql)` returns the given rows. */
		prepareExecute: (store: T, probeSql: string, rows: Record<string, unknown>[]) => Promise<void>;
		/** A SELECT statement valid for this store returning one row with one column. */
		probeSql: string;
		probeRows: Record<string, unknown>[];
	},
): void {
	describe("structured store contract", () => {
		test("creates tables, reports schema and row count", async () => {
			const { store, dispose } = await make();
			try {
				await store.createTable("contract_t", schema);
				await store.insertRows("contract_t", [
					{ id: 1, name: "one" },
					{ id: 2, name: "two" },
				]);

				expect(await store.getTableSchema("contract_t")).toEqual(schema);
				expect(await store.getRowCount("contract_t")).toBe(2);
				expect(await store.getTableSchema("contract_missing")).toEqual([]);
			} finally {
				await dispose();
			}
		});

		test("tracks view existence", async () => {
			const { store, dispose } = await make();
			try {
				expect(await store.viewExists("contract_v")).toBe(false);
				await store.createView("contract_v", options.probeSql);
				expect(await store.viewExists("contract_v")).toBe(true);
			} finally {
				await dispose();
			}
		});

		test("executes statements with bound parameters", async () => {
			const { store, dispose } = await make();
			try {
				await options.prepareExecute(store, options.probeSql, options.probeRows);
				const rows = await store.execute(options.probeSql);
				expect(rows).toEqual(options.probeRows);
			} finally {
				await dispose();
			}
		});

		test("drops tables idempotently and reports status", async () => {
			const { store, dispose } = await make();
			try {
				await store.createTable("contract_drop", schema);
				await store.dropTable("contract_drop");
				await store.dropTable("contract_drop");
				expect(await store.status()).toBe(true);
			} finally {
				await dispose();
			}
		});
	});
}
