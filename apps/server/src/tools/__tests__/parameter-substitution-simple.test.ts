/**
 * Simple unit tests for Parameter Substitution Engine
 */

import { describe, it, expect, beforeEach } from "bun:test";
import { ParameterSubstitution } from "../parameter-substitution";
import type { KPIParameter } from "../../config/kpi.schema";

describe("ParameterSubstitution (Simple)", () => {
	let parameterSubstitution: ParameterSubstitution;

	beforeEach(() => {
		parameterSubstitution = new ParameterSubstitution("YYYY-MM-DD", "America/Santiago");
	});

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
	});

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
});
