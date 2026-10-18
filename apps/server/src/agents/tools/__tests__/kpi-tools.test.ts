/**
 * The KPI tool surface, invoked directly — no agents, no prompts, no chat model,
 * no keys, no network.
 *
 * **Two adapters, each where it can actually witness its claims.** The default
 * suite runs the whole surface against `MemoryStructuredStore` (+ the facade's
 * default `MemoryLineageStore`): orchestration, deterministic ids, dispatch and
 * binding are all filesystem-recordable there — every statement the facade
 * issues is recorded with its parameters, and canned results are the test's
 * substitution standing in for an engine's answers. It cannot witness what a
 * real engine *binds and evaluates*, so the few claims that need one (an engine
 * error relayed verbatim, row-evaluated filter semantics, recovery across a
 * restart) run against a real DuckDB file — the same local-file precedent
 * `boot.test.ts` uses, and no infrastructure with it.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, jest, test } from "bun:test";
import { type ConfigLoader, type KPIDefinition, ConfigLoader as Loader } from "config";
import { DataIntegration, MemoryStructuredStore } from "data-integration";
import { KPI_TOOL_NAMES, makeKpiTools, type KpiTools } from "../kpi-tools";
import { AggregateToolInputSchema, FilterToolInputSchema, JoinToolInputSchema, SampleToolInputSchema } from "../op-schemas";
import { ToolInputParsingError, ToolSurfaceError } from "../errors";
import { z } from "zod";

/** The real 20-row fixture: the one the AC judge the surface's filter walk. */
const CSV = [
	"order_id,region,amount,ordered_on",
	...Array.from({ length: 20 }, (_, index) => {
		const region = index % 2 === 0 ? "south" : "north";
		return `${index + 1},${region},${10 + index * 5},2025-${String((index % 12) + 1).padStart(2, "0")}-15`;
	}),
].join("\n");

const CUSTOMER_CSV = [
	"order_id,customer",
	...Array.from({ length: 10 }, (_, index) => `${index + 1},customer_${index + 1}`),
].join("\n");

/** The committed-fixture-style catalogue: the config seed (with S1's required llm section). */
const CONF_YAML =
	"domains:\n  count: 6\n" +
	"llm:\n" +
	"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n" +
	"  subagents:\n    provider: zen\n    model: mimo-v2.5\n" +
	"  kpiGenerator:\n    provider: zen\n    model: mimo-v2.5\n" +
	"  reportWriter:\n    provider: zen\n    model: mimo-v2.5\n";

function domainYaml(id: string, name: string): string {
	return (
		`id: ${id}\nname: ${name}\ndescription: Dominio ${id} sobre los datos operativos\n` +
		`responsibility: ¿Qué es responsable ${id}?\n`
	);
}

const REVENUE_KPI_YAML = `id: revenue_by_month
domain: comercial
name: Revenue by Month
description: Ingresos por mes
sqlQuery: |
  SELECT DATE_TRUNC('month', created_at) AS period,
         SUM(amount) AS revenue
  FROM orders
  WHERE amount >= :start_amount
    AND ordered_on >= :start_date
    AND ordered_on <= :end_date
  GROUP BY DATE_TRUNC('month', created_at)
  ORDER BY period ASC
parameters:
  - name: start_amount
    type: number
    required: false
    default: 0
  - name: start_date
    type: date
    required: true
  - name: end_date
    type: date
    required: true
outputFormat: timeSeries
visualizationType: line
`;

const CHANNEL_KPI_YAML = `id: sales_by_channel
domain: comercial
name: Sales by Channel
description: Ingresos por canal
sqlQuery: |
  SELECT region AS channel,
         SUM(amount) AS revenue
  FROM orders
  WHERE region = :channel
  GROUP BY region
parameters:
  - name: channel
    type: enum
    required: true
    values:
      - south
      - north
    default: south
outputFormat: ranking
visualizationType: bar
`;

/** A no-parameter KPI whose SQL still carries placeholders, for the binder's missing-value row. */
const ORDER_COUNT_KPI_YAML = `id: order_count
domain: comercial
name: Order Count
description: Órdenes del período
sqlQuery: |
  SELECT COUNT(*) AS order_count
  FROM orders
  WHERE ordered_on >= :start_date
    AND ordered_on <= :end_date
parameters: []
outputFormat: value
visualizationType: card
`;

/** A KPI outside `comercial`, with no parameters and no placeholders, for the not-domain-locked case. */
const MONEY_KPI_YAML = `id: money_moved
domain: finanzas
name: Money Moved
description: Suma de importes
sqlQuery: SELECT SUM(amount) AS moved FROM orders
parameters: []
outputFormat: value
visualizationType: card
`;

const dirs: string[] = [];

afterEach(() => {
	while (dirs.length > 0) {
		rmSync(dirs.pop() as string, { recursive: true, force: true });
	}
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

/** The fixture catalogue on a temp root: a fresh `ConfigLoader` reads it like a cloned layer. */
function writeConfigRoot(): string {
	const root = join(tempDir("kpitools-"), "config", "kpis");
	mkdirSync(join(root, "domains"), { recursive: true });
	mkdirSync(join(root, "kpis"), { recursive: true });
	writeFileSync(join(root, "conf.yaml"), CONF_YAML);
	writeFileSync(join(root, "domains", "comercial.yaml"), domainYaml("comercial", "Comercial"));
	writeFileSync(join(root, "domains", "finanzas.yaml"), domainYaml("finanzas", "Finanzas"));
	writeFileSync(join(root, "kpis", "revenue_by_month.yaml"), REVENUE_KPI_YAML);
	writeFileSync(join(root, "kpis", "sales_by_channel.yaml"), CHANNEL_KPI_YAML);
	writeFileSync(join(root, "kpis", "order_count.yaml"), ORDER_COUNT_KPI_YAML);
	writeFileSync(join(root, "kpis", "money_moved.yaml"), MONEY_KPI_YAML);
	return root;
}

interface MemoryHarness {
	root: string;
	data: DataIntegration;
	store: MemoryStructuredStore;
	loader: ConfigLoader;
	tools: KpiTools;
	/** The ingested orders base did its own thing; a tool result's view is nameable from its id. */
	viewName(refId: string): string;
}

async function memoryHarness(options: {
	sampleLimit?: number;
	alsoCustomers?: boolean;
	allowNativeSql?: boolean;
} = {}): Promise<MemoryHarness> {
	const root = writeConfigRoot();
	const store = new MemoryStructuredStore();
	const data = new DataIntegration({ engines: { structured: store } });
	await data.ingest({ type: "csv", content: CSV }, { id: "orders", tag: "ventas" });
	if (options.alsoCustomers === true) {
		await data.ingest({ type: "csv", content: CUSTOMER_CSV }, { id: "customers", tag: "ventas" });
	}
	const loader = new Loader(root);
	const tools = makeKpiTools(loader, data, {
		sampleLimit: options.sampleLimit,
		allowNativeSql: options.allowNativeSql,
	});
	return {
		root,
		data,
		store,
		loader,
		tools,
		viewName(refId: string) {
			return `di_view_${refId.replaceAll(/[^a-zA-Z0-9_]/g, "")}`;
		},
	};
}

/** The count every derivation reads back, whatever its id. */
function enqueueViewCount(store: MemoryStructuredStore, n: number): void {
	store.enqueueCannedResult((sql) => sql.includes("COUNT") && sql.includes('FROM "di_view_ref_'), [{ n }]);
}

/** The rows a view sample read returns. */
function enqueueSample(store: MemoryStructuredStore, rows: Record<string, unknown>[]): void {
	store.enqueueCannedResult((sql) => sql.includes('FROM "di_view_ref_') && sql.includes("LIMIT ?"), rows);
}

/** get_kpi's probe path: schema introspection, the COUNT wrap, and its sample read. */
function enqueueProbe(
	store: MemoryStructuredStore,
	schema: { name: string; type: string }[],
	count: number,
	rows: Record<string, unknown>[],
): void {
	store.enqueueCannedSchema((sql) => sql.includes("__di_q"), schema);
	store.enqueueCannedResult((sql) => sql.includes("__di_count"), [{ n: count }]);
	store.enqueueCannedResult((sql) => sql.includes("__di_read"), rows);
}

/**
 * One statistics row per column, keyed by column: `describe` issues one
 * aggregate per column, and the memory store answers each with the canned row
 * the test prepared for it.
 */
function enqueueDescribeStats(
	store: MemoryStructuredStore,
	stats: Record<string, Record<string, unknown>>,
): void {
	for (const [column, row] of Object.entries(stats)) {
		store.enqueueCannedResult(
			(sql) => sql.includes('FROM "orders"') && sql.includes(`COUNT(DISTINCT "${column}")`),
			[row],
		);
	}
}

function asToolFailure(reason: unknown): ToolSurfaceError {
	expect(reason).toBeInstanceOf(ToolSurfaceError);
	return reason as ToolSurfaceError;
}

/** Run one tool call that must fail, and yield the mapped ToolSurfaceError. */
async function failureOf(call: () => Promise<unknown>): Promise<ToolSurfaceError> {
	return call().then(
		() => {
			throw new Error("expected the call to fail");
		},
		(asToolFailure),
	);
}

describe("tool registration exactness", () => {
	test("allowNativeSql=false (default): exactly the nine tools, nothing else", async () => {
		const h = await memoryHarness();
		const keys = Object.keys(h.tools).sort();
		expect(keys).toEqual([
			"aggregateReference",
			"describeDatabase",
			"describeReference",
			"filterReference",
			"getKpi",
			"joinReference",
			"makeListKpis",
			"readReference",
			"sampleReference",
		]);
		// The named surface, in order: the list tool arrives via its factory only.
		expect(KPI_TOOL_NAMES).toEqual([
			"list_kpis",
			"get_kpi",
			"describe_reference",
			"read_reference",
			"filter_reference",
			"aggregate_reference",
			"join_reference",
			"sample_reference",
			"describe_database",
		]);

		const bound = h.tools.makeListKpis("comercial");
		expect(bound.name).toBe("list_kpis");
	});

	test("allowNativeSql=true: the seam registers as a tenth tool surface record, guarded", async () => {
		const h = await memoryHarness({ allowNativeSql: true });

		const keys = Object.keys(h.tools).sort();
		expect(keys).toEqual([
			"aggregateReference",
			"describeDatabase",
			"describeReference",
			"filterReference",
			"getKpi",
			"joinReference",
			"makeListKpis",
			"nativeSql",
			"readReference",
			"sampleReference",
		]);
		expect(h.tools.nativeSql?.name).toBe("sql_query");

		// The guard fires before the store sees anything: a non-SELECT statement is
		// refused with the package's own message, and nothing recorded either way.
		const refusal = await failureOf(() => h.tools.nativeSql?.invoke({ sql: "DELETE FROM orders" }) as Promise<unknown>);
		expect(refusal.message).toBe("Probe SQL must be a single read-only SELECT statement; received \"delete\"");
		expect(h.store.statements.filter((statement) => statement.sql.includes("DELETE"))).toEqual([]);

		// And a SELECT passes the guard, its named parameters reaching the engine
		// bound (single bind: the facade's probe path is the repository's single
		// driver of both the guard and the binder). The recorded probe statement
		// carries the bound `?` and the engine parameter, never inline text.
		h.store.enqueueCannedResult((sql) => sql.includes("__di_probe_count"), [{ n: 7 }]);
		h.store.enqueueCannedResult((sql) => sql.includes("__di_probe_sample"), [{ region: "north" }]);
		const probe = (await h.tools.nativeSql?.invoke({
			sql: "SELECT region FROM orders WHERE amount > :floor",
			parameters: { floor: 20 },
		})) as { rowCount: number };
		expect(probe.rowCount).toBe(7);
		// The recorded probe statement carried the bound `?` and the engine parameter, never inline text.
		const probeStatement = h.store.statements.find((statement) => statement.sql.includes("__di_probe_count"));
		expect(probeStatement?.sql).toContain("amount > ?");
		expect(probeStatement?.sql).not.toContain(":floor");
		expect(probeStatement?.parameters).toEqual([20]);
	});
});

describe("list_kpis — the factory", () => {
	test("domain-scoped: binds one domain's KPIs as summaries", async () => {
		const h = await memoryHarness();
		const comercial = await h.tools.makeListKpis("comercial").invoke({});
		expect(comercial.map((kpi) => kpi.id).sort()).toEqual(["order_count", "revenue_by_month", "sales_by_channel"]);
		expect(comercial.find((kpi) => kpi.id === "sales_by_channel")?.parameters).toEqual([
			{ name: "channel", type: "enum", required: true },
		]);

		const finanzas = await h.tools.makeListKpis("finanzas").invoke({});
		expect(finanzas.map((kpi) => kpi.id)).toEqual(["money_moved"]);
	});

	/** The zero-input schema is the list tool's own front line, too. */
	test("a malformed payload is a repairable schema error, before anything is read", async () => {
		const h = await memoryHarness();

		const refusal = await failureOf(() => h.tools.makeListKpis("comercial").invoke({ domain: "comercial" }));
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("domain");
	});

	/** AC 10a: the tool reads the loader's live memo — no snapshot at construction time. */
	test("reads the live memo: a KPI written after construction appears on the next call", async () => {
		const h = await memoryHarness();
		const before = await h.tools.makeListKpis("finanzas").invoke({});
		expect(before.map((kpi) => kpi.id)).toEqual(["money_moved"]);

		const later: KPIDefinition = {
			id: "extra_metric",
			domain: "finanzas",
			name: "Extra",
			description: "Escrito después de la construcción",
			sqlQuery: "SELECT COUNT(*) AS n FROM orders",
			outputFormat: "value",
			visualizationType: "card",
			parameters: [],
		};
		await h.loader.write([later]);

		const after = await h.tools.makeListKpis("finanzas").invoke({});
		expect(after.map((kpi) => kpi.id).sort()).toEqual(["extra_metric", "money_moved"]);
	});
});

describe("get_kpi — bind-only execution", () => {
	/**
	 * AC 2: the SQL reaches the engine with positional `?` binds — the tool never
	 * interpolates — and the payload carries the statement it will actually run.
	 */
	test("declared parameters bind positionally; the statement echoes the binds", async () => {
		const h = await memoryHarness();
		enqueueProbe(h.store, [], 3, [{ period: "2025-02-01", revenue: 105 }]);

		const result = await h.tools.getKpi.invoke({
			kpiId: "revenue_by_month",
			parameters: { start_amount: 15, start_date: "2025-01-01", end_date: "2025-12-31" },
		});

		expect(result.kpiId).toBe("revenue_by_month");
		expect(result.reference.kind).toBe("derived");
		expect(result.sample).toEqual([{ period: "2025-02-01", revenue: 105 }]);
		// The statement as the engine will see it: `?` at every declared
		// placeholder, no value inline anywhere.
		expect(result.statement).not.toContain(":start_amount");
		expect(result.statement).not.toContain("2025-01-01");
		expect((result.statement.match(/\?/g) ?? []).length).toBe(3);
		expect(result.parameters).toEqual([15, "2025-01-01", "2025-12-31"]);
	});

	/** A declared default reaches the binder even when the caller never sent the key. */
	test("a declared default fills the bind when the caller omits the parameter", async () => {
		const h = await memoryHarness();
		enqueueProbe(h.store, [], 1, [{ channel: "south", revenue: 50 }]);

		const result = await h.tools.getKpi.invoke({ kpiId: "sales_by_channel" });

		expect(result.parameters).toEqual(["south"]);
		expect(result.statement).toContain("?");
	});

	/** AC 2 (second half): identical re-invocation collapses onto the same reference id. */
	test("identical re-invocation returns the SAME reference id at zero new cost", async () => {
		const h = await memoryHarness();
		enqueueProbe(h.store, [], 3, []);

		const first = await h.tools.getKpi.invoke({
			kpiId: "revenue_by_month",
			parameters: { start_amount: 0, start_date: "2025-01-01", end_date: "2025-12-31" },
		});
		const second = await h.tools.getKpi.invoke({
			kpiId: "revenue_by_month",
			parameters: { start_amount: 0, start_date: "2025-01-01", end_date: "2025-12-31" },
		});

		expect(second.reference.id).toBe(first.reference.id);
		// The count statement ran on the first call and on neither repeat: the
		// existing node answered, deterministic-id contract intact.
		const counts = h.store.statements.filter((statement) => statement.sql.includes("__di_count"));
		expect(counts).toHaveLength(1);
	});

	/** AC 9's first row: an unknown KPI id is the tool's own availability row, before any engine call. */
	test("an unknown KPI id is the canonical row, before anything else runs", async () => {
		const h = await memoryHarness();

		const refusal = await failureOf(() => h.tools.getKpi.invoke({ kpiId: "no_such_kpi" }));
		expect(refusal.message).toBe("No KPI 'no_such_kpi'. Available: call list_kpis.");
		expect(h.store.statements).toEqual([]);
	});

	/** A silent key-drop is the exact failure strict() exists to prevent. */
	test("an unknown top-level key on the input is rejected, naming the key", async () => {
		const h = await memoryHarness();

		const refusal = await failureOf(() =>
			h.tools.getKpi.invoke({ kpiId: "money_moved", kpi: "money_moved" }),
		);
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("kpi");
	});

	test("a missing required parameter is the expectation row, naming the whole bag", async () => {
		const h = await memoryHarness();

		const refusal = await failureOf(() => h.tools.getKpi.invoke({ kpiId: "revenue_by_month", parameters: {} }));
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toBe(
			"KPI 'revenue_by_month' expects: start_amount: number (optional, default: 0), start_date: date (required), " +
				"end_date: date (required).",
		);
	});

	/** A placeholder the KPI never declared fails before execution — the binder's own row, relayed. */
	test("an undeclared placeholder fails the bind, relayed verbatim", async () => {
		const h = await memoryHarness();

		const refusal = await failureOf(() => h.tools.getKpi.invoke({ kpiId: "order_count" }));
		expect(refusal.message).toBe('Missing value for probe parameter ":start_date"');
		expect(h.store.statements).toEqual([]);
	});
});

describe("get_kpi — any KPI id (not domain-locked)", () => {
	test("AC 10b: a KPI outside the bound domain still answers", async () => {
		const h = await memoryHarness();
		enqueueProbe(h.store, [], 1, [{ moved: 945 }]);

		const result = await h.tools.getKpi.invoke({ kpiId: "money_moved" });
		expect(result.kpiId).toBe("money_moved");
		expect(result.reference.kind).toBe("derived");
		expect(result.sample).toEqual([{ moved: 945 }]);
	});
});

describe("per-invoke session booking (no construction-time session)", () => {
	/** The derived reference the spies resolve to; its shape matters only to readSample's mock. */
	const spyReference = {
		id: "ref_spy",
		kind: "derived" as const,
		schema: [],
		rowCount: 1,
		provenance: "ventas",
		createdAt: "2025-01-01T00:00:00.000Z",
	};

	/** query (get_kpi's booking point) and read (its sample) recorded, everything else untouched. */
	function spyBookings(h: { data: DataIntegration }) {
		return {
			query: jest.spyOn(h.data, "query").mockResolvedValue(spyReference),
			read: jest.spyOn(h.data, "read").mockResolvedValue({ rows: [], schema: [], rowCount: 0 }),
		};
	}

	test("get_kpi books the invoke context's sessionId onto its derived operation", async () => {
		const h = await memoryHarness();
		const spies = spyBookings(h);

		await h.tools.getKpi.invoke({ kpiId: "money_moved" }, { sessionId: "repl-x" });

		expect(spies.query.mock.lastCall?.[3]).toEqual({ tag: "kpi:money_moved", session: "repl-x" });
	});

	test("an invoked get_kpi WITHOUT the context stays unbooked — the session is per-call data", async () => {
		const h = await memoryHarness();
		const spies = spyBookings(h);

		await h.tools.getKpi.invoke({ kpiId: "money_moved" });

		expect(spies.query.mock.lastCall?.[3]).toEqual({ tag: "kpi:money_moved", session: undefined });
	});
});

describe("the derivation tools — flat dispatch", () => {
	/** AC 3: the right facade call with the per-invoke `{ session }` — witnessed through a spy, join with two operands. */
	test("each operation dispatches to the right facade call with the option bag", async () => {
		const reference = {
			id: "ref_spy",
			kind: "derived" as const,
			schema: [],
			rowCount: 1,
			provenance: "ventas",
			createdAt: "2025-01-01T00:00:00.000Z",
		};
		const h = await memoryHarness({ alsoCustomers: true });
		enqueueSample(h.store, []);

		const spies = {
			filter: jest.spyOn(h.data, "filter").mockResolvedValue(reference),
			aggregate: jest.spyOn(h.data, "aggregate").mockResolvedValue(reference),
			join: jest.spyOn(h.data, "join").mockResolvedValue(reference),
			sample: jest.spyOn(h.data, "sample").mockResolvedValue(reference),
			// The payload sample after each mocked derivation is not the subject here.
			read: jest.spyOn(h.data, "read").mockResolvedValue({ rows: [], schema: [], rowCount: 0 }),
		};

		// The per-invoke context IS the session supplier (ADR-0003's channel):
		// every derivation tool call books its operation to "thread-42".
		const context = { sessionId: "thread-42" };
		await h.tools.filterReference.invoke({
			referenceId: "orders",
			conditions: [{ field: "amount", operator: "gt", value: 10 }],
		}, context);
		await h.tools.aggregateReference.invoke({
			referenceId: "orders",
			groupBy: ["region"],
			aggregations: { revenue: { fn: "sum", field: "amount" } },
		}, context);
		await h.tools.joinReference.invoke({
			referenceId: "orders",
			rightReferenceId: "customers",
			joinType: "inner",
			on: [{ leftField: "order_id", rightField: "order_id" }],
		}, context);
		await h.tools.sampleReference.invoke({
			referenceId: "orders",
			size: 5,
			method: "random",
			seed: 7,
		}, context);

		expect(spies.filter.mock.lastCall?.[0]).toBe("orders");
		expect(spies.filter.mock.lastCall?.[2]).toEqual({ session: "thread-42" });
		expect(spies.aggregate.mock.lastCall?.[1]).toEqual({
			groupBy: ["region"],
			aggregations: { revenue: { fn: "sum", field: "amount" } },
			orderBy: undefined,
			limit: undefined,
		});
		expect(spies.aggregate.mock.lastCall?.[2]).toEqual({ session: "thread-42" });
		// Join's asymmetry: two targets, input third, options fourth.
		expect(spies.join.mock.lastCall?.[0]).toBe("orders");
		expect(spies.join.mock.lastCall?.[1]).toBe("customers");
		expect(spies.join.mock.lastCall?.[2]).toEqual({
			joinType: "inner",
			on: [{ leftField: "order_id", rightField: "order_id" }],
		});
		expect(spies.join.mock.lastCall?.[3]).toEqual({ session: "thread-42" });
		expect(spies.sample.mock.lastCall?.[1]).toEqual({ size: 5, method: "random", seed: 7 });
	});

	/** The itemwise sample tool's operation echo — payload identical to get_kpi's, plus the literal. */
	test("payload shape: operation echo, derived reference, sample", async () => {
		const h = await memoryHarness();
		enqueueViewCount(h.store, 20);
		enqueueSample(h.store, [{ thing: 1 }]);

		const result = await h.tools.sampleReference.invoke({
			referenceId: "orders",
			size: 4,
			method: "first",
		});

		expect(result.operation).toBe("sample");
		expect(result.reference.kind).toBe("derived");
		// Inheritance: the derived node carries its parent's provenance tag.
		expect(result.reference.provenance).toBe("ventas");
		expect(result.sample).toEqual([{ thing: 1 }]);
		// And the view the facade built is the sample's own first/last shape.
		expect(h.store.viewSelectSql(h.viewName(result.reference.id))).toContain('LIMIT 4');
	});

	/** AC 5: seeded twice → same sha; a different seed → different id. */
	test("sample ids: seeded twice collapses; a different seed does not", async () => {
		const h = await memoryHarness();
		enqueueViewCount(h.store, 20);
		enqueueSample(h.store, []);

		const seeded = { referenceId: "orders", size: 5, method: "random" as const, seed: 7 };
		const first = await h.tools.sampleReference.invoke(seeded);
		const second = await h.tools.sampleReference.invoke(seeded);
		expect(second.reference.id).toBe(first.reference.id);

		const other = await h.tools.sampleReference.invoke({ ...seeded, seed: 8 });
		expect(other.reference.id).not.toBe(first.reference.id);

		// Reality recording (see the final report): an unseeded random sample's
		// operation spec is byte-identical across runs, so the kernel's
		// deterministic-id contract collapses it onto the SAME id — the card's
		// "unseeded twice → two ids" claim does not hold under any package path.
		const unseeded = { referenceId: "orders", size: 5, method: "random" as const };
		const unseededOnce = await h.tools.sampleReference.invoke(unseeded);
		const unseededTwice = await h.tools.sampleReference.invoke(unseeded);
		// Different spec from the seeded one, so a different id from it:
		expect(unseededOnce.reference.id).not.toBe(first.reference.id);
		// ...but the two unseeded runs collapse BY the deterministic contract:
		expect(unseededTwice.reference.id).toBe(unseededOnce.reference.id);
	});

	test("AC 5: first/last/random all dispatch; non-positive size is refused by the input schema", async () => {
		const h = await memoryHarness();
		// `last` needs the PARENT's row count to place the offset...
		h.store.enqueueCannedResult(
			(sql) => sql === 'SELECT COUNT(*)::BIGINT AS n FROM "orders"',
			[{ n: 20 }],
		);
		// ...then the derived view count, then the sample reads.
		enqueueViewCount(h.store, 5);
		enqueueSample(h.store, []);

		for (const method of ["first", "last", "random"] as const) {
			const result = await h.tools.sampleReference.invoke({
				referenceId: "orders",
				size: 5,
				method,
			});
			// The echo is the union's arm, not the method; the method is visible in
			// the view the kernel built for it.
			expect(result.operation).toBe("sample");
			const viewSql = h.store.viewSelectSql(h.viewName(result.reference.id)) ?? "";
			if (method === "first") {
				expect(viewSql).toContain("LIMIT 5");
				expect(viewSql).not.toContain("OFFSET");
				expect(viewSql).not.toContain("ORDER BY");
			} else if (method === "last") {
				expect(viewSql).toContain("LIMIT 5 OFFSET 15");
			} else {
				expect(viewSql).toContain("ORDER BY hash");
			}
		}

		// "size 0" never reaches the facade at all: the input schema is the front
		// line (min 1). The facade's own non-positive-size row is kernel-tested
		// and unreachable through this surface — noted in the report.
		const refusal = await failureOf(() =>
			h.tools.sampleReference.invoke({
				referenceId: "orders",
				size: 0,
			}),
		);
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("size: ");
	});

	describe("filter_reference — AC 7: all eleven operators over the real 20-row fixture", () => {
		const CASES: { operator: string; conditions: Record<string, unknown>; viewFragment: string }[] = [
			{
				operator: "eq",
				conditions: { field: "region", operator: "eq", value: "south" },
				viewFragment: `\"region\" = 'south'`,
			},
			{
				operator: "ne",
				conditions: { field: "region", operator: "ne", value: "south" },
				viewFragment: `\"region\" != 'south'`,
			},
			{
				operator: "gt",
				conditions: { field: "amount", operator: "gt", value: 15 },
				viewFragment: `\"amount\" > 15`,
			},
			{
				operator: "gte",
				conditions: { field: "amount", operator: "gte", value: 15 },
				viewFragment: `\"amount\" >= 15`,
			},
			{
				operator: "lt",
				conditions: { field: "amount", operator: "lt", value: 100 },
				viewFragment: `\"amount\" < 100`,
			},
			{
				operator: "lte",
				conditions: { field: "amount", operator: "lte", value: 100 },
				viewFragment: `\"amount\" <= 100`,
			},
			{
				operator: "in",
				conditions: { field: "region", operator: "in", value: ["south", "north"] },
				viewFragment: '"region" IN (\'south\', \'north\')',
			},
			{
				operator: "notIn",
				conditions: { field: "region", operator: "notIn", value: ["south"] },
				viewFragment: '"region" NOT IN (\'south\')',
			},
			{
				operator: "contains",
				conditions: { field: "region", operator: "contains", value: "out" },
				viewFragment: `LIKE '%out%'`,
			},
			{
				operator: "startsWith",
				conditions: { field: "region", operator: "startsWith", value: "so" },
				viewFragment: `LIKE 'so%'`,
			},
			{
				operator: "endsWith",
				conditions: { field: "region", operator: "endsWith", value: "h" },
				viewFragment: `LIKE '%h'`,
			},
		];

		for (const item of CASES) {
			test(`${item.operator} dispatches and its view is the operator's own SQL`, async () => {
				const h = await memoryHarness();
				enqueueViewCount(h.store, 5);
				enqueueSample(h.store, []);

				const result = await h.tools.filterReference.invoke({
					referenceId: "orders",
					conditions: [item.conditions as never],
				});

				expect(result.reference.kind).toBe("derived");
				expect(h.store.viewSelectSql(h.viewName(result.reference.id))).toContain(item.viewFragment);
			});
		}

		test("a real condition is a kernel FilterCondition; null equality routes to IS NULL", async () => {
			const h = await memoryHarness();
			enqueueViewCount(h.store, 5);
			enqueueSample(h.store, []);
			const result = await h.tools.filterReference.invoke({
				referenceId: "orders",
				conditions: [{ field: "region", operator: "eq", value: null }],
			});
			expect(h.store.viewSelectSql(h.viewName(result.reference.id))).toContain('"region" IS NULL');
		});

		/** Conjunction order is stable: conditions appear in input order under AND. */
		test("conjunction order is stable", async () => {
			const h = await memoryHarness();
			enqueueViewCount(h.store, 5);
			enqueueSample(h.store, []);
			const result = await h.tools.filterReference.invoke({
				referenceId: "orders",
				conditions: [
					{ field: "amount", operator: "gte", value: 15 },
					{ field: "region", operator: "eq", value: "south" },
				],
			});
			expect(h.store.viewSelectSql(h.viewName(result.reference.id))).toContain(
				'WHERE "amount" >= 15 AND "region" = \'south\'',
			);
		});

		/** An unknown column relays the facade's REQUIRE message verbatim. */
		test("an unknown column is relayed verbatim, no describe() enrichment", async () => {
			const h = await memoryHarness();

			const refusal = await failureOf(() =>
				h.tools.filterReference.invoke({
					referenceId: "orders",
					conditions: [{ field: "nope", operator: "eq", value: 1 }],
				}),
			);
			expect(refusal.message).toContain('Unknown field "nope" in filter conditions; known fields: ');
			// ...and "Known" fields are the stage the real fixture offers.
			expect(refusal.message).toContain("amount");
		});
	});

	describe("aggregate_reference", () => {
		test("AC 6: the Record<alias, {fn, field}> passes through verbatim", async () => {
			const h = await memoryHarness();
			enqueueViewCount(h.store, 6);
			enqueueSample(h.store, []);

			const result = await h.tools.aggregateReference.invoke({
				referenceId: "orders",
				groupBy: ["region"],
				aggregations: { revenue: { fn: "sum", field: "amount" }, n: { fn: "count", field: "order_id" } },
			});

			expect(result.operation).toBe("aggregate");
			const viewSql = h.store.viewSelectSql(h.viewName(result.reference.id)) ?? "";
			expect(viewSql).toContain('SUM("amount") AS "revenue"');
			expect(viewSql).toContain('COUNT("order_id") AS "n"');
		});

		test("AC 6: '*' under count is a grand total", async () => {
			const h = await memoryHarness();
			enqueueViewCount(h.store, 1);
			enqueueSample(h.store, []);

			const result = await h.tools.aggregateReference.invoke({
				referenceId: "orders",
				aggregations: { total: { fn: "count", field: "*" } },
			});
			// One input row out; the count statement the facade issued is the toy's
			// canned one, and the derived view is what the kernel built.
			expect(result.reference.rowCount).toBe(1);
			expect(h.store.viewSelectSql(h.viewName(result.reference.id))).toContain('COUNT(*) AS "total"');
		});

		/** AC 9 double-fault: the relation error outranks the input-shaped hint. */
		test("sum('*') over a GONE reference is the canonical gone-reference row, not the star hint", async () => {
			const h = await memoryHarness();

			const refusal = await failureOf(() =>
				h.tools.aggregateReference.invoke({
					referenceId: "ref_none",
					aggregations: { blown: { fn: "sum", field: "*" } },
				}),
			);
			// The mapper routes the relation first: the star hint must not mangle it.
			expect(refusal.message).toBe(
				"Reference 'ref_none' is gone. Re-run get_kpi (deterministic id when the DB is unchanged).",
			);
			expect(refusal.message).not.toContain("count('*')");
		});

		test("limit above 1000 never reaches the facade: bounded by the input schema", async () => {
			const h = await memoryHarness();
			const refusal = await failureOf(() =>
				h.tools.aggregateReference.invoke({
					referenceId: "orders",
					aggregations: { n: { fn: "count", field: "*" } },
					limit: 1001,
				}),
			);
			expect(refusal).toBeInstanceOf(ToolInputParsingError);
			expect(refusal.message).toContain("limit");
		});

		/** An unknown grouping column relays the facade's own aggregate message. */
		test("an unknown grouping column is relayed verbatim", async () => {
			const h = await memoryHarness();
			const refusal = await failureOf(() =>
				h.tools.aggregateReference.invoke({
					referenceId: "orders",
					groupBy: ["color"],
					aggregations: { n: { fn: "count", field: "*" } },
				}),
			);
			expect(refusal.message).toContain('Unknown field "color" in aggregate; known fields: ');
		});
	});

	describe("join_reference", () => {
		/** AC 4: unknown left/right on-column relays requireFields' own message, including the side. */
		test("unknown left on-column relays the facade message verbatim", async () => {
			const h = await memoryHarness({ alsoCustomers: true });

			const refusal = await failureOf(() =>
				h.tools.joinReference.invoke({
					referenceId: "orders",
					rightReferenceId: "customers",
					joinType: "inner",
					on: [{ leftField: "code_order", rightField: "order_id" }],
				}),
			);
			expect(refusal.message).toContain('Unknown field "code_order" in join (left); known fields: ');
		});

		test("unknown right on-column relays the facade message, naming the right side", async () => {
			const h = await memoryHarness({ alsoCustomers: true });

			const refusal = await failureOf(() =>
				h.tools.joinReference.invoke({
					referenceId: "orders",
					rightReferenceId: "customers",
					joinType: "inner",
					on: [{ leftField: "order_id", rightField: "client" }],
				}),
			);
			expect(refusal.message).toContain('Unknown field "client" in join (right); known fields: ');
		});

		/** AC 4: an unknown right operand is the gone-reference row. */
		test("unknown right reference is the repairable gone-reference row", async () => {
			const h = await memoryHarness({ alsoCustomers: true });

			const refusal = await failureOf(() =>
				h.tools.joinReference.invoke({
					referenceId: "orders",
					rightReferenceId: "ref_none",
					joinType: "inner",
					on: [{ leftField: "order_id", rightField: "order_id" }],
				}),
			);
			expect(refusal.message).toBe(
				"Reference 'ref_none' is gone. Re-run get_kpi (deterministic id when the DB is unchanged).",
			);
		});

		/** AC 4: duplicate right-side columns arrive aliased through the kernel's select builder. */
		test("duplicate right-side columns arrive aliased", async () => {			const h = await memoryHarness({ alsoCustomers: true });
			enqueueViewCount(h.store, 15);
			enqueueSample(h.store, []);

			const result = await h.tools.joinReference.invoke({
				referenceId: "orders",
				rightReferenceId: "customers",
				joinType: "left",
				on: [{ leftField: "order_id", rightField: "order_id" }],
			});

			const names = result.reference.schema.map((column) => column.name);
			expect(names).toContain("order_id");
			expect(names).toContain("order_id_right");
			expect(names).toContain("customer");
			// And the view is the join's own shape: two aliased operands and the ON clause.
			const viewSql = h.store.viewSelectSql(h.viewName(result.reference.id)) ?? "";
			expect(viewSql).toContain('AS l LEFT JOIN "customers" AS r ON l."order_id" = r."order_id"');
			expect(viewSql).toContain('r."order_id" AS "order_id_right"');
		});
	});
});

/**
 * The JSON-string tolerance (the production fix): models routinely stringify
 * nested arguments — the captured failure was `on` arriving as one JSON STRING
 * — so the shaped fields unwrap such payloads while garbage strings keep the
 * schema's own detailed error. Executed against the same Memory-adapter
 * harness, so a parsed payload is also a DERIVED payload.
 */
describe("the derivation tools — stringified nested args (the production shape)", () => {
	/**
	 * The PRODUCTION gate this surface is judged by: `asLangChainTool` hands
	 * langchain a STATIC JSON schema (`z.toJSONSchema`, io input / openapi-3.0)
	 * and langchain validates model tool_call args against it BEFORE the
	 * record's invoke — so the string tolerance must be JSON-schema-VISIBLE
	 * (`anyOf` carrying `{"type":"string"}`) or the tool never sees the call.
	 * The gate's other half is the STRAIGHTENED SHAPE: each tool is a plain
	 * object schema — no top-level `oneOf`/`anyOf` anywhere (the reason the
	 * four flat tools exist).
	 */
	const TOOL_SCHEMAS: { name: string; schema: z.ZodTypeAny; fields: string[] }[] = [
		{ name: "filter_reference", schema: FilterToolInputSchema, fields: ["conditions"] },
		{ name: "aggregate_reference", schema: AggregateToolInputSchema, fields: ["aggregations", "groupBy", "orderBy"] },
		{ name: "join_reference", schema: JoinToolInputSchema, fields: ["on"] },
		{ name: "sample_reference", schema: SampleToolInputSchema, fields: [] },
	];

	test("every tool is a plain object schema: NO top-level oneOf (and no top-level anyOf)", () => {
		for (const { name, schema } of TOOL_SCHEMAS) {
			const json = z.toJSONSchema(schema, { io: "input", target: "openapi-3.0" }) as Record<string, unknown>;
			expect(json.oneOf, `${name} must not be a union`).toBeUndefined();
			expect(json.anyOf, `${name} must not be a union`).toBeUndefined();
		}
	});

	test("each shaped field serializes with an anyOf carrying a raw string member", () => {
		for (const { name, schema, fields } of TOOL_SCHEMAS) {
			const json = z.toJSONSchema(schema, { io: "input", target: "openapi-3.0" }) as {
				properties?: Record<string, unknown>;
			};
			// (sample_reference declares no shaped field; the other three must.)
			for (const field of fields) {
				const anyOf = json.properties?.[field] as { anyOf?: unknown[] } | undefined;
				expect(anyOf?.anyOf, `${name}.${field} must carry an anyOf`).toBeDefined();
				// One member is the original shape; ONE is the raw string the gate
				// must let in.
				const rawStringMember = (anyOf?.anyOf ?? [])
					.map((member: unknown) => member as { type?: string })
					.some((member) => member.type === "string");
				expect(rawStringMember, `${name}.${field}'s anyOf must carry {"type":"string"}`).toBe(true);
			}
		}
	});

	/** The EXACT production arm: join whose `on` arrives as one JSON string. */
	const STRINGIFIED_ON = JSON.stringify([{ leftField: "order_id", rightField: "order_id" }]);

	test("the verbatim production payload shape parses at the schema itself (purchase_order_id vs id)", () => {
		const parsed = JoinToolInputSchema.safeParse({
			referenceId: "purchase_orders",
			rightReferenceId: "orders",
			joinType: "inner",
			on: '[{"leftField": "purchase_order_id", "rightField": "id"}]',
		});
		expect(parsed.success).toBe(true);
	});

	test("the production payload parses and executes: join with `on` as a JSON string", async () => {
		const h = await memoryHarness({ alsoCustomers: true });
		enqueueViewCount(h.store, 15);
		enqueueSample(h.store, []);

		const result = await h.tools.joinReference.invoke({
			referenceId: "orders",
			rightReferenceId: "customers",
			joinType: "inner",
			on: STRINGIFIED_ON,
		} as unknown as Parameters<KpiTools["joinReference"]["invoke"]>[0]);

		expect(result.operation).toBe("join");
		expect(result.reference.kind).toBe("derived");
		// The parsed shape is what the kernel saw — the aliased right-side join.
		expect(result.reference.schema.map((column) => column.name)).toContain("order_id_right");
	});

	test("a JSON-string `conditions` parses and executes: filter over the real fixture", async () => {
		const h = await memoryHarness();
		enqueueViewCount(h.store, 10);
		enqueueSample(h.store, []);

		const result = await h.tools.filterReference.invoke({
			referenceId: "orders",
			conditions: JSON.stringify([{ field: "region", operator: "eq", value: "south" }]),
		} as unknown as Parameters<KpiTools["filterReference"]["invoke"]>[0]);

		expect(result.reference.kind).toBe("derived");
		expect(h.store.viewSelectSql(h.viewName(result.reference.id))).toContain(`"region" = 'south'`);
	});

	test("a JSON-string `aggregations` record parses and executes", async () => {
		const h = await memoryHarness();
		enqueueViewCount(h.store, 6);
		enqueueSample(h.store, []);

		const result = await h.tools.aggregateReference.invoke({
			referenceId: "orders",
			groupBy: JSON.stringify(["region"]),
			aggregations: JSON.stringify({ revenue: { fn: "sum", field: "amount" } }),
		} as unknown as Parameters<KpiTools["aggregateReference"]["invoke"]>[0]);

		expect(result.operation).toBe("aggregate");
		const viewSql = h.store.viewSelectSql(h.viewName(result.reference.id)) ?? "";
		expect(viewSql).toContain('SUM("amount") AS "revenue"');
	});

	test("an invalid JSON string is NOT unwrapped: the schema's detailed error names the path", async () => {
		const h = await memoryHarness({ alsoCustomers: true });

		const refusal = await failureOf(() =>
			h.tools.joinReference.invoke({
				referenceId: "orders",
				rightReferenceId: "customers",
				joinType: "inner",
				on: '[{"leftField": "purchase_order_id"',
			}),
		);
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("on");
		expect(h.store.statements).toEqual([]);
	});

	test("a string that parses to a NON-shaped value stays itself: the zod error fires unchanged", async () => {
		const h = await memoryHarness();

		const refusal = await failureOf(() =>
			h.tools.sampleReference.invoke({
				referenceId: "orders",
				size: JSON.stringify(5),
			}),
		);
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("size: ");
	});
});

describe("describe_reference", () => {
	/** Rich numeric moments only for BIGINT/DOUBLE columns; VARCHAR columns carry what they can. */
	const ALL_STATS = {
		order_id: {
			row_count: 20, non_null: 20, unique_count: 20, min_v: 1, max_v: 20, mean_v: 10.5, median_v: 10.5, stddev_v: 5.9,
		},
		region: { row_count: 20, non_null: 20, unique_count: 2, min_v: "north", max_v: "south" },
		amount: {
			row_count: 20, non_null: 20, unique_count: 20, min_v: 10, max_v: 105, mean_v: 57.5, median_v: 57.5, stddev_v: 30.0,
		},
		ordered_on: { row_count: 20, non_null: 20, unique_count: 12, min_v: "2025-01-15", max_v: "2025-12-15" },
	};

	test("statistics of a base reference: every column, numeric moments only for numeric columns", async () => {
		const h = await memoryHarness();
		enqueueDescribeStats(h.store, ALL_STATS);

		const description = (await h.tools.describeReference.invoke({ referenceId: "orders" })) as {
			reference: { id: string; kind: string };
			statistics: Record<string, { count: number; min?: unknown; mean?: number; median?: number }>;
		};

		expect(description.reference.kind).toBe("base");
		expect(Object.keys(description.statistics).sort()).toEqual(["amount", "order_id", "ordered_on", "region"]);
		expect(description.statistics.amount?.count).toBe(20);
		expect(description.statistics.amount?.mean).toBe(57.5);
		expect(description.statistics.amount?.median).toBe(57.5);
		// A non-numeric column carries min/max and nothing numeric.
		expect(description.statistics.region?.min).toBe("north");
		expect(description.statistics.region?.mean).toBeUndefined();
	});

	test("a fields filter narrows describe to the named columns", async () => {
		const h = await memoryHarness();
		enqueueDescribeStats(h.store, { amount: ALL_STATS.amount, region: ALL_STATS.region });

		const description = (await h.tools.describeReference.invoke({
			referenceId: "orders",
			fields: ["amount", "region"],
		})) as {
			statistics: Record<string, unknown>;
		};
		expect(Object.keys(description.statistics).sort()).toEqual(["amount", "region"]);
	});

	test("an unknown reference id is the repairable row, recoverable by re-running get_kpi", async () => {
		const h = await memoryHarness();
		const refusal = await failureOf(() => h.tools.describeReference.invoke({ referenceId: "ref_none" }));
		expect(refusal.message).toBe(
			"Reference 'ref_none' is gone. Re-run get_kpi (deterministic id when the DB is unchanged).",
		);
	});
});

describe("describe_database", () => {
	test("AC 8: the whole catalog lists every durable base with all columns, with NO package change", async () => {
		const h = await memoryHarness({ alsoCustomers: true });

		const entries = (await h.tools.describeDatabase.invoke({})) as {
			id: string;
			rowCount: number;
			schema: { name: string; type: string }[];
			provenance: string | null;
		}[];

		expect(entries.map((entry) => entry.id).sort()).toEqual(["customers", "orders"]);
		const orders = entries.find((entry) => entry.id === "orders");
		expect(orders?.rowCount).toBe(20);
		expect(orders?.provenance).toBe("ventas");
		// ALL columns, name and type as the mapper inferred them (memory: no date type).
		expect(orders?.schema.map((column) => `${column.name}:${column.type}`).sort()).toEqual(
			["amount:BIGINT", "order_id:BIGINT", "ordered_on:VARCHAR", "region:VARCHAR"].sort(),
		);
	});

	test("the tables filter narrows; an unknown id is a repairable hint", async () => {
		const h = await memoryHarness({ alsoCustomers: true });

		const narrowed = (await h.tools.describeDatabase.invoke({ tables: ["orders"] })) as { id: string }[];
		expect(narrowed.map((entry) => entry.id)).toEqual(["orders"]);

		const refusal = await failureOf(() => h.tools.describeDatabase.invoke({ tables: ["orders", "nope"] }));
		expect(refusal.message).toBe("No base reference(s) 'nope' in the catalog. Available tables: orders, customers");
	});
});

/**
 * The real-engine suite: a local DuckDB file, the same zero-infra precedent
 * `boot.test.ts` uses. Only the claims a memory store physically cannot witness
 * live here: engine error relays, row-evaluated filter semantics, and recovery
 * across a restart.
 */
describe("the derivation tools — engine semantics (real DuckDB)", () => {
	let paths: string[] = [];

	afterEach(() => {
		while (paths.length > 0) {
			rmSync(paths.pop() as string, { force: true });
		}
	});

	function duckdbFacade(): DataIntegration {
		const file = join(tempDir("kpitools-db-"), "tools.db");
		paths.push(file, `${file}.wal`);
		return new DataIntegration({ config: { structured: { databasePath: file } } });
	}

	test("AC 7 (rows): an lt filter is evaluated by the engine over the real fixture", async () => {
		const data = duckdbFacade();
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "orders", tag: "ventas" });
			const tools = makeKpiTools(new Loader(writeConfigRoot()), data);

			const result = await tools.filterReference.invoke({
				referenceId: "orders",
				conditions: [{ field: "amount", operator: "lt", value: 30 }],
			});
			expect(result.reference.kind).toBe("derived");

			const read = await data.read(result.reference, { limit: 100 });
			// 10 + i*5 < 30 for i = 0, 1, 2, 3 → four rows survive a real evaluation.
			expect(read.rows).toHaveLength(4);
			expect(read.rows.map((row) => Number(row.amount)).every((amount) => amount < 30)).toBe(true);
		} finally {
			await data.close();
		}
	});

	test("AC 4 (engine): an incomparable join relays the engine's binder/conversion message verbatim", async () => {
		const data = duckdbFacade();
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "orders" });
			// Same column name, incomparable type: order_id quoted text vs BIGINT.
			await data.ingest({ type: "csv", content: 'order_id,stuff\n"o1",acme\n' }, { id: "mixins" });
			const tools = makeKpiTools(new Loader(writeConfigRoot()), data);

			// No pre-flight type check exists anywhere in the kernel — this is the
			// documented fact — so the mismatch surfaces at execution, and the tool
			// relays the engine's message verbatim (the wrapper's text is dropped).
			const refusal = await failureOf(() =>
				tools.joinReference.invoke({
					referenceId: "orders",
					rightReferenceId: "mixins",
					joinType: "inner",
					on: [{ leftField: "order_id", rightField: "order_id" }],
				}),
			);
			expect(refusal.message).toContain("Conversion Error");
			expect(refusal.message).not.toContain("Failed to create view");
		} finally {
			await data.close();
		}
	});

	test("AC 6 (engine): sum over '*' relays the binder message with the tool's pre-hint, and no type claim", async () => {
		const data = duckdbFacade();
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "orders" });
			const tools = makeKpiTools(new Loader(writeConfigRoot()), data);

			const refusal = await failureOf(() =>
				tools.aggregateReference.invoke({
					referenceId: "orders",
					aggregations: { blown: { fn: "sum", field: "*" } },
				}),
			);
			// The tool's minimal pre-hint...
			expect(refusal.message).toContain("count('*') counts every row");
			// ...then the engine's binder message, verbatim...
			expect(refusal.message).toContain("Binder Error: No function matches the given name and argument types 'sum()'");
			// ...and the tool's own hint claims no column type anywhere. (The engine's
			// candidate-function list is the engine's own text, relayed verbatim.)
			const hinted = refusal.message.slice(0, refusal.message.indexOf("Binder Error"));
			expect(hinted).not.toMatch(/INTEGER|VARCHAR|DOUBLE/);
		} finally {
			await data.close();
		}
	});

	/** AC 9: unknown-reference-after-restart simulation — fresh facade, same durable base. */
	test("AC 9: a fresh facade over the same durable base re-derives the same id, and the gone row repairs", async () => {
		const file = join(tempDir("kpitools-db-"), "restart.db");
		paths.push(file, `${file}.wal`);
		const first = new DataIntegration({ config: { structured: { databasePath: file } } });
		await first.ingest({ type: "csv", content: CSV }, { id: "orders", tag: "ventas" });
		const loader = new Loader(writeConfigRoot());

		const firstTools = makeKpiTools(loader, first);
		// money_moved has no placeholders and defaults to an unbounded SELECT over the base.
		const firstResult = await firstTools.getKpi.invoke({ kpiId: "money_moved" });
		expect(firstResult.reference.kind).toBe("derived");
		await first.close();

		// The "restart": a fresh facade over the same database path. Byte-state is
		// durable there (base table + lineage node), so the same KPI id derives the
		// same reference id — the recovery is re-running get_kpi, and the derived
		// id does not survive only because the view does.
		const second = new DataIntegration({ config: { structured: { databasePath: file } } });
		try {
			const secondTools = makeKpiTools(loader, second);
			const reopened = await secondTools.getKpi.invoke({ kpiId: "money_moved" });
			expect(reopened.reference.id).toBe(firstResult.reference.id);

			// ...and the unknown-reference row stays repairable beside that: a gone
			// id names its recovery, and the fresh base still answers.
			const refusal = await failureOf(() =>
				secondTools.filterReference.invoke({
					referenceId: "ref_none",
					conditions: [{ field: "amount", operator: "gt", value: 10 }],
				}),
			);
			expect(refusal.message).toBe(
				"Reference 'ref_none' is gone. Re-run get_kpi (deterministic id when the DB is unchanged).",
			);
		} finally {
			await second.close();
		}
	});
});

describe("read_reference — paging (real DuckDB)", () => {
	let paths: string[] = [];

	afterEach(() => {
		while (paths.length > 0) {
			rmSync(paths.pop() as string, { force: true });
		}
	});

	function duckdbFacade(): DataIntegration {
		const file = join(tempDir("kpitools-read-"), "read.db");
		paths.push(file, `${file}.wal`);
		return new DataIntegration({ config: { structured: { databasePath: file } } });
	}

	test("limit+offset returns the paged slice; no offset stays byte-identical to the pre-paging default", async () => {
		const data = duckdbFacade();
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "orders" });
			const tools = makeKpiTools(new Loader(writeConfigRoot()), data);

			const paged = (await tools.readReference.invoke({ referenceId: "orders", limit: 5, offset: 10 })) as {
				rows: Record<string, unknown>[];
			};
			// The paged window IS the slice the kernel's own read returns for the
			// same options — the tool is a pass-through, and the slice is the
			// engine's row-ordered tail.
			expect(paged.rows).toEqual((await data.read("orders", { limit: 5, offset: 10 })).rows);
			expect(paged.rows.map((row) => Number(row.order_id))).toEqual([11, 12, 13, 14, 15]);

			// No offset → byte-identical to today: the tool's cap, the same rows
			// the facade returns for that limit, no OFFSET clause of its own.
			const unpaged = (await tools.readReference.invoke({ referenceId: "orders" })) as {
				rows: Record<string, unknown>[];
				schema: unknown[];
			};
			expect(unpaged.rows).toHaveLength(10);
			expect(unpaged.rows).toEqual((await data.read("orders", { limit: 10 })).rows);
		} finally {
			await data.close();
		}
	});

	test("a negative offset fails the input schema before the facade is reached", async () => {
		const data = duckdbFacade();
		try {
			await data.ingest({ type: "csv", content: CSV }, { id: "orders" });
			const tools = makeKpiTools(new Loader(writeConfigRoot()), data);
			const read = jest.spyOn(data, "read");

			const refusal = await failureOf(() => tools.readReference.invoke({ referenceId: "orders", offset: -1 }));

			expect(refusal).toBeInstanceOf(ToolInputParsingError);
			expect(read).not.toHaveBeenCalled();
		} finally {
			await data.close();
		}
	});
});
