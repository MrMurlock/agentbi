/**
 * LLM data context.
 *
 * One text block describing the operational data, built once per run and reused
 * byte-identical in every retry. It is derived from the **data file** alone —
 * there is no schema document, no DDL and no schema-only mode, because the
 * premise is that the people who need these KPIs cannot supply a schema and the
 * file is the only thing that is certainly true.
 *
 * The value sets are the reason this earns its keep: cardinality alone cannot
 * tell a model whether a filter should be `= 'COMPLETED'` or `IN (...)`, and a
 * hallucinated enum literal is the failure this whole layer is trying to make
 * impossible. The three facts a consumer of this context must not get wrong are
 * recorded below, where the rendering happens.
 */

import type { CatalogEntry, DataIntegration, FieldStatistics } from "data-integration";

/** Options for {@link buildDataContext}. Mirrors `describe`'s, deliberately. */
export interface ContextOptions {
	/**
	 * Distinct-value ceiling per column; omitted means no value sets at all. The
	 * generator's default is 25 — that is a *caller's* choice, not this module's:
	 * a caller that does not ask pays nothing and the statement count does not
	 * move.
	 */
	valuesLimit?: number;
	/**
	 * Character cap on one column's serialised value set, and **required**
	 * whenever `valuesLimit` is set — `describe` throws without it. The cap is
	 * transitive: the CSV is truncated in SQL and split here, so the array can
	 * never be longer than the cap even when the column has 1,247 distinct values.
	 */
	maxValueChars?: number;
	/** References to describe; omitted means every catalogued base reference. */
	references?: string[];
}

export interface ContextStats {
	/** References described. */
	references: number;
	/** Columns described across them. */
	columns: number;
	/** Columns whose value set qualified (2..valuesLimit distinct values). */
	columnsWithValues: number;
	/** `catalog()` statements. */
	catalogStatements: number;
	/** `describe()` statements — exactly one aggregate per column. */
	describeStatements: number;
	/** Bytes of rendered context. */
	bytes: number;
	/** Wall-clock milliseconds to build. */
	buildMs: number;
}

export interface DataContext {
	/** The rendered context, reused byte-identical in every retry. */
	text: string;
	stats: ContextStats;
	/** Reference id to declared table name. */
	relations: Record<string, string>;
	/**
	 * The statistics the text was rendered from, kept so a caller can bind real
	 * values to a KPI's parameters instead of guessing. This is the difference
	 * between measuring a candidate and measuring one's own stub: an acceptance
	 * bar that binds a date the data does not contain rejects every date-filtered
	 * KPI for a reason that has nothing to do with the KPI.
	 */
	statistics: Record<string, Record<string, FieldStatistics>>;
}

/**
 * The relation to describe for a catalog entry.
 *
 * `catalog()` returns reference **ids** and does not expose the underlying table
 * name at all, so the coincidence the design relies on — that the operational
 * importer registers `{ id: table, targetTable: table }`, making the id *be* the
 * table — cannot be asserted from here. What can be checked is that the id is
 * usable as an identifier, and that describing it yields columns; a reference
 * whose id is not its table name would still describe successfully, against
 * whichever table the lineage node names. Recorded rather than papered over:
 * closing this needs `catalog()` to expose the table, which is a
 * `data-integration` capability this change does not add.
 */
function relationFor(entry: CatalogEntry): string {
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.id)) {
		throw new Error(
			`Reference id "${entry.id}" is not a plain SQL identifier; the context builder cannot ` +
				"guarantee it names a relation it may describe",
		);
	}
	return entry.id;
}

function renderValueSet(statistics: FieldStatistics): string | undefined {
	// Fact 1: `values` is `string[]` even for BIGINT and DOUBLE columns —
	// `string_agg(DISTINCT col, ',')` yields "0","1","2" — and 63 of the 153
	// operational columns are BIGINT. Every value is a string; there is no
	// numeric reading available to a consumer, here or downstream.
	//
	// Fact 2: the engine's order is not contractual. Measured on the operational
	// data, `category.id` comes back as 2,3,4,10,1,5 — neither numeric nor
	// lexicographic. So it is sorted here, which is the only way to hand a model
	// a set it can read deterministically, and the rendering says so explicitly.
	if (statistics.values === undefined || statistics.values.length === 0) {
		return undefined;
	}
	return [...statistics.values].sort().join(" | ");
}

function renderColumn(name: string, statistics: FieldStatistics): string {
	const parts = [
		`count=${statistics.count}`,
		`nulls=${statistics.nullCount}`,
		`distinct=${statistics.uniqueCount ?? "?"}`,
	];
	if (statistics.mean !== undefined) {
		parts.push(`mean=${round(statistics.mean)}`);
	}
	if (statistics.median !== undefined) {
		parts.push(`median=${round(statistics.median)}`);
	}
	if (statistics.stddev !== undefined) {
		parts.push(`stddev=${round(statistics.stddev)}`);
	}
	if (statistics.min !== undefined) {
		parts.push(`min=${JSON.stringify(statistics.min)}`);
	}
	if (statistics.max !== undefined) {
		parts.push(`max=${JSON.stringify(statistics.max)}`);
	}
	const values = renderValueSet(statistics);
	if (values !== undefined) {
		// A value set is omitted where it would say nothing: a single distinct value
		// is already in min/max, and a column above the limit is too large to be
		// prompt input. Absence means "not available", never "empty".
		parts.push(`values=[${values}] (sorted; membership only, order carries no meaning)`);
	}
	return `    ${name}: ${parts.join(", ")}`;
}

function round(value: number): string {
	return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function renderReference(id: string, description: { statistics: Record<string, FieldStatistics> }): string {
	const lines = [`  ${id} (${Object.keys(description.statistics).length} columns)`];
	for (const [name, statistics] of Object.entries(description.statistics)) {
		lines.push(renderColumn(name, statistics));
	}
	return lines.join("\n");
}

/**
 * Build the context. Sequential by construction: the data engine shares one
 * connection with no mutex, and the kernel spec disclaims concurrency.
 *
 * Cost, measured on the operational database: `catalog()` 17 statements, then one
 * `describe()` aggregate per column (153), so 170 in total and **unchanged by the
 * value sets** — they fold into the aggregate already being issued. Time is not:
 * value sets take the sweep from ~201 ms to ~324 ms, because the gate is
 * evaluated after the aggregate and `string_agg(DISTINCT …)` therefore runs for
 * every column whether or not it qualifies.
 *
 * Fact 3: the cost lever is `fields`, not `valuesLimit`. A narrower `valuesLimit`
 * reduces output, not work; only naming fewer columns issues fewer statements.
 */
export async function buildDataContext(
	data: DataIntegration,
	options: ContextOptions = {},
): Promise<DataContext> {
	const started = performance.now();
	const describeOptions =
		options.valuesLimit === undefined
			? undefined
			: { valuesLimit: options.valuesLimit, maxValueChars: requiredCap(options) };

	const catalog = await data.catalog();
	const wanted =
		options.references === undefined ? catalog : catalog.filter((entry) => options.references?.includes(entry.id));

	const relations: Record<string, string> = {};
	const statistics: Record<string, Record<string, FieldStatistics>> = {};
	const sections: string[] = [];
	let columns = 0;
	let columnsWithValues = 0;

	for (const entry of wanted) {
		const relation = relationFor(entry);
		relations[entry.id] = relation;
		const description = await data.describe(entry.id, describeOptions);
		const described = Object.values(description.statistics);
		columns += described.length;
		columnsWithValues += described.filter((s) => s.values !== undefined).length;
		statistics[relation] = description.statistics;
		sections.push(renderReference(relation, description));
	}

	const text = [
		"Operational data available for KPI design.",
		"Each column lists what is actually in the data, including the values it holds where",
		"those are few enough to read. Filter and group on the values shown; they are the whole",
		"truth for that column, and anything not among them does not occur in the rows you can see.",
		"",
		...sections,
	].join("\n");

	return {
		text,
		relations,
		statistics,
		stats: {
			references: wanted.length,
			columns,
			columnsWithValues,
			// One `information_schema` per catalogued reference, then one aggregate per
			// column: 17 + 153 = 170 on the operational database, and the value sets
			// move neither figure.
			catalogStatements: catalog.length,
			describeStatements: columns,
			bytes: Buffer.byteLength(text, "utf-8"),
			buildMs: performance.now() - started,
		},
	};
}

function requiredCap(options: ContextOptions): number {
	if (options.maxValueChars === undefined) {
		throw new Error("maxValueChars is required whenever valuesLimit is set");
	}
	return options.maxValueChars;
}

/* -------------------------------------------------------------------------- */
/* Retry scope                                                                  */
/* -------------------------------------------------------------------------- */

/** What a failed candidate's SQL actually touches, resolved against the context. */
export interface QueryScope {
	/** Real relations the query reads, in the order they appear. */
	relations: string[];
	/** Qualifier (alias or table name) mapped to the real relation it stands for. */
	aliases: Map<string, string>;
	/** Common table expression names, which are not claims about the schema. */
	ctes: Set<string>;
	/** Qualified references the data does not have — the model's mistakes, named. */
	missing: { table: string; column: string }[];
}

/**
 * Resolve a candidate's SQL against the described data.
 *
 * This is the single place table and column references are resolved, because
 * getting it wrong is expensive in both directions: an earlier version of the
 * pilot's invention check reported 87 "invented" columns that were SQL keywords
 * and aliases, and then a version that reported a subquery alias shadowing a real
 * table as an invention. A counter you cannot trust is worse than none, so
 * common table expressions are excluded, aliases are resolved to the relation
 * they stand for, and only a qualified reference to a *known* relation is
 * reported missing.
 */
export function scopeQuery(sqlQuery: string, context: DataContext): QueryScope {
	const tables = new Map<string, Set<string>>();
	for (const [table, stats] of Object.entries(context.statistics)) {
		tables.set(table.toLowerCase(), new Set(Object.keys(stats).map((name) => name.toLowerCase())));
	}

	const ctes = new Set<string>();
	for (const match of sqlQuery.matchAll(/(?:with|,)\s+([A-Za-z_][A-Za-z0-9_]*)\s+as\s*\(/gi)) {
		if (match[1] !== undefined) {
			ctes.add(match[1].toLowerCase());
		}
	}

	const aliases = new Map<string, string>();
	const relations: string[] = [];
	const reserved = /^(on|where|group|order|left|right|inner|outer|full|cross|join|limit|having|and|or|not|using|set|values|select|union|except|intersect|from|as|by)$/;
	for (const match of sqlQuery.matchAll(/\b(?:from|join)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+(?:as\s+)?([A-Za-z_][A-Za-z0-9_]*))?/gi)) {
		const table = match[1]?.toLowerCase();
		const alias = match[2]?.toLowerCase();
		if (table === undefined || ctes.has(table) || !tables.has(table)) {
			continue;
		}
		aliases.set(table, table);
		if (!relations.includes(table)) {
			relations.push(table);
		}
		if (alias !== undefined && !reserved.test(alias)) {
			aliases.set(alias, table);
		}
	}

	const missing: { table: string; column: string }[] = [];
	const seen = new Set<string>();
	for (const match of sqlQuery.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
		const qualifier = match[1]?.toLowerCase();
		const column = match[2]?.toLowerCase();
		if (qualifier === undefined || column === undefined || ctes.has(qualifier)) {
			continue;
		}
		const table = aliases.get(qualifier);
		if (table === undefined) {
			continue;
		}
		const key = `${table}.${column}`;
		if (seen.has(key) || tables.get(table)?.has(column) === true) {
			continue;
		}
		seen.add(key);
		missing.push({ table, column });
	}

	return { relations, aliases, ctes, missing };
}

/**
 * The context a retry needs: the columns of the relations the failed candidates
 * touched, and the value sets of any column the engine's message names.
 *
 * A retry used to carry the whole 153-column context, and then — once the
 * provider session made that unnecessary — it carried *nothing*, leaving the
 * model to recall the column list from the session. It anchored instead of
 * revising: in one run both retries re-proposed the same ids with the same
 * error. This is the middle path: a few hundred bytes of grounding instead of
 * 24 KB, and instead of nothing.
 *
 * Returns `undefined` when no relation could be resolved, because the caller
 * must fall back to the full context rather than send a blind retry — a blind
 * retry is the failure being fixed.
 */
export function buildRetryContext(
	scope: QueryScope,
	context: DataContext,
	engineMessages: readonly string[] = [],
): string | undefined {
	if (scope.relations.length === 0) {
		return undefined;
	}
	// Whole-word matching, not substring: a plain `includes` made the short column
	// name "id" match the word "Candidate" in an engine message, and the payload
	// carried statistics for every table's primary key for no reason.
	const mentioned = (column: string): boolean => {
		const pattern = new RegExp(`\\b${column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
		return engineMessages.some((message) => pattern.test(message));
	};

	const sections: string[] = [];
	for (const relation of scope.relations) {
		const stats = context.statistics[relation];
		if (stats === undefined) {
			continue;
		}
		const names = Object.keys(stats);
		sections.push(`  ${relation} — the only columns that exist here: ${names.join(", ")}`);

		const absent = scope.missing.filter((entry) => entry.table === relation);
		for (const entry of absent) {
			sections.push(
				`    "${entry.column}" is NOT a column of ${relation}. Use one of the columns listed above.`,
			);
		}

		// Statistics and value sets only for columns the engine's own message names:
		// that is the information a fix needs, and it is what keeps a retry small.
		for (const [name, entry] of Object.entries(stats)) {
			const isAbsent = absent.some((candidate) => candidate.column === name.toLowerCase());
			if (!isAbsent && !mentioned(name)) {
				continue;
			}
			sections.push(`    ${renderColumn(name, entry)}`);
		}
	}

	if (sections.length === 0) {
		return undefined;
	}
	return [
		"Columns of the tables these candidates used, as the data actually has them:",
		...sections,
	].join("\n");
}
