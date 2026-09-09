import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBStructuredEngine } from "../engines/duckdb/structured-engine";
import { StoreBackedLineageStore } from "../engines/duckdb/lineage-store";
import { lineageStoreContractSuite } from "../testing/lineage-vector-contracts";

lineageStoreContractSuite(async () => {
	const dir = mkdtempSync(join(tmpdir(), "di-lineage-"));
	const engine = new DuckDBStructuredEngine({ databasePath: join(dir, "lineage.db"), readonly: false, threads: 2 });
	await engine.initialize();
	const store = new StoreBackedLineageStore(engine);
	await store.initialize();
	return {
		store,
		dispose: async () => {
			engine.close();
			rmSync(dir, { recursive: true, force: true });
		},
	};
});

describe("store-backed lineage persistence", () => {
	test("lineage survives close/reopen of the backing engine", async () => {
		const dir = mkdtempSync(join(tmpdir(), "di-lineage-persist-"));
		const path = join(dir, "persist.db");
		try {
			const first = new DuckDBStructuredEngine({ databasePath: path, readonly: false, threads: 2 });
			await first.initialize();
			const firstStore = new StoreBackedLineageStore(first);
			await firstStore.initialize();
			await firstStore.record({
				id: "node_x",
				operation: { kind: "ingest", table: "t", ephemeral: false },
				parents: [],
				provenance: "ventas",
				createdAt: "2026-09-08T10:00:00.000Z",
				schema: [{ name: "id", type: "BIGINT" }],
				rowCount: 5,
			});
			first.close();

			const second = new DuckDBStructuredEngine({ databasePath: path, readonly: false, threads: 2 });
			await second.initialize();
			const secondStore = new StoreBackedLineageStore(second);
			await secondStore.initialize();
			const node = await secondStore.get("node_x");
			expect(node?.provenance).toBe("ventas");
			expect(node?.rowCount).toBe(5);
			second.close();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
