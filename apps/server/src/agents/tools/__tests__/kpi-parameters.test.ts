/**
 * The per-KPI parameter bag: validation, defaults, enum membership, and the
 * canonical failure rows. No facade, no engine — the bag is the whole subject;
 * what happens to the validated values afterwards is `bindNamedParameters`'s
 * test (packages/data-integration) and the kpi-tools suite's.
 */

import { describe, expect, test } from "bun:test";
import type { KPIDefinition } from "config";
import { coerceParameters } from "../kpi-parameters";
import { ToolInputParsingError } from "../errors";

/** A KPI whose declared parameters mirror the committed config fixtures' shapes. */
function kpiWith(
	parameters: KPIDefinition["parameters"],
	overrides: Partial<KPIDefinition> = {},
): KPIDefinition {
	return {
		id: "sales_by_channel",
		domain: "comercial",
		name: "Sales by Channel",
		description: "d",
		sqlQuery: "SELECT channel, SUM(amount) FROM sales_order WHERE channel = :channel AND day >= :start AND day <= :end",
		outputFormat: "ranking",
		visualizationType: "bar",
		...overrides,
		parameters,
	};
}

describe("coerceParameters — the declared bag", () => {
	test("valid values come back as supplied, and the bag is typed per declaration", () => {
		const kpi = kpiWith([
			{ name: "channel", type: "enum", required: true, values: ["ONLINE", "STORE"] },
			{ name: "start", type: "date", required: true },
			{ name: "end", type: "date", required: true },
			{ name: "min_amount", type: "number", required: false },
			{ name: "flagged", type: "boolean", required: false },
			{ name: "codes", type: "array", required: false },
		]);

		const values = coerceParameters(kpi, {
			channel: "ONLINE",
			start: "2025-01-01",
			end: "2025-03-31",
			min_amount: 10.5,
			flagged: true,
			codes: ["a", 2],
		});

		expect(values).toEqual({
			channel: "ONLINE",
			start: "2025-01-01",
			end: "2025-03-31",
			min_amount: 10.5,
			flagged: true,
			codes: ["a", 2],
		});
	});

	test("a declared default fills an absent optional AFTER validation", () => {
		const kpi = kpiWith([
			{ name: "channel", type: "enum", required: false, values: ["ONLINE", "STORE"], default: "ONLINE" },
		]);

		const values = coerceParameters(kpi, {});
		expect(values).toEqual({ channel: "ONLINE" });

		// A supplied value still wins over the default, and the checked shape is the
		// KPI's, not the default's.
		const overridden = coerceParameters(kpi, { channel: "STORE" });
		expect(overridden).toEqual({ channel: "STORE" });
	});

	test("a KPI with no declared parameters rejects any supplied key", () => {
		const kpi = kpiWith([]);

		expect(() => coerceParameters(kpi, { day: "2025-01-01" })).toThrow(ToolInputParsingError);
		expect(() => coerceParameters(kpi, { day: "2025-01-01" })).toThrow(
			"KPI 'sales_by_channel' declares no parameters. Supplied keys: day.",
		);
		expect(coerceParameters(kpi, undefined)).toEqual({});
	});

	test("an unknown supplied key is the expectation row, naming the whole bag and the supplied keys", () => {
		const kpi = kpiWith([
			{ name: "channel", type: "enum", required: true, values: ["ONLINE", "STORE"] },
			{ name: "start", type: "date", required: true },
		]);

		expect(() => coerceParameters(kpi, { chanel: "ONLINE", start: "2025-01-01" })).toThrow(
			"KPI 'sales_by_channel' expects: channel: enum (required), start: date (required). " +
				"Supplied keys: chanel, start.",
		);
	});

	test("a missing required key is the expectation row, without a Supplied-keys clause when nothing arrives", () => {
		const kpi = kpiWith([
			{ name: "channel", type: "enum", required: true, values: ["ONLINE", "STORE"] },
			{ name: "start", type: "date", required: true },
		]);

		expect(() => coerceParameters(kpi, {})).toThrow(
			"KPI 'sales_by_channel' expects: channel: enum (required), start: date (required).",
		);
	});

	test("an out-of-set enum is the enum row, naming the declared values", () => {
		const kpi = kpiWith([{ name: "channel", type: "enum", required: true, values: ["ONLINE", "STORE"] }]);

		expect(() => coerceParameters(kpi, { channel: "WHATSAPP" })).toThrow(
			"Parameter 'channel' must be one of: ONLINE, STORE.",
		);
	});

	test("a wrong-shaped value names the field and the declared shape", () => {
		const kpi = kpiWith([{ name: "min_amount", type: "number", required: true }]);

		expect(() => coerceParameters(kpi, { min_amount: "ten" })).toThrow(/Parameter 'min_amount'/);
	});

	test("a dateRange is an object with start and end, and is neither a string nor a list", () => {
		const kpi = kpiWith([{ name: "window", type: "dateRange", required: true }]);

		expect(coerceParameters(kpi, { window: { start: "2025-01-01", end: "2025-01-31" } })).toEqual({
			window: { start: "2025-01-01", end: "2025-01-31" },
		});
		expect(() => coerceParameters(kpi, { window: "2025" })).toThrow(/Parameter 'window'/);
	});
});
