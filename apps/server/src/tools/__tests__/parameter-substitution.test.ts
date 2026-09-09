/**
 * Unit tests for Parameter Substitution Engine
 */

import { describe, it, expect, beforeEach } from "bun:test";
import { ParameterSubstitution, createParameterSubstitution } from "../parameter-substitution";
import type { KPIParameter } from "../../config/kpi.schema";

describe("ParameterSubstitution", () => {
	let parameterSubstitution: ParameterSubstitution;

	beforeEach(() => {
		parameterSubstitution = new ParameterSubstitution("YYYY-MM-DD", "America/Santiago");
	});

	describe("validateParameters", () => {
		it("should validate valid parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "start_date",
					type: "date",
					required: true,
					description: "Start date",
				},
				{
					name: "end_date",
					type: "date",
					required: true,
					description: "End date",
				},
			];

			const parameters = {
				start_date: "2024-01-01",
				end_date: "2024-01-31",
			};

			const result = parameterSubstitution.validateParameters(parameters, kpiParameters);

			expect(result.valid).toBe(true);
			expect(result.errors).toHaveLength(0);
			expect(result.missingParameters).toHaveLength(0);
			expect(result.invalidParameters).toHaveLength(0);
		});

		it("should detect missing required parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "start_date",
					type: "date",
					required: true,
					description: "Start date",
				},
				{
					name: "end_date",
					type: "date",
					required: true,
					description: "End date",
				},
			];

			const parameters = {
				start_date: "2024-01-01",
			};

			const result = parameterSubstitution.validateParameters(parameters, kpiParameters);

			expect(result.valid).toBe(false);
			expect(result.missingParameters).toContain("end_date");
		});

		it("should detect invalid parameter types", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "threshold",
					type: "number",
					required: true,
					description: "Threshold value",
				},
			];

			const parameters = {
				threshold: "not a number",
			};

			const result = parameterSubstitution.validateParameters(parameters, kpiParameters);

			expect(result.valid).toBe(false);
			expect(result.invalidParameters).toContain("threshold");
		});

		it("should detect unknown parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "start_date",
					type: "date",
					required: true,
					description: "Start date",
				},
			];

			const parameters = {
				start_date: "2024-01-01",
				unknown_param: "value",
			};

			const result = parameterSubstitution.validateParameters(parameters, kpiParameters);

			expect(result.valid).toBe(false);
			expect(result.invalidParameters).toContain("unknown_param");
		});

		it("should validate enum parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "status",
					type: "enum",
					required: true,
					description: "Status",
					values: ["active", "inactive", "pending"],
				},
			];

			const validParameters = { status: "active" };
			const invalidParameters = { status: "unknown" };

			const validResult = parameterSubstitution.validateParameters(validParameters, kpiParameters);
			const invalidResult = parameterSubstitution.validateParameters(invalidParameters, kpiParameters);

			expect(validResult.valid).toBe(true);
			expect(invalidResult.valid).toBe(false);
		});

		it("should apply default values for optional parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "start_date",
					type: "date",
					required: true,
					description: "Start date",
				},
				{
					name: "threshold",
					type: "number",
					required: false,
					default: 10,
					description: "Threshold value",
				},
			];

			const parameters = {
				start_date: "2024-01-01",
			};

			const result = parameterSubstitution.substituteParameters(
				"SELECT * FROM table WHERE date >= :start_date AND value > :threshold",
				parameters,
				kpiParameters,
			);

			expect(result.validation.valid).toBe(true);
			expect(result.parameters).toContain(10);
		});
	});

	describe("substituteParameters", () => {
		it("should substitute named parameters with positional parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "start_date",
					type: "date",
					required: true,
					description: "Start date",
				},
				{
					name: "end_date",
					type: "date",
					required: true,
					description: "End date",
				},
			];

			const sql = "SELECT * FROM sales WHERE date >= :start_date AND date <= :end_date";
			const parameters = {
				start_date: "2024-01-01",
				end_date: "2024-01-31",
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.sql).toContain("$1");
			expect(result.sql).toContain("$2");
			expect(result.sql).not.toContain(":start_date");
			expect(result.sql).not.toContain(":end_date");
			expect(result.parameters).toEqual(["2024-01-01", "2024-01-31"]);
		});

		it("should handle repeated parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "status",
					type: "enum",
					required: true,
					description: "Status",
					values: ["active", "inactive"],
				},
			];

			const sql = "SELECT * FROM table WHERE status = :status OR status = :status";
			const parameters = {
				status: "active",
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.parameters).toHaveLength(1);
			expect(result.sql).toContain("$1");
		});

		it("should format date parameters correctly", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "date",
					type: "date",
					required: true,
					description: "Date",
				},
			];

			const sql = "SELECT * FROM table WHERE date = :date";
			const parameters = {
				date: new Date("2024-01-15"),
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.parameters[0]).toBe("2024-01-15");
		});

		it("should format number parameters correctly", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "threshold",
					type: "number",
					required: true,
					description: "Threshold",
				},
			];

			const sql = "SELECT * FROM table WHERE value > :threshold";
			const parameters = {
				threshold: "100",
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.parameters[0]).toBe(100);
		});

		it("should handle boolean parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "active",
					type: "boolean",
					required: true,
					description: "Active status",
				},
			];

			const sql = "SELECT * FROM table WHERE active = :active";
			const parameters = {
				active: "true",
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.parameters[0]).toBe(true);
		});
	});

	describe("SQL injection prevention", () => {
		it("should prevent SQL injection through parameter substitution", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "name",
					type: "string",
					required: true,
					description: "Name",
				},
			];

			const sql = "SELECT * FROM table WHERE name = :name";
			const maliciousParameters = {
				name: "'; DROP TABLE table; --",
			};

			const result = parameterSubstitution.substituteParameters(sql, maliciousParameters, kpiParameters);

			// The malicious string should be passed as a parameter, not concatenated
			expect(result.sql).not.toContain("DROP TABLE");
			expect(result.parameters[0]).toBe("'; DROP TABLE table; --");
		});

		it("should handle special characters in parameters safely", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "query",
					type: "string",
					required: true,
					description: "Search query",
				},
			];

			const sql = "SELECT * FROM table WHERE name LIKE :query";
			const parameters = {
				query: "Robert'); DROP TABLE students;--",
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.sql).not.toContain("DROP TABLE");
			expect(result.parameters[0]).toBe("Robert'); DROP TABLE students;--");
		});
	});

	describe("edge cases", () => {
		it("should handle empty parameters", () => {
			const kpiParameters: KPIParameter[] = [];
			const sql = "SELECT * FROM table";
			const parameters = {};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.validation.valid).toBe(true);
			expect(result.parameters).toHaveLength(0);
		});

		it("should handle parameters with no placeholders in SQL", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "unused",
					type: "string",
					required: false,
					description: "Unused parameter",
				},
			];

			const sql = "SELECT * FROM table";
			const parameters = {
				unused: "value",
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.validation.valid).toBe(true);
			expect(result.parameters).toHaveLength(0);
		});

		it("should handle array parameters", () => {
			const kpiParameters: KPIParameter[] = [
				{
					name: "categories",
					type: "array",
					required: true,
					description: "Categories",
				},
			];

			const sql = "SELECT * FROM table WHERE category IN :categories";
			const parameters = {
				categories: ["A", "B", "C"],
			};

			const result = parameterSubstitution.substituteParameters(sql, parameters, kpiParameters);

			expect(result.validation.valid).toBe(true);
			expect(Array.isArray(result.parameters[0])).toBe(true);
		});
	});
});

describe("createParameterSubstitution", () => {
	it("should create a ParameterSubstitution instance with default settings", () => {
		const substitution = createParameterSubstitution();
		expect(substitution).toBeInstanceOf(ParameterSubstitution);
	});

	it("should create a ParameterSubstitution instance with custom settings", () => {
		const substitution = createParameterSubstitution("DD/MM/YYYY", "UTC");
		expect(substitution).toBeInstanceOf(ParameterSubstitution);
	});
});
