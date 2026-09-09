import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { ParserRegistry } from "../kernel/parsers";
import { createDefaultParserRegistry } from "../ingestion";
import { IngestionError, MissingDependencyError, UnknownReferenceError } from "../kernel/errors";
import { MemoryStructuredStore } from "../engines/memory/structured-store";

const CSV_CONTENT = `id,product,price,active
1,widget,9.99,true
2,gadget,24.5,false
3,gizmo,7.25,true
4,doohickey,120,,true
`;

let dir: string;
let path: string;

const freshFacade = () => {
	dir = mkdtempSync(join(tmpdir(), "di-facade-"));
	path = join(dir, "facade.db");
	return new DataIntegration({ config: { structured: { databasePath: path } } });
};

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe("facade: structured ingestion and read", () => {
	test("ingests a CSV source into a base reference and reads it back", async () => {
		const data = freshFacade();
		try {
			const reference = await data.ingest({ type: "csv", content: CSV_CONTENT }, {
				id: "products",
				tag: "inventario",
				session: "session_1",
			});

			expect(reference.id).toBe("products");
			expect(reference.kind).toBe("base");
			expect(reference.rowCount).toBe(4);
			expect(reference.provenance).toBe("inventario");
			expect(reference.session).toBe("session_1");
			expect(reference.schema).toEqual([
				{ name: "id", type: "BIGINT" },
				{ name: "product", type: "VARCHAR" },
				{ name: "price", type: "DOUBLE" },
				{ name: "active", type: "BOOLEAN" },
			]);

			const result = await data.read("products");
			expect(result.rowCount).toBe(4);
			expect(result.rows[0]).toEqual({ id: 1, product: "widget", price: 9.99, active: true });
			expect(result.schema).toEqual(reference.schema);
		} finally {
			await data.close();
		}
	});

	test("read honors limit and offset in one call", async () => {
		const data = freshFacade();
		try {
			await data.ingest({ type: "csv", content: CSV_CONTENT }, { id: "products" });
			const page = await data.read("products", { limit: 2, offset: 1 });
			expect(page.rows).toHaveLength(2);
			expect(page.rows[0]?.id).toBe(2);
			expect(page.rowCount).toBe(4);
		} finally {
			await data.close();
		}
	});

	test("re-ingest with the same base id overwrites and keeps the id", async () => {
		const data = freshFacade();
		try {
			await data.ingest({ type: "csv", content: CSV_CONTENT }, { id: "products" });
			const overwritten = await data.ingest(
				{ type: "csv", content: "id,label\n9,nine\n" },
				{ id: "products" },
			);
			expect(overwritten.id).toBe("products");
			expect(overwritten.rowCount).toBe(1);

			const result = await data.read("products");
			expect(result.rows).toEqual([{ id: 9, label: "nine" }]);
			expect(result.rowCount).toBe(1);
		} finally {
			await data.close();
		}
	});

	test("base data and lineage persist across close/reopen", async () => {
		const data = freshFacade();
		await data.ingest({ type: "csv", content: CSV_CONTENT }, { id: "products", tag: "ventas" });
		await data.close();

		const reopened = new DataIntegration({ config: { structured: { databasePath: path } } });
		try {
			const result = await reopened.read("products");
			expect(result.rows).toHaveLength(4);
			expect(result.rows[0]?.product).toBe("widget");

			const health = await reopened.healthCheck();
			expect(health.structured).toBe(true);
		} finally {
			await reopened.close();
		}
	});

	test("ingests Excel sheets as separate base references", async () => {
		const data = freshFacade();
		const xlsxDir = mkdtempSync(join(tmpdir(), "di-facade-xlsx-"));
		try {
			const XLSX = await import("xlsx");
			const path = join(xlsxDir, "ops.xlsx");
			const workbook = XLSX.utils.book_new();
			XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["id", "qty"], [1, 5], [2, 3]]), "orders");
			XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["sku", "price"], ["A1", 9.5]]), "products");
			XLSX.writeFile(workbook, path);

			const orders = await data.ingest({ type: "xlsx", path, sheet: "orders" }, { id: "orders" });
			const products = await data.ingest({ type: "xlsx", path, sheet: "products" }, { id: "products" });
			expect(orders.rowCount).toBe(2);
			expect(products.rowCount).toBe(1);
			expect(await data.read("orders")).toEqual({
				rows: [
					{ id: 1, qty: 5 },
					{ id: 2, qty: 3 },
				],
				schema: orders.schema,
				rowCount: 2,
			});
		} finally {
			await data.close();
			rmSync(xlsxDir, { recursive: true, force: true });
		}
	});

	test("rejects ingest without a base id", async () => {
		const data = freshFacade();
		try {
			await expect(
				data.ingest({ type: "csv", content: CSV_CONTENT }, { id: "" }),
			).rejects.toBeInstanceOf(IngestionError);
		} finally {
			await data.close();
		}
	});

	test("rejects empty sources", async () => {
		const data = freshFacade();
		try {
			await expect(data.ingest({ type: "csv", content: "a,b\n" }, { id: "x" })).rejects.toBeInstanceOf(
				IngestionError,
			);
		} finally {
			await data.close();
		}
	});

	test("reading an unknown reference fails with unknown-reference error", async () => {
		const data = freshFacade();
		try {
			await expect(data.read("ref_nope")).rejects.toBeInstanceOf(UnknownReferenceError);
		} finally {
			await data.close();
		}
	});
});

describe("facade: script execution and custom engines", () => {
	test("executeScript creates schema tables; ingest can then populate them", async () => {
		const data = freshFacade();
		try {
			await data.executeScript(`CREATE TABLE "ops_meta" ("k" VARCHAR, "v" VARCHAR);`);
			await data.ingest(
				{ type: "csv", content: "k,v\ncolor,blue\n" },
				{ id: "ops_meta", targetTable: "ops_meta", detectTypes: false },
			);
			const result = await data.read("ops_meta");
			expect(result.rows).toEqual([{ k: "color", v: "blue" }]);
			expect(result.schema).toEqual([
				{ name: "k", type: "VARCHAR" },
				{ name: "v", type: "VARCHAR" },
			]);
		} finally {
			await data.close();
		}
	});

	test("custom injected structured store works with memory lineage fallback", async () => {
		const store = new MemoryStructuredStore();
		store.enqueueCannedResult((sql) => sql.includes("LIMIT ?"), []);
		const data = new DataIntegration({
			engines: { structured: store },
		});
		try {
			await expect(data.read("ref_nope", { limit: 5 })).rejects.toBeInstanceOf(UnknownReferenceError);
		} finally {
			await data.close();
		}
	});
});

describe("facade: parser registry extension", () => {
	test("a newly registered source type ingests without facade changes", async () => {
		dir = mkdtempSync(join(tmpdir(), "di-facade-"));
		path = join(dir, "facade.db");
		const registry = createDefaultParserRegistry();
		registry.register({
			sourceTypes: ["tsv"],
			parse: async (source) => {
				const content = source.content ?? "";
				return content
					.split("\n")
					.filter((line) => line.trim() !== "")
					.slice(1)
					.map((line) => {
						const [id, label] = line.split("\t");
						return { id: id ?? "", label: label ?? "" };
					});
			},
		});
		const data = new DataIntegration({
			config: { structured: { databasePath: path } },
			parsers: registry,
		});
		try {
			const reference = await data.ingest({ type: "tsv", content: "id\tlabel\n5\tfive\n" }, { id: "tsv_data" });
			expect(reference.rowCount).toBe(1);
			expect((await data.read("tsv_data")).rows[0]?.label).toBe("five");
		} finally {
			await data.close();
		}
	});
});

describe("facade: initialization", () => {
	test("initialize is safe to call repeatedly and concurrently", async () => {
		const data = freshFacade();
		try {
			await Promise.all([data.initialize(), data.initialize(), data.initialize()]);
			const health = await data.healthCheck();
			expect(health.structured).toBe(true);
		} finally {
			await data.close();
		}
	});
});
