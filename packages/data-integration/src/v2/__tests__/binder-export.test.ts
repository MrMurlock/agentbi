import { describe, expect, test } from "bun:test";
import { assertSelectStatement, bindNamedParameters, OperationError } from "../index";

/**
 * AC: the binder and the SELECT guard are reachable ONLY through the public
 * barrel — the sanctioned surface extension. The binder's semantics one more
 * time, restated on the exported symbols so the export itself is pinned: what
 * leaves the package is exactly what the tool surface will import.
 */
describe("the public binder export", () => {
	test("AC: leaves ::casts, string literals and -- comments untouched amid :name binds", () => {
		const { sql, parameters } = bindNamedParameters(
			"SELECT end_time::DATE, ':not_a_param' AS label -- :skip\nWHERE start_time >= :start",
			{ start: "2025-01-01" },
		);

		expect(sql).toBe('SELECT end_time::DATE, \':not_a_param\' AS label -- :skip\nWHERE start_time >= ?');
		expect(parameters).toEqual(["2025-01-01"]);
	});

	test("AC: a missing value fails before execution", () => {
		expect(() => bindNamedParameters("SELECT :missing", {})).toThrow(OperationError);
		expect(() => bindNamedParameters("SELECT :missing", {})).toThrow(
			/Missing value for probe parameter ":missing"/,
		);
	});

	test("AC: repeated names bind each occurrence", () => {
		const { sql, parameters } = bindNamedParameters("SELECT :a WHERE x = :a", { a: 1 });

		expect(sql).toBe("SELECT ? WHERE x = ?");
		expect(parameters).toEqual([1, 1]);
	});

	test("AC: the SELECT guard rejects write-shaped and multi-statement input", () => {
		expect(() => assertSelectStatement("DELETE FROM t")).toThrow(/must be a single read-only SELECT statement/);
		expect(() => assertSelectStatement("SELECT 1; SELECT 2")).toThrow(/multiple statements are not allowed/);
		expect(() => assertSelectStatement("   ")).toThrow(/must not be empty/);
	});
});
