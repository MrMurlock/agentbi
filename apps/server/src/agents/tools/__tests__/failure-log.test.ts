/**
 * The `[tool-fail]` line: formatting, escaping, capping, and the no-throw
 * guarantee. Only console.error may ever carry it — the stdout discipline is
 * load-bearing — so the identity fields fall back to `-` and a helper blowup is
 * swallowed inside the helper itself.
 */

import { describe, expect, jest, spyOn, test } from "bun:test";
import { flattenDetail, logToolFailure } from "../failure-log";

describe("failure-log", () => {
	test("the line carries the full shape: iso timestamp, kind, tool, call, emitter, detail", () => {
		const error = spyOn(console, "error").mockImplementation(() => {});
		try {
			logToolFailure({
				kind: "validation",
				tool: "get_kpi",
				callId: "call-1",
				emitter: "analista",
				detail: "kpiId: too short",
			});
			const line = error.mock.calls[0]?.[0];
			expect(typeof line).toBe("string");
			expect(line).toMatch(/^\[tool-fail\] \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
			expect(line).toContain("kind=validation");
			expect(line).toContain("tool=get_kpi");
			expect(line).toContain("call=call-1");
			expect(line).toContain("emitter=analista");
			expect(line).toContain("detail=kpiId: too short");
		} finally {
			error.mockRestore();
		}
	});

	test("absent identity fields degrade to `-` — never invented", () => {
		const error = spyOn(console, "error").mockImplementation(() => {});
		try {
			logToolFailure({ kind: "run", detail: "boom" });
			const line = error.mock.calls[0]?.[0] as string;
			expect(line).toContain("tool=-");
			expect(line).toContain("call=-");
			expect(line).toContain("emitter=-");
			expect(line).toContain("detail=boom");
		} finally {
			error.mockRestore();
		}
	});

	test("newlines (and other controls) are escaped: the detail stays one line", () => {
		const multi = "first line\nsecond\rthird\tfourth";
		expect(flattenDetail(multi)).toBe("first line\\nsecond\\rthird\\tfourth");
		expect(flattenDetail(multi)).not.toMatch(/[\n\r\t]/);
	});

	test("the detail is capped near 300 characters", () => {
		const long = "x".repeat(1000);
		expect(flattenDetail(long).length).toBeLessThanOrEqual(301);
		expect(flattenDetail(long)).toContain("…");
		// At the cap: exactly 300 plus the ellipsis marker.
		expect(flattenDetail(long)).toHaveLength(301);
	});

	test("backslashes escape first, so a detail containing '\\n' literally stays unambiguous", () => {
		expect(flattenDetail("a\\nb")).toBe("a\\\\nb");
	});

	test("a throwing console.error is swallowed — logging never becomes a second failure lane", () => {
		const error = spyOn(console, "error").mockImplementation(() => {
			throw new Error("broken channel");
		});
		try {
			expect(() => logToolFailure({ kind: "execution", tool: "t", detail: "d" })).not.toThrow();
			expect(error).toHaveBeenCalledTimes(1);
		} finally {
			error.mockRestore();
		}
	});
});
