/**
 * The slice-4 unit case the card asked for: "unit case over the binding
 * decision logic (flag on/off)". `mockApiEnabled` is pure, so the four
 * combinations of the DEV gate and the localStorage flag are pinned without
 * ever importing the binding (whose module init runs `import.meta.env` /
 * `localStorage` — browser build inputs, never a test's).
 */

import { describe, expect, test } from "bun:test";
import { MOCK_FLAG_STORAGE_KEY, mockApiEnabled } from "./mock-flag.js";

describe("the binding's mock-switch decision", () => {
	test("DEV + flag '1' → the mock fills the seam", () => {
		expect(mockApiEnabled(true, "1")).toBe(true);
	});

	test("DEV without the flag stays fully real", () => {
		expect(mockApiEnabled(true, null)).toBe(false);
	});

	test("any non-'1' value is off — no truthy guessing", () => {
		for (const flag of [null, "", "0", "true", "1 ", "yes"]) {
			expect(mockApiEnabled(true, flag)).toBe(false);
		}
	});

	test("the flag cannot re-enable the mock in a PROD build", () => {
		expect(mockApiEnabled(false, "1")).toBe(false);
	});

	test("the card's key spelling is `agentbi.mock`, exactly", () => {
		expect(MOCK_FLAG_STORAGE_KEY).toBe("agentbi.mock");
	});
});
