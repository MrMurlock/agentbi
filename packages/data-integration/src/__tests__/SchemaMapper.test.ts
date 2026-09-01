import { describe, it, expect } from "bun:test";
import { SchemaMapper } from "../ingestion/structured/SchemaMapper.js";

describe("SchemaMapper", () => {
	const mapper = new SchemaMapper();

	it("should map product data correctly", () => {
		const sourceData = [
			{ sku: "PROD001", name: "Product A", price: 100.50 },
			{ sku: "PROD002", name: "Product B", price: 200.75 },
		];

		const mappedData = mapper.mapData("product", sourceData);

		expect(mappedData).toHaveLength(2);
		expect(mappedData[0].sku).toBe("PROD001");
		expect(mappedData[0].name).toBe("Product A");
		expect(mappedData[0].price).toBe(100.50);
	});

	it("should transform values correctly", () => {
		expect(mapper.transformValue("100")).toBe(100);
		expect(mapper.transformValue("true")).toBe(true);
		expect(mapper.transformValue("false")).toBe(false);
		expect(mapper.transformValue("")).toBe(null);
		expect(mapper.transformValue("text")).toBe("text");
	});

	it("should generate DuckDB schema from sample data", () => {
		const sampleData = {
			id: 1,
			name: "Product A",
			price: 100.50,
			active: true,
			created_at: "2024-01-01",
		};

		const schema = mapper.generateTableSchema("products", sampleData);

		expect(schema).toContain("CREATE TABLE IF NOT EXISTS products");
		expect(schema).toContain("id INTEGER");
		expect(schema).toContain("name VARCHAR");
		expect(schema).toContain("price DOUBLE");
		expect(schema).toContain("active BOOLEAN");
	});

	it("should handle custom column mappings", () => {
		const sourceData = [{ product_id: 1, product_name: "Product A" }];
		const customMapping = { product_id: "id", product_name: "name" };

		const mappedData = mapper.mapData("product", sourceData, customMapping);

		expect(mappedData[0].id).toBe(1);
		expect(mappedData[0].name).toBe("Product A");
		expect(mappedData[0].product_id).toBeUndefined();
		expect(mappedData[0].product_name).toBeUndefined();
	});
});