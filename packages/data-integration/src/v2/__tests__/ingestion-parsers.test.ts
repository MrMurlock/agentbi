import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import * as XLSX from "xlsx";
import { CsvParser, parseCsv } from "../ingestion/parsers/csv-parser";
import { XlsxParser } from "../ingestion/parsers/xlsx-parser";
import { defaultTableName, mapIngestedData } from "../ingestion/schema-mapper";

describe("parseCsv", () => {
	test("parses plain rows and trims header names", () => {
		const rows = parseCsv("id, name\n1, one\n2, two\n");
		expect(rows).toEqual([
			{ id: "1", name: " one" },
			{ id: "2", name: " two" },
		]);
	});

	test("handles quoted fields with commas and doubled quotes", () => {
		const rows = parseCsv('name,note\n"Smith, John","say ""hi"""\n');
		expect(rows).toEqual([{ name: "Smith, John", note: 'say "hi"' }]);
	});

	test("skips blank lines and handles CRLF", () => {
		const rows = parseCsv("a,b\r\n1,2\r\n\r\n3,4\r\n");
		expect(rows).toEqual([
			{ a: "1", b: "2" },
			{ a: "3", b: "4" },
		]);
	});

	test("empty content yields no rows", () => {
		expect(parseCsv("")).toEqual([]);
	});
});

describe("mapIngestedData", () => {
	test("infers column types and coerces values", () => {
		const mapped = mapIngestedData([
			{ id: "1", price: "10.5", active: "true", name: "one" },
			{ id: "2", price: "20", active: "false", name: "two" },
			{ id: "3", price: "", active: "", name: "three" },
		]);
		expect(mapped.schema).toEqual([
			{ name: "id", type: "BIGINT" },
			{ name: "price", type: "DOUBLE" },
			{ name: "active", type: "BOOLEAN" },
			{ name: "name", type: "VARCHAR" },
		]);
		expect(mapped.rows[2]).toEqual({ id: 3, price: null, active: null, name: "three" });
	});

	test("normalizes header names and applies custom mapping", () => {
		const mapped = mapIngestedData([{ "Order ID": "1", Total: "5" }], { "Order ID": "order id" });
		expect(mapped.columns).toEqual(["order_id", "total"]);
	});

	test("preserves leading-zero strings (no lossy coercion)", () => {
		const mapped = mapIngestedData([{ zip: "01761" }]);
		expect(mapped.schema[0]?.type).toBe("VARCHAR");
		expect(mapped.rows[0]?.zip).toBe("01761");
	});

	test("rejects column collisions after mapping", () => {
		expect(() =>
			mapIngestedData([{ A: "1", "a!": "2" }], { A: "same", "a!": "same" }),
		).toThrow(/collision/i);
	});
});

describe("defaultTableName", () => {
	test("derives from file name without extension", () => {
		expect(defaultTableName({ path: "/x/y/Sales Report 2024.csv" }, "fallback")).toBe("sales_report_2024");
		expect(defaultTableName({ path: "C:\\data\\ops.xlsx" }, "fallback")).toBe("ops");
		expect(defaultTableName({ path: "/x/y/ops.xlsx", sheet: "Order Items" }, "fallback")).toBe("ops_order_items");
	});

	test("falls back to the base id", () => {
		expect(defaultTableName({}, "orders")).toBe("orders");
	});
});

describe("XlsxParser", () => {
	test("parses each sheet independently", async () => {
		const dir = mkdtempSync(join(tmpdir(), "di-xlsx-"));
		try {
			const path = join(dir, "book.xlsx");
			const workbook = XLSX.utils.book_new();
			XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["id", "qty"], [1, 5]]), "orders");
			XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["sku", "price"], ["A1", 9.5]]), "products");
			XLSX.writeFile(workbook, path);

			const parser = new XlsxParser();
			expect(await parser.sheets({ type: "xlsx", path })).toEqual(["orders", "products"]);

			const orders = await parser.parse({ type: "xlsx", path, sheet: "orders" });
			expect(orders).toEqual([{ id: 1, qty: 5 }]);

			const products = await parser.parse({ type: "xlsx", path, sheet: "products" });
			expect(products).toEqual([{ sku: "A1", price: 9.5 }]);

			const first = await parser.parse({ type: "xlsx", path });
			expect(first).toEqual([{ id: 1, qty: 5 }]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	test("missing sheet fails with ingestion error", async () => {
		const dir = mkdtempSync(join(tmpdir(), "di-xlsx-err-"));
		try {
			const path = join(dir, "book.xlsx");
			const workbook = XLSX.utils.book_new();
			XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["a"], [1]]), "only");
			XLSX.writeFile(workbook, path);

			const parser = new XlsxParser();
			await expect(parser.parse({ type: "xlsx", path, sheet: "nope" })).rejects.toThrow(/Sheet/);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("CsvParser file reading", () => {
	test("parses from a file path", async () => {
		const dir = mkdtempSync(join(tmpdir(), "di-csv-"));
		try {
			const path = join(dir, "data.csv");
			await Bun.write(path, "id,label\n7,seven\n");
			const parser = new CsvParser();
			expect(await parser.parse({ type: "csv", path })).toEqual([{ id: "7", label: "seven" }]);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
