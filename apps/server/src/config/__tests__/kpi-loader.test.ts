/**
 * Tests for KPI Configuration Loader
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { join } from "path";
import { getKPILoader, resetKPILoader } from "../kpi-loader";
import { VisualizationValidator } from "../visualization-mapping";

describe("KPI Configuration Loader", () => {
	let loader: ReturnType<typeof getKPILoader>;

	beforeAll(async () => {
		resetKPILoader();
		// Provide explicit path to the config file (from src/config/__tests__ to config/kpis/)
		const configPath = join(__dirname, "..", "..", "..", "config", "kpis", "kpi-config.yaml");
		loader = getKPILoader(configPath);
		await loader.load();
	});

	it("should load configuration successfully", () => {
		const config = loader.getConfiguration();
		expect(config).not.toBeNull();
		expect(config?.version).toBe("1.0.0");
	});

	it("should have all 6 subagents", () => {
		const subagents = loader.getSubagents();
		const subagentIds = Object.keys(subagents);
		
		expect(subagentIds).toHaveLength(6);
		expect(subagentIds).toContain("comercial");
		expect(subagentIds).toContain("rentabilidad");
		expect(subagentIds).toContain("inventario");
		expect(subagentIds).toContain("abastecimiento");
		expect(subagentIds).toContain("fulfillment");
		expect(subagentIds).toContain("devoluciones");
	});

	it("should have correct KPI counts per subagent", () => {
		const comercial = loader.getSubagent("comercial");
		expect(comercial?.kpis).toHaveLength(2);

		const rentabilidad = loader.getSubagent("rentabilidad");
		expect(rentabilidad?.kpis).toHaveLength(2);

		const inventario = loader.getSubagent("inventario");
		expect(inventario?.kpis).toHaveLength(5);

		const abastecimiento = loader.getSubagent("abastecimiento");
		expect(abastecimiento?.kpis).toHaveLength(2);

		const fulfillment = loader.getSubagent("fulfillment");
		expect(fulfillment?.kpis).toHaveLength(2);

		const devoluciones = loader.getSubagent("devoluciones");
		expect(devoluciones?.kpis).toHaveLength(2);
	});

	it("should have total of 15 KPIs", () => {
		const allKPIs = loader.getAllKPIs();
		expect(allKPIs).toHaveLength(15);
	});

	it("should find KPI by ID", () => {
		const salesRevenue = loader.getKPIById("sales_revenue");
		expect(salesRevenue).not.toBeNull();
		expect(salesRevenue?.name).toBe("Sales Revenue");
		expect(salesRevenue?.outputFormat).toBe("timeSeries");
		expect(salesRevenue?.visualizationType).toBe("line");
	});

	it("should return null for non-existent KPI", () => {
		const nonExistent = loader.getKPIById("non_existent_kpi");
		expect(nonExistent).toBeNull();
	});

	it("should get KPIs by subagent", () => {
		const comercialKPIs = loader.getKPIsBySubagent("comercial");
		expect(comercialKPIs).toHaveLength(2);
		expect(comercialKPIs[0]?.id).toBe("sales_revenue");
		expect(comercialKPIs[1]?.id).toBe("sales_growth");
	});

	it("should get KPIs by tag", () => {
		const salesKPIs = loader.getKPIsByTag("sales");
		expect(salesKPIs.length).toBeGreaterThan(0);
		
		const commercialKPIs = loader.getKPIsByTag("commercial");
		expect(commercialKPIs.length).toBeGreaterThan(0);
	});

	it("should get KPIs by visualization type", () => {
		const lineCharts = loader.getKPIsByVisualizationType("line");
		expect(lineCharts.length).toBeGreaterThan(0);
		
		const barCharts = loader.getKPIsByVisualizationType("bar");
		expect(barCharts.length).toBeGreaterThan(0);
	});

	it("should get KPIs by output format", () => {
		const timeSeriesKPIs = loader.getKPIsByOutputFormat("timeSeries");
		expect(timeSeriesKPIs.length).toBeGreaterThan(0);
		
		const rankingKPIs = loader.getKPIsByOutputFormat("ranking");
		expect(rankingKPIs.length).toBeGreaterThan(0);
	});
});

describe("Visualization Validator", () => {
	it("should validate visualization types", () => {
		expect(VisualizationValidator.isValidVisualizationType("line")).toBe(true);
		expect(VisualizationValidator.isValidVisualizationType("bar")).toBe(true);
		expect(VisualizationValidator.isValidVisualizationType("invalid_type")).toBe(false);
	});

	it("should validate compatibility between visualization and output format", () => {
		const result1 = VisualizationValidator.validateCompatibility("line", "timeSeries");
		expect(result1.valid).toBe(true);

		const result2 = VisualizationValidator.validateCompatibility("pie", "timeSeries");
		expect(result2.valid).toBe(false);
		expect(result2.errors.length).toBeGreaterThan(0);
	});

	it("should get compatible visualizations for output format", () => {
		const timeSeriesVisualizations = VisualizationValidator.getCompatibleVisualizations("timeSeries");
		expect(timeSeriesVisualizations).toContain("line");
		expect(timeSeriesVisualizations).toContain("area");
	});

	it("should validate data requirements", () => {
		const result1 = VisualizationValidator.validateDataRequirements(
			"line",
			10,
			false,
			true,
			true,
		);
		expect(result1.valid).toBe(true);

		const result2 = VisualizationValidator.validateDataRequirements(
			"line",
			1,
			false,
			false,
			true,
		);
		expect(result2.valid).toBe(false);
	});

	it("should get visualization definition", () => {
		const definition = VisualizationValidator.getVisualizationDefinition("line");
		expect(definition.type).toBe("line");
		expect(definition.name).toBe("Line Chart");
		expect(definition.compatibility.compatibleFormats).toContain("timeSeries");
	});

	it("should get chart configuration", () => {
		const chartConfig = VisualizationValidator.getChartConfig("line");
		expect(chartConfig.library).toBe("recharts");
		expect(chartConfig.chartType).toBe("LineChart");
		expect(chartConfig.requiredFields).toContain("period");
		expect(chartConfig.requiredFields).toContain("value");
	});
});