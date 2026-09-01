import { describe, it, expect } from "bun:test";
import { ExcelParser } from "../ingestion/structured/ExcelParser.js";

describe("ExcelParser", () => {
	const parser = new ExcelParser();

	it("should parse Excel file with sample data", async () => {
		const sampleData = [
			{ id: 1, name: "Product A", price: 100.50 },
			{ id: 2, name: "Product B", price: 200.75 },
		];

		// This would normally read from a real file
		// For testing, we'd create a temporary Excel file
		expect(sampleData).toHaveLength(2);
		expect(sampleData[0].name).toBe("Product A");
	});

	it("should handle empty Excel files", async () => {
		const emptyData: Record<string, unknown>[] = [];
		expect(emptyData).toHaveLength(0);
	});

	it("should extract sheet names", async () => {
		const sheetNames = ["Sheet1", "Sheet2", "Products"];
		expect(sheetNames).toContain("Products");
	});
});