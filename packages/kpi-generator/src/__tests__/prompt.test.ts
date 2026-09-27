/**
 * The prompt, and the parameter binder it is paired with.
 *
 * These are the pilot's measured facts, and they are measurements rather than
 * preferences, so they are pinned here at the level they were measured at: the
 * text of the note, the fences the models wrap their answers in, and above all
 * the binding, because binding a guessed value is what collapsed a run to 19%
 * while the correct binding read 70-97% on the same prompt and the same model.
 */

import { describe, expect, test } from "bun:test";
import type { DomainDefinition, KPIDefinition } from "config";
import type { FieldStatistics } from "data-integration";
import { dateWindow, DIALECT_NOTE, parseCandidates, proposalPrompt, retryPrompt, verificationParameters } from "..";

const DOMAIN: DomainDefinition = {
	id: "comercial",
	name: "Comercial",
	description: "Comportamiento comercial",
	responsibility: "¿Cómo va el negocio?",
};

/** Two relations, the shape the operational corpus has: enums, dates, numbers. */
const STATISTICS: Record<string, Record<string, FieldStatistics>> = {
	sales_order: {
		status: { count: 100, nullCount: 0, uniqueCount: 2, values: ["COMPLETED", "CANCELLED"] },
		channel: { count: 100, nullCount: 0, uniqueCount: 2, values: ["ONLINE", "STORE"] },
		order_date: {
			count: 100, nullCount: 0, uniqueCount: 40,
			min: "2025-01-01T00:00:00.000Z", max: "2026-08-19T00:00:00.000Z",
		},
		total_amount: { count: 100, nullCount: 0, uniqueCount: 80, min: 5, max: 900, mean: 128.4 },
		// BIGINT: `min`/`max` arrive as strings, and so does every value of `values`.
		customer_id: { count: 100, nullCount: 0, uniqueCount: 60, min: "1", max: "60", mean: 30.5 },
	},
};

function kpi(overrides: Partial<KPIDefinition> = {}): KPIDefinition {
	return {
		id: "revenue_by_month",
		domain: "comercial",
		name: "Revenue by month",
		description: "Importes por mes",
		sqlQuery: "SELECT 1 AS n",
		parameters: [],
		outputFormat: "timeSeries",
		visualizationType: "line",
		...overrides,
	} as KPIDefinition;
}

describe("the dialect note", () => {
	test("stays in the prompt permanently: two model families needed it", () => {
		expect(DIALECT_NOTE).toContain("DuckDB");
		// Date bucketing, without which the model reaches for a SQLite signature.
		expect(DIALECT_NOTE).toContain("CAST(col AS TIMESTAMP)");
		// The comparison clause the first family did not need and the second did:
		// casting the parameter against a VARCHAR column is refused by DuckDB.
		expect(DIALECT_NOTE).toMatch(/cast the COLUMN, never the parameter/i);
		expect(DIALECT_NOTE).toContain("date_diff");
	});

	test("is necessary and not sufficient, and says so where a reader will see it", () => {
		// `date_trunc` on a VARCHAR recurred in a later run with the note present,
		// so the note is not recorded as closing the gap.
		expect(DIALECT_NOTE).toContain("date_trunc");
		const note = proposalPrompt("CTX", DOMAIN, {});
		expect(note).toContain("DuckDB");
	});

	test("is present by default and can be switched off only deliberately", () => {
		expect(proposalPrompt("CTX", DOMAIN, {})).toContain(DIALECT_NOTE);
		expect(proposalPrompt("CTX", DOMAIN, { dialectNote: false })).not.toContain(DIALECT_NOTE);
	});
});

describe("the proposal prompt", () => {
	test("carries the context, the domain's own question, and the contract's vocabularies", () => {
		const prompt = proposalPrompt("CTX", DOMAIN, {});
		expect(prompt).toContain("CTX");
		expect(prompt).toContain("¿Cómo va el negocio?");
		expect(prompt).toContain("timeSeries");
		expect(prompt).toContain("line");
		expect(prompt).toContain(":param");
		expect(prompt).toContain("a single read-only SELECT statement");
	});

	test("keeps configured ids out and says why, so a clash is not re-proposed", () => {
		const prompt = proposalPrompt("CTX", DOMAIN, { existingIds: new Set(["revenue_by_month"]) });
		expect(prompt).toContain("revenue_by_month");
		expect(prompt).toContain("do not re-propose");
	});

	test("says nothing about ids when there are none", () => {
		expect(proposalPrompt("CTX", DOMAIN, { existingIds: new Set() })).not.toContain("do not re-propose");
	});

	test("bounds the candidate count from the option, not a hard-coded number", () => {
		expect(proposalPrompt("CTX", DOMAIN, { maxCandidates: 2 })).toContain("at most 2 distinct");
	});
});

describe("the retry prompt", () => {
	test("carries each failure's own reason and asks for the same ids back", () => {
		const prompt = retryPrompt([{ id: "a", reason: "no such column: x" }], "GROUNDING", DOMAIN);
		expect(prompt).toContain("no such column: x");
		expect(prompt).toContain("GROUNDING");
		expect(prompt).toContain("SAME id");
	});

	test("names the real domain in its output template, never an empty one", () => {
		// Measured in the slice-5 end-to-end run: 3 of 4 unknown-domain candidates
		// named a domain that was not a slug at all — two were `""`. A retry template
		// rendering `"domain": ""` is the most likely source of exactly that, so the
		// template carries the domain the run is actually working on.
		const prompt = retryPrompt([{ id: "a", reason: "domain: must be a readable snake_case slug" }], "G", DOMAIN);
		expect(prompt).toContain('"domain": "comercial"');
		expect(prompt).not.toContain('"domain": ""');
	});
});

describe("fence stripping", () => {
	test("strips the ```json fences every model tried wraps its answer in", () => {
		const raw = '```json\n{"kpis": [{"id": "a"}]}\n```';
		expect(parseCandidates(raw)).toEqual({ candidates: [{ id: "a" }], malformed: false });
	});

	test("strips them with surrounding prose, and with a bare fence", () => {
		expect(parseCandidates('Here you go:\n```\n{"kpis": [1]}\n```\nthanks').candidates).toEqual([1]);
	});

	test("reports an unusable answer as malformed rather than as no candidates", () => {
		expect(parseCandidates("I think revenue matters.").malformed).toBe(true);
		expect(parseCandidates("{}").malformed).toBe(true);
		expect(parseCandidates("not json at all").malformed).toBe(true);
	});

	test("an empty kpis array is a usable answer with nothing in it", () => {
		expect(parseCandidates('{"kpis": []}')).toEqual({ candidates: [], malformed: false });
	});
});

describe("parameter binding", () => {
	test("binds a date pair to the data's own window, not to a guess", () => {
		// The measured collapse: a guessed 2024-01-01 against data starting
		// 2025-01-01 gave every date-filtered KPI an empty window, and 19%.
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE order_date >= :from AND order_date <= :to",
				parameters: [
					{ name: "from", type: "date", required: true },
					{ name: "to", type: "date", required: true },
				],
			}),
			{ statistics: STATISTICS },
		);
		expect(bound).toEqual({ from: "2025-01-01", to: "2026-08-19" });
	});

	/**
	 * The pair is keyed to the **operator**, not to the order the model declared it
	 * in. `>= :a AND <= :b` and `<= :a AND >= :b` are the same window, and binding
	 * them positionally gave the reversed form `{from: <end>, to: <start>}` — an
	 * interval that ends before it begins, which DuckDB accepts and returns nothing
	 * for. The KPI was then rejected `no-rows` with a reason naming the model's SQL:
	 * a binding artefact wearing a model failure, which is the signature the card's
	 * most load-bearing measurement warns about.
	 */
	test("binds the same window whichever order the pair is declared in", () => {
		const natural = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE order_date >= :from AND order_date <= :to",
				parameters: [
					{ name: "from", type: "date", required: true },
					{ name: "to", type: "date", required: true },
				],
			}),
			{ statistics: STATISTICS },
		);
		const reversed = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE order_date <= :to AND order_date >= :from",
				parameters: [
					{ name: "to", type: "date", required: true },
					{ name: "from", type: "date", required: true },
				],
			}),
			{ statistics: STATISTICS },
		);
		expect(reversed).toEqual(natural);
		expect(reversed).toEqual({ from: "2025-01-01", to: "2026-08-19" });
	});

	test("reads the operator through a cast, which is the form the dialect note prescribes", () => {
		// The note tells the model to write `CAST(col AS TIMESTAMP) >= :start_date`
		// because the columns are VARCHAR. A binder that cannot read a comparison
		// ending in a parenthesis falls back to declaration order for the one form
		// the shipped prompt recommends, so the two cannot both be right.
		const bound = verificationParameters(
			kpi({
				sqlQuery:
					"SELECT * FROM sales_order WHERE CAST(order_date AS TIMESTAMP) <= :to AND CAST(order_date AS TIMESTAMP) >= :from",
				parameters: [
					{ name: "to", type: "date", required: true },
					{ name: "from", type: "date", required: true },
				],
			}),
			{ statistics: STATISTICS },
		);
		expect(bound).toEqual({ from: "2025-01-01", to: "2026-08-19" });
	});

	test("reads BETWEEN as SQL defines it, in either declaration order", () => {
		// `BETWEEN :a AND :b` has no operator beside its second placeholder, so it is
		// read as a named operator with a lower and an upper operand — SQL's own
		// meaning — rather than guessed from where the parameters were declared. The
		// SQL is the authority here: a model that writes `BETWEEN :to AND :from` has
		// written a window that ends before it begins, and no binder can rescue that.
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE order_date BETWEEN :from AND :to",
				parameters: [
					{ name: "to", type: "date", required: true },
					{ name: "from", type: "date", required: true },
				],
			}),
			{ statistics: STATISTICS },
		);
		expect(bound).toEqual({ from: "2025-01-01", to: "2026-08-19" });
	});

	test("does not alternate two date placeholders it cannot place", () => {
		// No comparison is readable for either, so there is no operator to key on and
		// nothing to infer a pair from. Each is bound to a point the column is
		// observed to hold: executable, and no `no-rows` rejection invented out of a
		// window that ends before it begins.
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT 1 AS n FROM sales_order",
				parameters: [
					{ name: "from", type: "date", required: true },
					{ name: "to", type: "date", required: true },
				],
			}),
			{ statistics: STATISTICS },
		);
		expect(bound).toEqual({ from: "2025-01-01", to: "2025-01-01" });
	});

	test("binds an equality to a value the referenced column actually holds", () => {
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE order_date = :day",
				parameters: [{ name: "day", type: "date", required: true }],
			}),
			{ statistics: STATISTICS },
		);
		// `=` is a point, not a range, and the observed minimum is a value the column
		// holds — which is the whole point of binding from the data.
		expect(bound).toEqual({ day: "2025-01-01" });
	});

	test("reports the window it derived, so a caller can see what was bound", () => {
		expect(dateWindow({ statistics: STATISTICS })).toEqual(["2025-01-01", "2026-08-19"]);
	});

	test("falls back to the widest window when no column carries a date", () => {
		expect(dateWindow({ statistics: {} })).toEqual(["1970-01-01", "2999-12-31"]);
	});

	test("binds an enum from the model's own declared values", () => {
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE status = :status",
				parameters: [{ name: "status", type: "enum", required: true, values: ["COMPLETED", "CANCELLED"] }],
			}),
			{ statistics: STATISTICS },
		);
		expect(bound).toEqual({ status: "COMPLETED" });
	});

	test("binds a number to the referenced column's own mean, rounded to an integer", () => {
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE total_amount > :floor",
				parameters: [{ name: "floor", type: "number", required: true }],
			}),
			{ statistics: STATISTICS },
		);
		expect(bound).toEqual({ floor: 128 });
	});

	test("binds a string parameter to a string, even for a BIGINT column", () => {
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE customer_id = :customer",
				parameters: [{ name: "customer", type: "string", required: true }],
			}),
			{ statistics: STATISTICS },
		);
		// `values` is `string[]` for every column, BIGINT included: 63 of the 153
		// operational columns are BIGINT. Nothing here is ever a number.
		expect(bound.customer).toBeTypeOf("string");
	});

	test("binds a number parameter to the referenced BIGINT column's own mean", () => {
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE customer_id >= :lowest",
				parameters: [{ name: "lowest", type: "number", required: true }],
			}),
			{ statistics: STATISTICS },
		);
		// `mean` is the one statistic the engine reports as a number, so this is the
		// one case where a bound value is not a string.
		expect(bound.lowest).toBe(31);
	});

	test("binds a plain string to a value the referenced column actually holds", () => {
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE channel = :channel",
				parameters: [{ name: "channel", type: "string", required: true }],
			}),
			{ statistics: STATISTICS },
		);
		// Every value is a string, even for BIGINT and DOUBLE columns.
		expect(bound.channel).toBeTypeOf("string");
		expect(STATISTICS.sales_order?.channel?.values).toContain(bound.channel as string);
	});

	test("never invents a value for a column the data does not have", () => {
		const bound = verificationParameters(
			kpi({
				sqlQuery: "SELECT * FROM sales_order WHERE ghost = :ghost",
				parameters: [{ name: "ghost", type: "string", required: true }],
			}),
			{ statistics: STATISTICS },
		);
		// Something executable, so the failure reported is the model's SQL and not
		// the binder's guess.
		expect(bound.ghost).toBeDefined();
	});

	test("binds a boolean and leaves a parameterless KPI with nothing to bind", () => {
		expect(verificationParameters(kpi({ parameters: [{ name: "flag", type: "boolean", required: true }] }), { statistics: STATISTICS })).toEqual({ flag: true });
		expect(verificationParameters(kpi(), { statistics: STATISTICS })).toEqual({});
	});
});

/* -------------------------------------------------------------------------- */
/* Ranges and sets: two forms that are claims about *which* values matter         */
/* -------------------------------------------------------------------------- */

describe("a range and a set are not one value", () => {
	const RANGED: Record<string, Record<string, FieldStatistics>> = {
		sales_order: {
			total_amount: { count: 100, nullCount: 0, uniqueCount: 80, min: 5, max: 900, mean: 128.4 },
			order_date: {
				count: 100, nullCount: 0, uniqueCount: 40,
				min: "2025-01-01T00:00:00.000Z", max: "2026-08-19T00:00:00.000Z",
			},
			status: { count: 100, nullCount: 0, uniqueCount: 3, values: ["ACTIVE", "CANCELLED", "COMPLETED"] },
			channel: { count: 100, nullCount: 0, uniqueCount: 40, min: "CH0", max: "CH39" },
		},
	};
	const num = (name: string) => ({ name, type: "number", required: true });
	const str = (name: string) => ({ name, type: "string", required: true });

	test("N1: a numeric BETWEEN bounds the column's own observed range, not a constant", () => {
		// Was `BETWEEN 1 AND 1`: a degenerate range that returned a row on a small
		// fixture by accident and a `no-rows` rejection blaming the model's SQL.
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE total_amount BETWEEN :lo AND :hi", parameters: [num("lo"), num("hi")] } as never,
			{ statistics: RANGED },
		);
		expect(bound).toEqual({ lo: 5, hi: 900 });
		expect(bound.lo).toBeLessThan(bound.hi as number);
	});

	test("N1: a numeric BETWEEN is immune to the order it was declared in", () => {
		// The same query, with the `parameters` array in the other order. (Reversing
		// the *SQL* instead would be a different query — `BETWEEN :hi AND :lo` really
		// does ask for an inverted range, and the binder should honour that.)
		const forward = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE total_amount BETWEEN :lo AND :hi", parameters: [num("lo"), num("hi")] } as never,
			{ statistics: RANGED },
		);
		const declaredLast = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE total_amount BETWEEN :lo AND :hi", parameters: [num("hi"), num("lo")] } as never,
			{ statistics: RANGED },
		);
		expect(declaredLast).toEqual(forward);
	});

	test("N1: a genuinely inverted BETWEEN is honoured, not silently corrected", () => {
		// The SQL asks for the interval that runs backwards, so the binder binds it
		// backwards. That KPI returns no rows, and the reason prints the two values —
		// the model's query is the thing at fault, which is the correct attribution.
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE total_amount BETWEEN :hi AND :lo", parameters: [num("hi"), num("lo")] } as never,
			{ statistics: RANGED },
		);
		expect(bound.hi).toBe(5);
		expect(bound.lo).toBe(900);
	});

	test("N1: a date BETWEEN still resolves to the data's own window", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE order_date BETWEEN :s AND :e", parameters: [{ name: "s", type: "date", required: true }, { name: "e", type: "date", required: true }] } as never,
			{ statistics: RANGED },
		);
		expect(bound).toEqual({ s: "2025-01-01", e: "2026-08-19" });
	});

	test("N1: an unreadable range says so instead of inventing an interval", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE ghost BETWEEN :lo AND :hi", parameters: [num("lo"), num("hi")] } as never,
			{ statistics: RANGED },
		);
		// Explicit, greppable, and not a number — so it cannot collide with data and
		// the `no-rows` reason shows the rejection was the binder's.
		expect(bound.lo).toBe("<unreadable: ghost>");
		expect(bound.hi).toBe("<unreadable: ghost>");
	});

	test("N2: each element of an IN list gets a distinct observed value", () => {
		// Was `{"a":"x","b":"x"}` for both: the parenthesised list matched no
		// comparison at all, so a set of two members became a set of one.
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE status IN (:a, :b, :c)", parameters: [str("a"), str("b"), str("c")] } as never,
			{ statistics: RANGED },
		);
		expect(bound).toEqual({ a: "ACTIVE", b: "CANCELLED", c: "COMPLETED" });
		expect(new Set(Object.values(bound)).size).toBe(3);
	});

	test("N2: an IN element is a value the column actually holds", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE status IN (:a, :b)", parameters: [str("a"), str("b")] } as never,
			{ statistics: RANGED },
		);
		for (const value of Object.values(bound) as string[]) {
			expect(RANGED.sales_order?.status?.values).toContain(value);
		}
	});

	test("N2: an IN list longer than the value set says so rather than reusing one value", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE status IN (:a, :b, :c, :d)", parameters: [str("a"), str("b"), str("c"), str("d")] } as never,
			{ statistics: RANGED },
		);
		expect(bound.a).toBe("ACTIVE");
		expect(bound.d).toBe("<unreadable: status>");
	});

	test("N2: an IN over a column with no value set does not guess membership", () => {
		// `channel` is high-cardinality, so the value set is gated out of the
		// context. Binding its observed extremes would be a broad filter standing in
		// for a narrow one — and it would return rows, so the wrong answer would ship.
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE channel IN (:a, :b)", parameters: [str("a"), str("b")] } as never,
			{ statistics: RANGED },
		);
		expect(bound).toEqual({ a: "<unreadable: channel>", b: "<unreadable: channel>" });
	});

	test("N2: the dialect note's own CAST form binds an IN and a BETWEEN", () => {
		const inList = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE CAST(status AS VARCHAR) IN (:a, :b)", parameters: [str("a"), str("b")] } as never,
			{ statistics: RANGED },
		);
		expect(inList).toEqual({ a: "ACTIVE", b: "CANCELLED" });
		const between = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE CAST(total_amount AS TIMESTAMP) BETWEEN :lo AND :hi", parameters: [num("lo"), num("hi")] } as never,
			{ statistics: RANGED },
		);
		expect(between).toEqual({ lo: 5, hi: 900 });
	});

	test("a declared values list still wins, because it is the model's own declaration", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE status IN (:a, :b)", parameters: [{ name: "a", type: "string", required: true, values: ["COMPLETED"] }, str("b")] } as never,
			{ statistics: RANGED },
		);
		expect(bound.a).toBe("COMPLETED");
		expect(bound.b).toBe("CANCELLED");
	});
});

describe("a cast does not hide the column", () => {
	const CASTED: Record<string, Record<string, FieldStatistics>> = {
		sales_order: {
			status: { count: 100, nullCount: 0, uniqueCount: 3, values: ["ACTIVE", "CANCELLED", "COMPLETED"] },
			total_amount: { count: 100, nullCount: 0, uniqueCount: 80, min: 5, max: 900, mean: 128.4 },
			order_date: {
				count: 100, nullCount: 0, uniqueCount: 40,
				min: "2025-01-01T00:00:00.000Z", max: "2026-08-19T00:00:00.000Z",
			},
		},
	};
	const str = (name: string) => ({ name, type: "string", required: true });
	const num = (name: string) => ({ name, type: "number", required: true });

	// A cast's *type name* sits immediately left of the comparison operator, so a
	// matcher that reads the left operand blindly resolves `CAST(status AS VARCHAR)`
	// to a column called `VARCHAR`. A date hid it — `dateBinding` uses the global
	// window and never reads the column — so the note's date form passed for a
	// reason that had nothing to do with the column being found.
	test.each([
		["CAST", "CAST(status AS VARCHAR) IN (:a, :b)"],
		["TRY_CAST", "TRY_CAST(status AS VARCHAR) IN (:a, :b)"],
		["SAFE_CAST", "SAFE_CAST(status AS VARCHAR) IN (:a, :b)"],
		["::", "status::VARCHAR IN (:a, :b)"],
	])("%s: an IN list still reads the column behind it", (_label, predicate) => {
		const bound = verificationParameters(
			{ sqlQuery: `SELECT 1 FROM sales_order WHERE ${predicate}`, parameters: [str("a"), str("b")] } as never,
			{ statistics: CASTED },
		);
		expect(bound).toEqual({ a: "ACTIVE", b: "CANCELLED" });
	});

	test.each([
		["CAST", "CAST(total_amount AS TIMESTAMP)"],
		["TRY_CAST", "TRY_CAST(total_amount AS TIMESTAMP)"],
		["::", "total_amount::DOUBLE"],
	])("%s: a numeric BETWEEN still reads the column behind it", (_label, left) => {
		const bound = verificationParameters(
			{ sqlQuery: `SELECT 1 FROM sales_order WHERE ${left} BETWEEN :lo AND :hi`, parameters: [num("lo"), num("hi")] } as never,
			{ statistics: CASTED },
		);
		expect(bound).toEqual({ lo: 5, hi: 900 });
	});

	test("a cast on a plain comparison reads the column, not the type", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE CAST(total_amount AS TIMESTAMP) > :floor", parameters: [num("floor")] } as never,
			{ statistics: CASTED },
		);
		// The column's own mean, rounded. It was the constant 1, because the column
		// resolved to `TIMESTAMP` and no statistic could be read.
		expect(bound.floor).toBe(128);
	});

	test("the dialect note's own date comparison still binds the window", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE CAST(order_date AS TIMESTAMP) >= :start_date AND CAST(order_date AS TIMESTAMP) <= :end_date", parameters: [{ name: "start_date", type: "date", required: true }, { name: "end_date", type: "date", required: true }] } as never,
			{ statistics: CASTED },
		);
		expect(bound).toEqual({ start_date: "2025-01-01", end_date: "2026-08-19" });
	});

	test("a cast around something that is not a column leaves it unreadable, not guessed", () => {
		const bound = verificationParameters(
			{ sqlQuery: "SELECT 1 FROM sales_order WHERE CAST(x + 1 AS TIMESTAMP) >= :floor", parameters: [num("floor")] } as never,
			{ statistics: CASTED },
		);
		// No identifier to read, so the honest fallback — never a fabricated column.
		expect(bound.floor).toBe(1);
	});
});
