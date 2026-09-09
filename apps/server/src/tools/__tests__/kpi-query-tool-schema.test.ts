/**
 * Unit tests for KPI Query Tool Schema
 */

import { describe, it, expect } from "bun/test";
import { queryKPITool, parseKPIQueryResult, isKPIQueryError, getKPIQueryErrorMessage } from "../kpi-query-tool.schema";
import { QueryKPIInputSchema } from "../kpi-query-tool.schema";

describe("QueryKPIInputSchema", () => {
	it("should validate valid input", () => {
		const validInput = {
			kpiId: "sales_revenue",
			parameters: {
				start_date: "2024-01-01",
				end_date: "2024-01-31",
			},
		};

		const result = QueryKPIInputSchema.safeParse(validInput);
		expect(result.success).toBe(true);
	});

	it("should validate input without parameters", () => {
		const validInput = {
			kpiId: "inventory_level",
		};

		const result = QueryKPIInputSchema.safeParse(validInput);
		expect(result.success).toBe(true);
	});

	it("should reject input without kpiId", () => {
		const invalidInput = {
			parameters: {
				start_date: "2024-01-01",
			},
		};

		const result = QueryKPIInputSchema.safeParse(invalidInput);
		expect(result.success).toBe(false);
	});

	it("should accept empty parameters object", () => {
		const validInput = {
			kpiId: "test_kpi",
			parameters: {},
		};

		const result = QueryKPIInputSchema.safeParse(validInput);
		expect(result.success).toBe(true);
	});
});

describe("queryKPITool", () => {
	it("should be a LangChain tool", () => {
		expect(queryKPITool).toBeDefined();
		expect(queryKPITool.name).toBe("query_kpi");
		expect(queryKPITool.description).toBeDefined();
	});

	it("should have a tool schema", () => {
		expect(queryKPITool.schema).toBeDefined();
	});
});

describe("parseKPIQueryResult", () => {
	it("should parse valid JSON result", () => {
		const validResult = JSON.stringify({
			kpiId: "test_kpi",
			kpiName: "Test KPI",
			data: { value: 1000 },
		});

		const parsed = parseKPIQueryResult(validResult);
		expect(parsed).not.toBeNull();
		expect(parsed?.kpiId).toBe("test_kpi");
	});

	it("should return null for invalid JSON", () => {
		const invalidResult = "not valid json";
		const parsed = parseKPIQueryResult(invalidResult);
		expect(parsed).toBeNull();
	});
});

describe("isKPIQueryError", () => {
	it("should detect error results", () => {
		const errorResult = JSON.stringify({
			error: "KPI not found",
			kpiId: "test_kpi",
		});

		expect(isKPIQueryError(errorResult)).toBe(true);
	});

	it("should not detect non-error results", () => {
		const successResult = JSON.stringify({
			kpiId: "test_kpi",
			data: { value: 1000 },
		});

		expect(isKPIQueryError(successResult)).toBe(false);
	});

	it("should return false for invalid JSON", () => {
		const invalidResult = "not valid json";
		expect(isKPIQueryError(invalidResult)).toBe(false);
	});
});

describe("getKPIQueryErrorMessage", () => {
	it("should extract error message from error result", () => {
		const errorResult = JSON.stringify({
			error: "KPI not found",
			kpiId: "test_kpi",
		});

		const errorMessage = getKPIQueryErrorMessage(errorResult);
		expect(errorMessage).toBe("KPI not found");
	});

	it("should return null for non-error result", () => {
		const successResult = JSON.stringify({
			kpiId: "test_kpi",
			data: { value: 1000 },
		});

		const errorMessage = getKPIQueryErrorMessage(successResult);
		expect(errorMessage).toBeNull();
	});

	it("should return null for invalid JSON", () => {
		const invalidResult = "not valid json";
		const errorMessage = getKPIQueryErrorMessage(invalidResult);
		expect(errorMessage).toBeNull();
	});
});
