/**
 * `describe` value sets.
 *
 * The contract these tests pin is the *bounds*, not the feature: a caller that
 * does not ask for value sets must pay nothing for them, a caller that does must
 * get them for exactly one extra expression inside the statement it already
 * issues, and neither the array nor the prompt it feeds may grow without a cap.
 *
 * Runs against the real DuckDB engine, because the whole point of folding the
 * value set into the existing aggregate is a claim about the SQL.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { DataIntegration } from "../kernel/facade";
import { OperationError } from "../kernel/errors";
import type { StructuredStore } from "../kernel/ports";
import { DuckDBStructuredEngine } from "../engines/duckdb/structured-engine";
import { StoreBackedLineageStore } from "../engines/duckdb/lineage-store";

const REFERENCE = "measurements";

/** 1,247 distinct values: the shape whose untruncated set is a 17 KB string. */
const HIGH_CARDINALITY_ROWS = Array.from({ length: 1247 }, (_, index) => `SERIAL-${String(index).padStart(4, "0")}`);

/**
 * One row per column shape the gate has to tell apart:
 *   channel  3 distinct        → a set
 *   status   1 distinct        → none, on purpose
 *   note     0 distinct        → none, and no error
 *   region   27 distinct       → none, above the cap
 *   serial   1247 distinct     → a set, truncated
 *   label    2 distinct, one containing a comma → a set, split lossily
 *   amount   3 distinct        → a set, on a numeric column
 */
const CSV = [
	"channel,status,note,region,serial,label,amount",
	...Array.from({ length: 1247 }, (_, index) => {
		const region = `R${String(index % 27).padStart(2, "0")}`;
		// Quoted, so the comma is part of the value and the lossiness under test is
		// the value set's serialisation rather than the CSV reader's field split.
		const label = index % 2 === 0 ? '"ONLINE,STORE"' : "WEB";
		return `CH${index % 3},ACTIVE,,${region},${HIGH_CARDINALITY_ROWS[index]},${label},${index % 3}`;
	}),
	// note is NULL on every row above; the other shapes get their own tables below.
].join("\n");

const NOTE_ONE_VALUE = `channel,status
ONLINE,ACTIVE
STORE,ACTIVE
WEB,ACTIVE
`;

const NOTE_ALL_NULL = `channel,status
ONLINE,
STORE,
WEB,
`;

let dir: string | undefined;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	}
});

/** A real-DuckDB facade, plus the statements its engine was asked to execute. */
function realFacade(): { data: DataIntegration; statements: string[] } {
	dir = mkdtempSync(join(tmpdir(), "di-describe-values-"));
	const engine = new DuckDBStructuredEngine({
		databasePath: join(dir, "describe.db"),
		readonly: false,
		threads: 1,
	});
	const statements: string[] = [];
	// Delegates every method to the real engine, bound to it, and records the one
	// statement this feature must not add to: the per-field aggregate.
	const counting = new Proxy(engine, {
		get(target, property) {
			if (property === "execute") {
				return (sql: string, parameters: unknown[] = []) => {
					statements.push(sql);
					return target.execute(sql, parameters);
				};
			}
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	}) as StructuredStore;
	const data = new DataIntegration({
		engines: { structured: counting, lineageStore: new StoreBackedLineageStore(engine) },
	});
	return { data, statements };
}

async function ingest(data: DataIntegration, id: string, content: string): Promise<void> {
	await data.ingest({ type: "csv", content }, { id, session: "session_1" });
}

const VALUE_SET_OPTIONS = { valuesLimit: 25, maxValueChars: 4096 } as const;

describe("describe: value sets", () => {
	test("returns a value set for a column inside the bounds", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);

		const { statistics } = await data.describe(REFERENCE, VALUE_SET_OPTIONS);

		expect(statistics.channel?.uniqueCount).toBe(3);
		// Order is the engine's business, not this contract's; the set is not.
		expect([...(statistics.channel?.values ?? [])].sort()).toEqual(["ONLINE", "STORE", "WEB"]);
	});

	test("omits the value set for a single-distinct column, because a constant says nothing", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);

		const { statistics } = await data.describe(REFERENCE, VALUE_SET_OPTIONS);

		expect(statistics.status?.uniqueCount).toBe(1);
		expect(statistics.status?.values).toBeUndefined();
		// The column is still fully described; only the set is withheld.
		expect(statistics.status?.min).toBe("ACTIVE");
		expect(statistics.status?.max).toBe("ACTIVE");
	});

	test("omits the value set for an all-null column, without erroring", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, NOTE_ALL_NULL);

		const { statistics } = await data.describe(REFERENCE, VALUE_SET_OPTIONS);

		expect(statistics.status?.uniqueCount).toBe(0);
		expect(statistics.status?.count).toBe(3);
		expect(statistics.status?.values).toBeUndefined();
	});

	test("omits the value set for a column above the limit", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, CSV);

		const { statistics } = await data.describe(REFERENCE, { valuesLimit: 25, maxValueChars: 4096 });

		expect(statistics.region?.uniqueCount).toBe(27);
		expect(statistics.region?.values).toBeUndefined();
	});

	test("truncates a high-cardinality set to the cap, so the array length is bounded", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, CSV);
		const cap = 200;

		const { statistics } = await data.describe(REFERENCE, { valuesLimit: 2000, maxValueChars: cap });
		const values = statistics.serial?.values;

		expect(statistics.serial?.uniqueCount).toBe(1247);
		expect(values).toBeDefined();
		// The cap is applied in SQL and the split happens after it, so the bound on
		// the array is transitive: no entry set can exceed the cap even though the
		// column has 1,247 distinct values. The unit is characters, because that is
		// what `left()` counts — these fixture values are ASCII, so characters and
		// bytes coincide here and the distinction is recorded in `DescribeOptions`.
		expect(values?.length).toBeGreaterThan(0);
		expect(values!.join(",").length).toBeLessThanOrEqual(cap);
		// Truncation happens mid-value by design; only the bound is contractual.
		expect(values?.every((value) => value.length > 0)).toBe(true);
	});

	test("counts the cap in characters, so a multi-byte value set is not bounded by bytes", async () => {
		const { data } = realFacade();
		// Two-byte characters: `left(csv, 4)` keeps 4 characters and therefore 8
		// bytes. This is the reason the option is named for characters.
		const accented = `name\nñandú\npiña\n`;
		await ingest(data, "accents", accented);

		const { statistics } = await data.describe("accents", { valuesLimit: 5, maxValueChars: 4 });
		const values = statistics.name?.values ?? [];

		expect(values.join(",").length).toBeLessThanOrEqual(4);
		expect(Buffer.byteLength(values.join(","), "utf-8")).toBeGreaterThan(4);
	});

	test("returns a value set for a numeric column, as strings", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, CSV);

		const { statistics } = await data.describe(REFERENCE, VALUE_SET_OPTIONS);

		expect([...(statistics.amount?.values ?? [])].sort()).toEqual(["0", "1", "2"]);
	});

	test("splits a value that contains a comma into two entries, which is the documented cost", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, CSV);

		const { statistics } = await data.describe(REFERENCE, { valuesLimit: 2, maxValueChars: 4096 });
		const values = statistics.label?.values;

		// Two distinct values, one of them "ONLINE,STORE". The CSV is ambiguous by
		// construction and the split is accepted rather than filtered, because a
		// filter would silently drop legitimate values. What is contractual is that
		// two values arrive as three entries and the original never survives whole.
		expect(statistics.label?.uniqueCount).toBe(2);
		expect(values).toHaveLength(3);
		expect([...(values ?? [])].sort()).toEqual(["ONLINE", "STORE", "WEB"]);
		expect(values).not.toContain("ONLINE,STORE");
	});
});

describe("describe: the no-default contract", () => {
	test("fetches no value sets and changes no statement when valuesLimit is omitted", async () => {
		const { data, statements } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);
		statements.length = 0;

		const { statistics } = await data.describe(REFERENCE);

		expect(statistics.channel?.values).toBeUndefined();
		// One statement per field, and no `string_agg` anywhere: a caller that does
		// not ask pays nothing, which is why there is deliberately no default here.
		expect(statements).toHaveLength(2);
		expect(statements.some((sql) => sql.includes("string_agg"))).toBe(false);
	});

	test("issues exactly one statement per field with value sets on — the fold, not a second query", async () => {
		const { data, statements } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);

		statements.length = 0;
		await data.describe(REFERENCE, VALUE_SET_OPTIONS);
		const withValueSets = [...statements];

		statements.length = 0;
		await data.describe(REFERENCE);
		const withoutValueSets = [...statements];

		expect(withValueSets).toHaveLength(2);
		expect(withoutValueSets).toHaveLength(2);
		expect(withValueSets).toHaveLength(withoutValueSets.length);
		// The value set is an expression inside the aggregate that was already
		// being issued, so exactly one statement per field either way.
		expect(withValueSets.filter((sql) => sql.includes("string_agg"))).toHaveLength(2);
		expect(withValueSets.filter((sql) => sql.includes("COUNT(DISTINCT"))).toHaveLength(2);
	});

	test("adds the value set as one expression inside the aggregate it already issues", async () => {
		const { data, statements } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);

		statements.length = 0;
		await data.describe(REFERENCE, { fields: ["channel"] });
		const withoutOptions = statements[0] ?? "";
		statements.length = 0;
		await data.describe(REFERENCE, { fields: ["channel"], valuesLimit: 25, maxValueChars: 4096 });
		const withOptions = statements[0] ?? "";

		// The only difference between the two statements is the inserted expression:
		// the aggregate, the table it reads and the distinct count it already
		// computed are untouched, which is what "folded in" has to mean.
		const fragment = withOptions.slice(withOptions.indexOf(", CASE WHEN"), withOptions.lastIndexOf(" FROM "));
		expect(fragment).toContain("string_agg(DISTINCT");
		expect(fragment).toContain("END AS values_csv");
		expect(withoutOptions).toBe(withOptions.replace(fragment, ""));
		expect(withoutOptions).not.toContain("values_csv");
	});

	test("requires maxValueChars whenever valuesLimit is set", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);

		await expect(data.describe(REFERENCE, { valuesLimit: 25 })).rejects.toThrow(OperationError);
		await expect(data.describe(REFERENCE, { valuesLimit: 25 })).rejects.toThrow(
			/maxValueChars is required when valuesLimit is set/,
		);
	});

	test("rejects bounds that are not positive integers", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);

		await expect(data.describe(REFERENCE, { valuesLimit: 0, maxValueChars: 10 })).rejects.toThrow(
			/valuesLimit must be a positive integer/,
		);
		await expect(data.describe(REFERENCE, { valuesLimit: 2.5, maxValueChars: 10 })).rejects.toThrow(
			/valuesLimit must be a positive integer/,
		);
		await expect(data.describe(REFERENCE, { valuesLimit: 25, maxValueChars: 0 })).rejects.toThrow(
			/maxValueChars must be a positive integer/,
		);
	});

	test("restricts the value set to the requested fields", async () => {
		const { data } = realFacade();
		await ingest(data, REFERENCE, NOTE_ONE_VALUE);

		const { statistics } = await data.describe(REFERENCE, { fields: ["channel"], ...VALUE_SET_OPTIONS });

		expect(Object.keys(statistics)).toEqual(["channel"]);
	});
});
