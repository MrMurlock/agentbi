/**
 * Unit tests for KPI Result Formatter
 */

import { describe, it, expect } from "bun:test";
import { KPIResultFormatter } from "../kpi-result-formatter";
import type { KPIDefinition } from "../../config/kpi.schema";

describe("KPIResultFormatter", () => {
	const formatter = new KPIResultFormatter();

	it("should format value output type", () => {
		const data = [{ value: 1000 }];
		const kpi: KPIDefinition = {
			id: "test_kpi",
			name: "Test KPI",
			description: "Test description",
			sqlQuery: "SELECT 1000 as value",
			outputFormat: "value",
			visualizationType: "card",
			unit: "$",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.kpiId).toBe("test_kpi");
		expect(result.data).toBe(1000);
		expect(result.outputFormat).toBe("value");
		expect(result.unit).toBe("$");
	});

	it("should format timeSeries output type", () => {
		const data = [
			{ period: "2024-01-01", revenue: 1000 },
			{ period: "2024-01-02", revenue: 1500 },
			{ period: "2024-01-03", revenue: 2000 },
		];
		const kpi: KPIDefinition = {
			id: "sales_revenue",
			name: "Sales Revenue",
			description: "Sales revenue over time",
			sqlQuery: "SELECT period, revenue FROM sales",
			outputFormat: "timeSeries",
			visualizationType: "line",
			unit: "$",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.kpiId).toBe("sales_revenue");
		expect(result.outputFormat).toBe("timeSeries");
		const timeSeriesData = result.data as { periods: string[]; values: number[]; metadata?: unknown[] };
		expect(timeSeriesData.periods).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
		expect(timeSeriesData.values).toEqual([1000, 1500, 2000]);
	});

	it("should format ranking output type", () => {
		const data = [
			{ product: "Product A", sales: 5000 },
			{ product: "Product B", sales: 3000 },
			{ product: "Product C", sales: 2000 },
		];
		const kpi: KPIDefinition = {
			id: "product_ranking",
			name: "Product Ranking",
			description: "Products ranked by sales",
			sqlQuery: "SELECT product, sales FROM products",
			outputFormat: "ranking",
			visualizationType: "bar",
			unit: "$",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.kpiId).toBe("product_ranking");
		expect(result.outputFormat).toBe("ranking");
		const rankingData = result.data as { items: Array<{ label: string; value: number; rank: number }> };
		expect(rankingData.items).toHaveLength(3);
		expect(rankingData.items[0].label).toBe("Product A");
		expect(rankingData.items[0].rank).toBe(1);
		expect(rankingData.items[0].value).toBe(5000);
	});

	it("should format breakdown output type", () => {
		const data = [
			{ category: "Electronics", value: 5000 },
			{ category: "Clothing", value: 3000 },
			{ category: "Food", value: 2000 },
		];
		const kpi: KPIDefinition = {
			id: "category_breakdown",
			name: "Category Breakdown",
			description: "Sales by category",
			sqlQuery: "SELECT category, value FROM sales",
			outputFormat: "breakdown",
			visualizationType: "pie",
			unit: "$",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.kpiId).toBe("category_breakdown");
		expect(result.outputFormat).toBe("breakdown");
		const breakdownData = result.data as { total: number; categories: Array<{ label: string; value: number; percentage: number }> };
		expect(breakdownData.total).toBe(10000);
		expect(breakdownData.categories[0].percentage).toBe(50);
	});

	it("should format distribution output type", () => {
		const data = [
			{ value: 10 },
			{ value: 20 },
			{ value: 30 },
			{ value: 40 },
			{ value: 50 },
		];
		const kpi: KPIDefinition = {
			id: "value_distribution",
			name: "Value Distribution",
			description: "Distribution of values",
			sqlQuery: "SELECT value FROM data",
			outputFormat: "distribution",
			visualizationType: "histogram",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.kpiId).toBe("value_distribution");
		expect(result.outputFormat).toBe("distribution");
		const distributionData = result.data as { summary: { mean: number; median: number; min: number; max: number; count: number } };
		expect(distributionData.summary.mean).toBe(30);
		expect(distributionData.summary.median).toBe(30);
		expect(distributionData.summary.min).toBe(10);
		expect(distributionData.summary.max).toBe(50);
		expect(distributionData.summary.count).toBe(5);
	});

	it("should format comparison output type", () => {
		const data = [
			{
				current_revenue: 15000,
				previous_revenue: 10000,
			},
			{
				current_revenue: 12000,
				previous_revenue: 8000,
			},
		];
		const kpi: KPIDefinition = {
			id: "revenue_comparison",
			name: "Revenue Comparison",
			description: "Revenue comparison between periods",
			sqlQuery: "SELECT current_revenue, previous_revenue FROM comparison",
			outputFormat: "comparison",
			visualizationType: "grouped_bar",
			unit: "$",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.kpiId).toBe("revenue_comparison");
		expect(result.outputFormat).toBe("comparison");
		const comparisonData = result.data as {
			current: { label: string; value: number };
			previous: { label: string; value: number };
			change: { absolute: number; percentage: number; direction: string };
		};
		expect(comparisonData.current.value).toBe(15000);
		expect(comparisonData.previous.value).toBe(10000);
		expect(comparisonData.change.absolute).toBe(5000);
		expect(comparisonData.change.percentage).toBe(50);
		expect(comparisonData.change.direction).toBe("up");
	});

	it("should format table output type", () => {
		const data = [
			{ id: 1, name: "Item 1", value: 100 },
			{ id: 2, name: "Item 2", value: 200 },
		];
		const kpi: KPIDefinition = {
			id: "detailed_table",
			name: "Detailed Table",
			description: "Detailed tabular data",
			sqlQuery: "SELECT id, name, value FROM items",
			outputFormat: "table",
			visualizationType: "table",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.kpiId).toBe("detailed_table");
		expect(result.outputFormat).toBe("table");
		expect(result.data).toEqual(data);
	});

	it("should handle empty data", () => {
		const data: Record<string, unknown>[] = [];
		const kpi: KPIDefinition = {
			id: "empty_kpi",
			name: "Empty KPI",
			description: "KPI with no data",
			sqlQuery: "SELECT * FROM table WHERE 1=0",
			outputFormat: "value",
			visualizationType: "card",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.data).toBeNull();
		expect(result.metadata.rowCount).toBe(0);
	});

	it("should include metadata in result", () => {
		const data = [{ value: 1000 }];
		const kpi: KPIDefinition = {
			id: "test_kpi",
			name: "Test KPI",
			description: "Test description",
			sqlQuery: "SELECT 1000 as value",
			outputFormat: "value",
			visualizationType: "card",
		};

		const result = formatter.formatResult(data, kpi);

		expect(result.metadata).toBeDefined();
		expect(result.metadata.rowCount).toBe(1);
		expect(result.metadata.columnCount).toBe(1);
		expect(result.metadata.timestamp).toBeDefined();
		expect(result.metadata.processingTimeMs).toBeGreaterThanOrEqual(0);
	});

	it("should format value with unit", () => {
		expect(formatter.formatValueWithUnit(1000, "$")).toBe("$1,000");
		expect(formatter.formatValueWithUnit(25.5, "%")).toBe("25.50%");
		expect(formatter.formatValueWithUnit(100, "units")).toBe("100 units");
		expect(formatter.formatValueWithUnit(1000)).toBe("1,000");
	});
});
