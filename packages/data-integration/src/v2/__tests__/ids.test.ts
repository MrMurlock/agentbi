import { describe, expect, test } from "bun:test";
import { canonicalize, deriveReferenceId } from "../kernel/ids";
import { OperationError } from "../kernel/errors";

describe("canonicalize", () => {
	test("sorts object keys regardless of insertion order", () => {
		const a = canonicalize({ b: 1, a: 2 });
		const b = canonicalize({ a: 2, b: 1 });
		expect(a).toBe(b);
		expect(a).toBe('{"a":2,"b":1}');
	});

	test("sorts keys recursively in nested objects", () => {
		const a = canonicalize({ outer: { z: 1, y: { c: 3, b: 2 } } });
		const b = canonicalize({ outer: { y: { b: 2, c: 3 }, z: 1 } });
		expect(a).toBe(b);
	});

	test("preserves array order (arrays are semantically ordered)", () => {
		expect(canonicalize([3, 1, 2])).not.toBe(canonicalize([1, 2, 3]));
		expect(canonicalize([3, 1, 2])).toBe("[3,1,2]");
	});

	test("drops undefined properties but preserves null", () => {
		expect(canonicalize({ a: undefined, b: null })).toBe('{"b":null}');
	});

	test("rejects non-JSON-safe values", () => {
		expect(() => canonicalize({ fn: () => {} })).toThrow(OperationError);
		expect(() => canonicalize(NaN)).toThrow(OperationError);
		expect(() => canonicalize(Infinity)).toThrow(OperationError);
		expect(() => canonicalize(10n)).toThrow(OperationError);
		expect(() => canonicalize(Symbol("s"))).toThrow(OperationError);
	});
});

describe("deriveReferenceId", () => {
	const filterOp = { kind: "filter" as const, conditions: [{ field: "price", operator: "gt" as const, value: 10 }] };

	test("is deterministic: identical derivation yields identical id", () => {
		const first = deriveReferenceId(["base1"], filterOp);
		const second = deriveReferenceId(["base1"], filterOp);
		expect(first).toBe(second);
		expect(first.startsWith("ref_")).toBe(true);
	});

	test("changes when the operation changes", () => {
		const base = deriveReferenceId(["base1"], filterOp);
		const changedValue = deriveReferenceId(["base1"], {
			kind: "filter",
			conditions: [{ field: "price", operator: "gt", value: 11 }],
		});
		const changedField = deriveReferenceId(["base1"], {
			kind: "filter",
			conditions: [{ field: "cost", operator: "gt", value: 10 }],
		});
		const changedKind = deriveReferenceId(["base1"], { kind: "sample", size: 10, method: "first" });
		expect(new Set([base, changedValue, changedField, changedKind]).size).toBe(4);
	});

	test("changes when parents change and preserves parent order semantics", () => {
		const left = deriveReferenceId(["a", "b"], { kind: "join", joinType: "inner", on: [] });
		const right = deriveReferenceId(["b", "a"], { kind: "join", joinType: "inner", on: [] });
		expect(left).not.toBe(right);
	});

	test("collapses identical parameter maps regardless of key order", () => {
		const first = deriveReferenceId(["base1"], {
			kind: "query",
			sql: "SELECT * FROM t WHERE a = ? AND b = ?",
			parameters: [{ a: 1, b: 2 }],
		});
		const second = deriveReferenceId(["base1"], {
			kind: "query",
			sql: "SELECT * FROM t WHERE a = ? AND b = ?",
			parameters: [{ b: 2, a: 1 }],
		});
		expect(first).toBe(second);
	});
});
