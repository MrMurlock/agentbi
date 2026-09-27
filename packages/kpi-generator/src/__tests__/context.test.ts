/**
 * The context builder, against a real DuckDB database.
 *
 * What is pinned here is the contract a consumer depends on: value sets appear
 * only where they qualify, they are rendered deterministically because the
 * engine's order is not contractual, and the statement count does not move when
 * they are switched on. The operational corpus is not used — it is local state a
 * fresh clone does not have — so the fixtures here are shaped like it.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "data-integration";
import { buildDataContext, buildRetryContext, scopeQuery } from "..";

/**
 * Shaped like the operational corpus: 30 rows, a low-cardinality enum, a
 * single-distinct column with nulls, a mid-cardinality one, a high-cardinality
 * one above any sane limit, and a numeric column whose values must still arrive
 * as strings.
 */
const CSV = [
	"channel,status,note,region,serial,amount",
	...Array.from({ length: 30 }, (_, index) => {
		const note = index % 5 === 0 ? "" : "reviewed";
		return `CH${index % 3},${index % 2 === 0 ? "ACTIVE" : "CLOSED"},${note},R${index % 7},SERIAL-${index},${index % 4}`;
	}),
].join("\n");

const VALUE_SETS = { valuesLimit: 25, maxValueChars: 4096 } as const;

let dir: string | undefined;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	}
});

function facade(): DataIntegration {
	dir = mkdtempSync(join(tmpdir(), "di-ctx-"));
	return new DataIntegration({ config: { structured: { databasePath: join(dir, "ctx.db") } } });
}

async function seeded(): Promise<DataIntegration> {
	const data = facade();
	await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
	return data;
}

describe("buildDataContext", () => {
	test("describes every catalogued reference and counts one statement per column", async () => {
		const data = await seeded();
		const context = await buildDataContext(data, VALUE_SETS);

		expect(context.stats.references).toBe(1);
		expect(context.stats.columns).toBe(6);
		expect(context.stats.describeStatements).toBe(6);
		expect(context.stats.catalogStatements).toBe(1);
		expect(context.text).toContain("events");
	});

	test("moves no statement when value sets are switched on", async () => {
		const data = await seeded();
		const withSets = await buildDataContext(data, VALUE_SETS);
		const without = await buildDataContext(data);

		expect(withSets.stats.describeStatements).toBe(without.stats.describeStatements);
		expect(withSets.stats.catalogStatements).toBe(without.stats.catalogStatements);
		expect(without.stats.columnsWithValues).toBe(0);
		expect(without.text).not.toContain("values=[");
	});

	test("renders a value set only where the column qualifies, and never for a single distinct value", async () => {
		const data = await seeded();
		const context = await buildDataContext(data, VALUE_SETS);

		// 3 distinct values, inside the limit.
		expect(context.text).toContain("values=[CH0 | CH1 | CH2]");
		// 2 distinct values is inside the gate too: `BETWEEN 2 AND …` includes it.
		expect(context.text).toContain("values=[ACTIVE | CLOSED]");
		// 7 distinct, inside a limit of 25.
		expect(context.text).toContain("values=[R0 | R1 | R2 | R3 | R4 | R5 | R6]");
		// One distinct value: already in min/max, so no set is rendered for it.
		expect(context.text).toContain("note: count=30, nulls=6, distinct=1");
		expect(context.text).not.toContain("values=[reviewed");
		// Above the limit.
		expect(context.text).toContain("serial: count=30, nulls=0, distinct=30");
		expect(context.text).not.toContain("SERIAL-0 |");
	});

	test("renders value sets sorted, because the engine's order is not contractual", async () => {
		const data = await seeded();
		const context = await buildDataContext(data, VALUE_SETS);

		// The same context twice must be byte-identical: a retry reuses it verbatim.
		const again = await buildDataContext(data, VALUE_SETS);
		expect(again.text).toBe(context.text);
		expect(context.text).toContain("(sorted; membership only, order carries no meaning)");
	});

	test("renders a numeric column's values as strings, identically to a text column", async () => {
		const data = await seeded();
		const context = await buildDataContext(data, VALUE_SETS);
		const amount = context.text.split("\n").find((line) => line.includes("amount:")) ?? "";

		// `amount` is a BIGINT column with 4 distinct values. Its value set renders
		// exactly as a text column's does, because `string_agg(DISTINCT col, ',')`
		// yields strings: 63 of the 153 operational columns are BIGINT, so there is
		// no numeric reading of a value set available to any consumer.
		expect(amount).toContain("distinct=4");
		expect(amount).toContain("values=[0 | 1 | 2 | 3]");
		// Numeric columns also carry their distribution, which the value set cannot
		// stand in for: distinct=4 here, but the spread is only visible as stats.
		expect(amount).toContain("mean=1.43");
		expect(amount).toContain("median=1");
		expect(amount).toContain("stddev=1.14");
	});

	test("refuses to build a context with a valuesLimit and no cap", async () => {
		const data = await seeded();
		await expect(buildDataContext(data, { valuesLimit: 25 })).rejects.toThrow(
			/maxValueChars is required whenever valuesLimit is set/,
		);
	});

	test("rejects a reference id that is not a plain SQL identifier", async () => {
		const data = facade();
		await data.ingest({ type: "csv", content: CSV }, { id: "weird-id", session: "s1" });

		await expect(buildDataContext(data)).rejects.toThrow(/is not a plain SQL identifier/);
	});

	test("describes only the requested references", async () => {
		const data = facade();
		await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
		await data.ingest({ type: "csv", content: "a\n1\n" }, { id: "other", session: "s1" });

		const context = await buildDataContext(data, { references: ["other"] });

		expect(context.stats.references).toBe(1);
		expect(context.text).toContain("other");
		expect(context.text).not.toContain("events");
	});
});

/**
 * The retry payload is targeted: the columns of the relations the failed SQL
 * touched, and the value sets of the columns the engine named. It is not the
 * full context, and it is never empty.
 */
describe("retry grounding", () => {
	test("names the columns of the affected relation and not the whole context", async () => {
		const data = facade();
		await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
		await data.ingest({ type: "csv", content: CSV }, { id: "orders", session: "s1" });
		const context = await buildDataContext(data, VALUE_SETS);

		// The model reached for a column `events` does not have.
		const scope = scopeQuery(
			"SELECT COUNT(*) FROM events e WHERE e.channel = :channel AND e.missing_column = 1",
			context,
		);
		expect(scope.relations).toEqual(["events"]);
		expect(scope.missing).toEqual([{ table: "events", column: "missing_column" }]);

		const grounding = buildRetryContext(scope, context, ['Column "missing_column" does not exist']);

		expect(grounding).toBeDefined();
		// The affected relation's real columns, and the wrong one called out by name.
		expect(grounding).toContain("events — the only columns that exist here:");
		expect(grounding).toContain("serial, amount");
		expect(grounding).toContain('"missing_column" is NOT a column of events');
		// The relation the query never touched is absent: this is not the full context.
		expect(grounding).not.toContain("orders");
		// And it is a fraction of the whole thing, which is the point.
		expect(grounding!.length).toBeLessThan(context.text.length / 2);
	});

	test("carries the value set of a column the engine's message named", async () => {
		const data = facade();
		await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
		const context = await buildDataContext(data, VALUE_SETS);

		const scope = scopeQuery("SELECT COUNT(*) FROM events WHERE channel = :channel", context);
		const grounding = buildRetryContext(scope, context, ["Binder Error at channel: VARCHAR versus INTEGER"]);

		// The enum literal has to be drawable, and the observed set is what makes it
		// drawable — this is why enum-values rejections stayed at zero.
		expect(grounding).toContain("values=[CH0 | CH1 | CH2]");
	});

	test("falls back to nothing rather than guessing when no relation resolves", async () => {
		const data = facade();
		await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
		const context = await buildDataContext(data, VALUE_SETS);

		// A table the data does not have, and a common table expression — neither is a
		// relation to describe, so the caller must send the full context instead.
		const unknown = scopeQuery("SELECT COUNT(*) FROM no_such_table", context);
		expect(unknown.relations).toEqual([]);
		expect(buildRetryContext(unknown, context)).toBeUndefined();

		const cte = scopeQuery("WITH totals AS (SELECT COUNT(*) AS n FROM events) SELECT n FROM totals", context);
		expect(cte.ctes.has("totals")).toBe(true);
		expect(buildRetryContext({ ...cte, relations: [] }, context)).toBeUndefined();
	});

	test("does not mistake a common table expression for a missing table", async () => {
		const data = facade();
		await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
		const context = await buildDataContext(data, VALUE_SETS);

		const scope = scopeQuery(
			"WITH daily AS (SELECT DATE(created_at) AS d, COUNT(*) AS n FROM events GROUP BY 1) SELECT d FROM daily",
			context,
		);

		expect(scope.missing).toEqual([]);
		expect(scope.relations).toEqual(["events"]);
	});

	test("resolves an alias to the relation it stands for", async () => {
		const data = facade();
		await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
		const context = await buildDataContext(data, VALUE_SETS);

		const scope = scopeQuery("SELECT COUNT(*) FROM events e JOIN events e2 ON e.id = e2.id", context);

		expect(scope.aliases.get("e")).toBe("events");
		expect(scope.missing).toEqual([{ table: "events", column: "id" }]);
	});
});
