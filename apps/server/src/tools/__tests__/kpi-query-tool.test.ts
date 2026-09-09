/**
 * Unit tests for KPI Query Tool
 */

import { describe, it, expect, beforeEach } from "bun:test";
import { KPIQueryTool, createKPIQueryTool, getKPIQueryTool, resetKPIQueryTool, KPIQueryError } from "../kpi-query-tool";
import { resetKPILoader } from "../../config/kpi-loader";

describe("KPIQueryTool", () => {
	beforeEach(() => {
		resetKPIQueryTool();
		resetKPILoader();
	});

	it("should create a KPI query tool instance", () => {
		const tool = createKPIQueryTool();
		expect(tool).toBeInstanceOf(KPIQueryTool);
	});

	it("should get the global KPI query tool instance", () => {
		const tool1 = getKPIQueryTool();
		const tool2 = getKPIQueryTool();
		expect(tool1).toBe(tool2);
	});

	it("should reset the global KPI query tool instance", () => {
		const tool1 = getKPIQueryTool();
		resetKPIQueryTool();
		const tool2 = getKPIQueryTool();
		expect(tool1).not.toBe(tool2);
	});

	it("should throw KPIQueryError for non-existent KPI", async () => {
		const tool = createKPIQueryTool();
		
		await expect(tool.queryKPI("non_existent_kpi")).rejects.toThrow(KPIQueryError);
		await expect(tool.queryKPI("non_existent_kpi")).rejects.toThrow("KPI not found");
	});

	it("should set date format", () => {
		const tool = createKPIQueryTool();
		expect(() => tool.setDateFormat("DD/MM/YYYY")).not.toThrow();
	});

	it("should set time zone", () => {
		const tool = createKPIQueryTool();
		expect(() => tool.setTimeZone("UTC")).not.toThrow();
	});

	it("should return empty array for available KPIs when config not loaded", () => {
		const tool = createKPIQueryTool();
		const availableKPIs = tool.getAvailableKPIs();
		expect(availableKPIs).toEqual([]);
	});

	it("should return null for KPI definition when config not loaded", () => {
		const tool = createKPIQueryTool();
		const kpiDef = tool.getKPIDefinition("test_kpi");
		expect(kpiDef).toBeNull();
	});

	it("should return empty array for all KPI definitions when config not loaded", () => {
		const tool = createKPIQueryTool();
		const allKPIs = tool.getAllKPIDefinitions();
		expect(allKPIs).toEqual([]);
	});
});

describe("KPIQueryError", () => {
	it("should create KPI query error with code", () => {
		const error = new KPIQueryError("Test error", "TEST_ERROR");
		expect(error.message).toBe("Test error");
		expect(error.code).toBe("TEST_ERROR");
		expect(error.name).toBe("KPIQueryError");
	});

	it("should create KPI query error with details", () => {
		const details = { kpiId: "test_kpi" };
		const error = new KPIQueryError("Test error", "TEST_ERROR", details);
		expect(error.details).toEqual(details);
	});
});
