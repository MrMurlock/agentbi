import { describe, it, expect } from "bun:test";
import { CSVParser } from "../ingestion/structured/CSVParser.js";

describe("CSVParser", () => {
	const parser = new CSVParser();

	it("should parse CSV content", async () => {
		const csvContent = "id,name,price\n1,Product A,100.50\n2,Product B,200.75";
		const data = parser.parseCSV(csvContent);

		expect(data).toHaveLength(2);
		expect(data[0]).toEqual({ id: 1, name: "Product A", price: 100.5 });
		expect(data[1]).toEqual({ id: 2, name: "Product B", price: 200.75 });
	});

	it("should handle CSV with quoted fields", async () => {
		const csvContent = 'id,name,description\n1,"Product A","A great product"';
		const data = parser.parseCSV(csvContent);

		expect(data).toHaveLength(1);
		expect(data[0].description).toBe("A great product");
	});

	it("should handle empty CSV", async () => {
		const csvContent = "";
		const data = parser.parseCSV(csvContent);

		expect(data).toHaveLength(0);
	});

	it("should convert data types correctly", async () => {
		const csvContent = "id,price,active\n1,100.50,true\n2,200.75,false";
		const data = parser.parseCSV(csvContent);

		expect(data[0].price).toBe(100.5);
		expect(data[0].active).toBe(true);
		expect(data[1].active).toBe(false);
	});
});