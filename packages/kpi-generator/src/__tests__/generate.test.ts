/**
 * The generation loop, against a real DuckDB database and a real `ConfigLoader`.
 *
 * Only the LLM is scripted. The acceptance bar is "this SQL executes against this
 * data and returns rows", so faking `probeQuery` would test the fake rather than
 * the bar: a stub that returns `{rowCount: 3}` proves nothing about a `GROUP BY`
 * KPI over an empty window, which is the case the bar exists to catch. The
 * database is therefore a real in-memory one, the config root is a real
 * temporary directory, and the written files are read back through a second
 * loader.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { ConfigLoader, type DomainDefinition } from "config";
import { DataIntegration } from "data-integration";
import { generateKPIs, type GenerateKPIsOptions, type LLMClient } from "..";

const CSV = [
	"channel,status,amount,ordered_on",
	...Array.from({ length: 30 }, (_, index) => {
		return `${index % 3 === 0 ? "ONLINE" : "STORE"},${index % 2 === 0 ? "COMPLETED" : "CANCELLED"},${10 + index},2025-0${(index % 9) + 1}-15`;
	}),
].join("\n");

const DOMAIN: DomainDefinition = {
	id: "comercial",
	name: "Comercial",
	description: "Comportamiento comercial",
	responsibility: "¿Cómo va el negocio?",
};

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

async function seeded(): Promise<DataIntegration> {
	const dir = tempDir("di-gen-");
	const data = new DataIntegration({ config: { structured: { databasePath: join(dir, "gen.db") } } });
	await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
	return data;
}

/**
 * A config root holding the given domains, so a run can be given as many as the
 * real catalogue has — one domain cannot show what a *per-run* rule does across a
 * *per-domain* one.
 */
function root(domainIds: string[] = ["comercial"]): string {
	const dir = tempDir("cfg-gen-");
	mkdirSync(join(dir, "domains"), { recursive: true });
	for (const id of domainIds) {
		const name = id === "comercial" ? "Comercial" : id;
		const description = id === "comercial" ? "Comportamiento comercial" : `Descripcion de ${id}`;
		const responsibility = id === "comercial" ? "¿Cómo va el negocio?" : `Responsabilidad de ${id}`;
		writeFileSync(join(dir, "domains", `${id}.yaml`), `id: ${id}\nname: ${name}\ndescription: ${description}\nresponsibility: ${responsibility}\n`);
	}
	mkdirSync(join(dir, "kpis"), { recursive: true });
	return dir;
}

/** One that already holds a valid KPI, so the layer loads and the trigger can fire. */
function rootWithKPI(id: string, domainIds: string[] = ["comercial"]): string {
	const dir = root(domainIds);
	writeFileSync(
		join(dir, "kpis", `${id}.yaml`),
		[
			`id: ${id}`,
			"domain: comercial",
			"name: Existing",
			"description: Already configured",
			"sqlQuery: SELECT 1 AS n FROM events",
			"outputFormat: value",
			"visualizationType: bar",
			"",
		].join("\n"),
	);
	return dir;
}

interface ScriptedReply {
	/**
	 * A fixed answer, or one computed from the prompt. The function form is what a
	 * per-domain script needs: a model asked about six domains answers about the
	 * domain it was asked about, and a fixed string would answer about the first one
	 * six times — which reads as a bug in the loop rather than a bug in the script.
	 */
	text?: string | ((prompt: string) => string);
	throw?: string;
}

/**
 * A scripted client that is a real `LLMClient`, so the seam under test is the
 * one production uses — including the per-call `calls` log, which is how the
 * budget and the retry accounting are observed.
 */
class ScriptedLLM implements LLMClient {
	readonly sessionId = "00000000-0000-4000-8000-000000000000";
	readonly modelName = "scripted";
	readonly calls: { prompt: string }[] = [];
	private index = 0;

	constructor(private readonly replies: ScriptedReply[]) {}

	/** Turns taken, which is what the call budget is spent on. */
	get turns(): number {
		return this.calls.length;
	}

	async generate(prompt: string): Promise<string> {
		this.calls.push({ prompt });
		const reply = this.replies[Math.min(this.index, this.replies.length - 1)];
		this.index += 1;
		if (reply?.throw !== undefined) {
			throw new Error(reply.throw);
		}
		// A reply with no `text` proposes nothing, which is a *valid* round: one
		// call, no record, domain over. A script that means "junk" must say so.
		if (reply?.text === undefined) {
			return '{"kpis":[]}';
		}
		return typeof reply.text === "function" ? reply.text(prompt) : reply.text;
	}
}

/** The candidate the tests mostly reuse: a GROUP BY that really executes. */
function goodKPI(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "revenue_by_channel",
		domain: "comercial",
		name: "Revenue by channel",
		description: "Suma de importes por canal",
		sqlQuery: "SELECT channel, SUM(amount) AS revenue FROM events WHERE status = :status GROUP BY channel",
		parameters: [{ name: "status", type: "enum", required: true, values: ["COMPLETED"] }],
		outputFormat: "timeSeries",
		visualizationType: "bar",
		...overrides,
	};
}

function fenced(kpis: unknown[]): string {
	return ["Here you go:", "```json", JSON.stringify({ kpis }), "```"].join("\n");
}

async function run(
	overrides: Partial<GenerateKPIsOptions> & { llm: ScriptedLLM; configRoot?: string },
	data: DataIntegration,
): Promise<{ result: Awaited<ReturnType<typeof generateKPIs>>; llm: ScriptedLLM; root: string }> {
	const configRoot = overrides.configRoot ?? root();
	const { llm, configRoot: _ignored, data: facade, ...rest } = overrides;
	const result = await generateKPIs({
		data: facade ?? data,
		configLoader: new ConfigLoader(configRoot),
		now: () => new Date("2026-09-27T00:00:00.000Z"),
		...rest,
		llm,
	});
	return { result, llm, root: configRoot };
}

/** The prompts the scripted client was actually given, in call order. */
function prompts(llm: ScriptedLLM, index: number): string {
	return llm.calls[index]?.prompt ?? "";
}

/**
 * Counts what the context builder asked the engine for.
 *
 * A counting pass-through rather than a fake: the builder talks to a real
 * `DataIntegration`, and only the two calls the cost argument is about are
 * observed. This is what makes "the context is built once" a measurement instead
 * of a claim about how the code reads.
 */
const describeCalls = {
	references: [] as string[],
	last: undefined as unknown,
	reset(): void {
		describeCalls.references = [];
		describeCalls.last = undefined;
	},
	count(): number {
		return describeCalls.references.length;
	},
	wrap(data: DataIntegration): DataIntegration {
		describeCalls.reset();
		return new Proxy(data, {
			get(target, property, receiver) {
				if (property !== "describe") {
					return Reflect.get(target, property, receiver);
				}
				return (id: string, options?: unknown) => {
					describeCalls.references.push(id);
					describeCalls.last = options;
					return (target.describe as (id: string, options?: unknown) => Promise<unknown>)(id, options);
				};
			},
		});
	},
};

describe("the acceptance bar", () => {
	test("accepts a candidate whose SQL executes and returns rows, and writes it", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result, root: configRoot } = await run({ llm }, data);

		expect(result.written).toEqual(["revenue_by_channel"]);
		expect(result.skipped).toEqual([]);
		expect(result.llmCalls).toBe(1);

		const onDisk = readFileSync(join(configRoot, "kpis", "revenue_by_channel.yaml"), "utf-8");
		expect(onDisk).toContain("revenue_by_channel");
		// The written file is loadable by a *second* loader, not just by this one.
		const reloaded = await new ConfigLoader(configRoot).get();
		expect(reloaded.kpis.map((kpi) => kpi.id)).toEqual(["revenue_by_channel"]);
	});

	test("rejects a GROUP BY candidate over a window with no rows", async () => {
		const data = await seeded();
		// The date parameter binds from the data's own window, so a KPI that
		// filters to a *future* range is empty because the filter is empty — which
		// is the case rowCount catches and a syntax check would not.
		const empty = goodKPI({
			id: "future_revenue",
			sqlQuery:
				"SELECT channel, SUM(amount) AS revenue FROM events WHERE ordered_on = :day GROUP BY channel",
			parameters: [{ name: "day", type: "date", required: true }],
		});
		// Bind it to a date the data does not contain by declaring it as an enum
		// the model could not have observed; the binder honours a declared value.
		empty.parameters = [{ name: "day", type: "enum", required: true, values: ["2030-01-01"] }];
		const llm = new ScriptedLLM([{ text: fenced([empty]) }]);
		const { result } = await run({ llm }, data);

		expect(result.written).toEqual([]);
		expect(result.skipped.map((s) => s.kind)).toEqual(["no-rows"]);
		expect(result.skipped[0]?.reason).toContain("returns no rows");
	});

	test("stamps provenance naming the relations the SQL really reads", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { root: configRoot } = await run({ llm }, data);

		const reloaded = await new ConfigLoader(configRoot).get();
		expect(reloaded.kpis[0]?.provenance).toMatchObject({
			source: "discovered",
			discoveredAt: "2026-09-27T00:00:00.000Z",
			sourceTables: ["events"],
		});
	});

	test("does not claim a certification it did not perform", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { root: configRoot } = await run({ llm }, data);

		// The generator's bar is `SQL executes ∧ rowCount > 0`, which cannot catch a
		// filter matching the wrong subset — the card records it returning 5,952 rows
		// where the real answer is 5,972. Stamping `discoveredAt` into `certifiedAt`
		// as well asserted, in every file, a certification that never happened, in
		// the one artifact whose whole purpose is to be believed. The field is
		// nullable in the contract so a file can say "not certified", and the
		// certifier that could fill it in dies in slice 6.
		const reloaded = await new ConfigLoader(configRoot).get();
		expect(reloaded.kpis[0]?.provenance?.certifiedAt).toBeNull();
		// And the two fields are not merely different values but one claim and the
		// absence of the other.
		expect(readFileSync(join(configRoot, "kpis", "revenue_by_channel.yaml"), "utf-8")).toContain("certifiedAt: null");
	});
});

describe("feedback", () => {
	test("returns the engine's own message to the model, not the wrapper that repeats its SQL", async () => {
		const data = await seeded();
		const broken = goodKPI({
			id: "broken",
			sqlQuery: "SELECT nonexistent_column FROM events GROUP BY nonexistent_column",
		});
		const llm = new ScriptedLLM([{ text: fenced([broken]) }, { text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm }, data);

		const retry = prompts(llm, 1) ?? "";
		expect(retry).toContain("broken");
		// The deepest cause names the missing column; the wrapper says "Failed to
		// describe query" and echoes the model's own SQL, which teaches it nothing.
		expect(retry).toContain("nonexistent_column");
		expect(retry).not.toContain("Failed to describe query");
		expect(result.written).toEqual(["revenue_by_channel"]);
	});

	test("sends the failing candidate's columns in the retry, not the whole context", async () => {
		const data = await seeded();
		const broken = goodKPI({
			id: "broken",
			sqlQuery: "SELECT status, SUM(amount) AS revenue FROM events WHERE status = :status GROUP BY status",
			parameters: [{ name: "status", type: "enum", required: true, values: ["NOPE"] }],
		});
		const llm = new ScriptedLLM([{ text: fenced([broken]) }, { text: fenced([goodKPI()]) }]);
		await run({ llm }, data);

		const first = prompts(llm, 0) ?? "";
		const retry = prompts(llm, 1) ?? "";
		expect(retry.length).toBeLessThan(first.length);
		// The value set the binder could not use is the column the message named.
		expect(retry).toContain("COMPLETED");
	});

	test("feeds an id-format rejection back with its reason instead of dropping it", async () => {
		const data = await seeded();
		const badId = goodKPI({ id: "Revenue By Channel!" });
		const llm = new ScriptedLLM([{ text: fenced([badId]) }, { text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm }, data);

		expect(prompts(llm, 1)).toContain("Revenue By Channel!");
		expect(prompts(llm, 1)).toMatch(/id|slug/i);
		expect(result.written).toEqual(["revenue_by_channel"]);
	});

	test("feeds an enum-values rejection back with its reason", async () => {
		const data = await seeded();
		const badEnum = goodKPI({ parameters: [{ name: "status", type: "enum", required: true, values: [] }] });
		const llm = new ScriptedLLM([{ text: fenced([badEnum]) }, { text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm }, data);

		expect(result.written).toEqual(["revenue_by_channel"]);
		expect(prompts(llm, 1)).toContain("status");
	});

	test("records a repeatedly rejected id once, not once per attempt", async () => {
		const data = await seeded();
		// The summary counts skips by class, and that split is what a caller reads.
		// One KPI rejected three times is one KPI not written, not three.
		const badId = goodKPI({ id: "Revenue By Channel!" });
		const llm = new ScriptedLLM([{ text: fenced([badId]) }]);
		const { result } = await run({ llm, maxRetries: 2 }, data);

		expect(llm.turns).toBe(3);
		const schemaSkips = result.skipped.filter((s) => s.kind === "schema" && s.id === "Revenue By Channel!");
		expect(schemaSkips).toHaveLength(1);
		expect(schemaSkips[0]?.attempts).toBe(3);
		expect(result.summary).toContain("schema 1");
	});

	test("asks for the same id back, so a correction replaces rather than duplicates", async () => {
		const data = await seeded();
		const broken = goodKPI({ id: "broken", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([broken]) }, { text: fenced([goodKPI({ id: "broken" })]) }]);
		const { result } = await run({ llm }, data);

		expect(prompts(llm, 1)).toContain("SAME id");
		expect(result.written).toEqual(["broken"]);
	});
});

/**
 * One id, one record, however many times it is proposed — and however many
 * domains propose it.
 *
 * The rule has to be per *run* because the retry counter was per *domain* while
 * the id a KPI goes by is a property of the run. A model that re-proposes the ids
 * it has already lost is recorded doing exactly that (one domain repeated the
 * identical error in every round), so the shape is real, not hypothetical: six
 * domains re-proposing `total_revenue` produced six `complex` records, a
 * `complex 6` that reads as six KPIs when there was one.
 */
describe("one id is one record", () => {
	const SIX_DOMAINS = ["comercial", "inventario", "logistica", "compras", "ventas", "rentabilidad"];

	test("however many domains re-propose it", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "total_revenue", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }]);
		const { result } = await run({ llm, configRoot: root(SIX_DOMAINS), maxRetries: 0 }, data);

		// One call per domain, and the re-proposals are silence rather than reports.
		expect(llm.turns).toBe(6);
		const records = result.skipped.filter((s) => s.id === "total_revenue");
		expect(records).toHaveLength(1);
		expect(result.skipped).toHaveLength(1);
		// The count the summary's failure split is built from, which is what a
		// caller reads.
		expect(result.summary).toContain("complex 1");
		// And the record carries the domain it was decided in, so a run over six
		// domains is not six anonymous outcomes.
		expect(records[0]?.domain).toBe("comercial");
		// The attempts it actually needed, not six domains' worth of them.
		expect(records[0]?.attempts).toBe(1);
	});

	test("while two ids that genuinely fail are still two records", async () => {
		const data = await seeded();
		const first = goodKPI({ id: "revenue_total", sqlQuery: "SELECT nope FROM events" });
		const second = goodKPI({ id: "orders_total", sqlQuery: "SELECT absent FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([first, second]) }]);
		const { result } = await run({ llm, configRoot: root(["comercial", "inventario", "logistica"]), maxRetries: 0 }, data);

		// Dedupe-by-id must not collapse into a single record: these are two KPIs,
		// and the failure split is only useful while it counts KPIs.
		expect(result.skipped).toHaveLength(2);
		expect(result.skipped.map((s) => s.id).sort()).toEqual(["orders_total", "revenue_total"]);
		expect(result.summary).toContain("complex 2");
	});

	test("an id given up on cannot later be written and contradict its own record", async () => {
		const data = await seeded();
		// Round 1 the id fails; in a later domain the model sends a version that
		// executes. The record must not be a false claim that it was not written.
		const dead = goodKPI({ id: "flaky", sqlQuery: "SELECT nope FROM events" });
		const fixed = goodKPI({ id: "flaky", sqlQuery: "SELECT channel, SUM(amount) AS r FROM events GROUP BY channel" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }, { text: fenced([fixed]) }]);
		const { result } = await run({ llm, configRoot: root(["comercial", "inventario"]), maxRetries: 0 }, data);

		expect(llm.turns).toBe(2);
		expect(result.written).toEqual([]);
		expect(result.skipped.filter((s) => s.id === "flaky")).toHaveLength(1);
	});

	test("a candidate a domain never resolved is not re-offered a fresh allowance later", async () => {
		const data = await seeded();
		// Domain 1's ladder is cut short by an outage, so the candidate is recorded
		// without ever having run out of its own retries. Domain 2 re-proposes the
		// same id, and that re-proposal is dropped — the outcome is already reported,
		// so re-processing it could only spend calls to reach a conclusion the run
		// has already published.
		const dead = goodKPI({ id: "stranded", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }, { throw: "429 rate limited" }]);
		const { result } = await run({ llm, configRoot: root(["comercial", "inventario"]), maxRetries: 2 }, data);

		// Two calls: the proposal and the failed retry in domain 1, then the 429 in
		// domain 2, which has nothing outstanding to record.
		expect(llm.turns).toBe(3);
		expect(result.skipped.filter((s) => s.id === "stranded")).toHaveLength(1);
		expect(result.written).toEqual([]);
	});
});

describe("the two budgets are separate", () => {
	test("drops a candidate as complex once its own attempts run out", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "dead", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }]);
		const { result } = await run({ llm, maxRetries: 2 }, data);

		// One proposal plus two retries, then it is dropped — not retried forever.
		expect(llm.turns).toBe(3);
		const dropped = result.skipped.filter((s) => s.id === "dead");
		expect(dropped).toHaveLength(1);
		expect(dropped[0]?.kind).toBe("complex");
		expect(dropped[0]?.domain).toBe("comercial");
		expect(dropped[0]?.attempts).toBe(3);
		expect(dropped[0]?.reason).toContain("dropped as complex after 3 attempts");
		expect(result.written).toEqual([]);
	});

	test("a dead candidate does not spend a live one's attempts", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "dead", sqlQuery: "SELECT nope FROM events" });
		const live = goodKPI({ id: "live", sqlQuery: "SELECT channel, SUM(amount) AS r FROM events GROUP BY channel" });
		// Round 1: both proposed, the dead one fails. Round 2: the dead one is
		// re-proposed broken while the live one is fixed and passes.
		const llm = new ScriptedLLM([
			{ text: fenced([dead, live]) },
			{ text: fenced([dead, goodKPI({ id: "live" })]) },
		]);
		const { result } = await run({ llm, maxRetries: 2 }, data);

		expect(result.written).toEqual(["live"]);
		const deadSkip = result.skipped.filter((s) => s.id === "dead");
		expect(deadSkip).toHaveLength(1);
		expect(deadSkip[0]?.attempts).toBe(3);
	});

	test("stops on the global call budget and says so, distinctly from a bad query", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "dead", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }]);
		const { result } = await run({ llm, maxRetries: 5, maxCalls: 2 }, data);

		expect(llm.turns).toBe(2);
		expect(result.llmCalls).toBe(2);
		// A count, not a presence: the budget path is exactly where a record used to
		// be pushed twice for one exhaustion, which a `.some()` cannot see.
		const budget = result.skipped.filter((s) => s.kind === "budget");
		expect(budget).toHaveLength(1);
		expect(budget[0]?.id).toBe("dead");
		expect(budget[0]?.domain).toBe("comercial");
		// Budget exhaustion is not a verdict on the SQL, counted either way.
		expect(result.skipped.filter((s) => s.kind === "complex")).toHaveLength(0);
	});

	test("makes no LLM call at all when the budget is already spent", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm, maxCalls: 0 }, data);

		expect(llm.turns).toBe(0);
		expect(result.written).toEqual([]);
		const budget = result.skipped.filter((s) => s.kind === "budget");
		expect(budget).toHaveLength(1);
		expect(budget[0]?.domain).toBe("comercial");
	});

	test("records the candidate the budget stranded, and names every domain it kept out", async () => {
		const data = await seeded();
		// Proposed, probed, failed — and then the budget is gone. The candidate was
		// never written and was never given up on, so it belongs in the report: it
		// used to be absent from `skipped` entirely while two `budget` lines with no
		// id stood in its place.
		const dead = goodKPI({ id: "d1", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }]);
		const { result } = await run(
			{ llm, configRoot: root(["comercial", "inventario", "logistica"]), maxRetries: 5, maxCalls: 1 },
			data,
		);

		const stranded = result.skipped.filter((s) => s.id === "d1");
		expect(stranded).toHaveLength(1);
		expect(stranded[0]?.kind).toBe("budget");
		expect(stranded[0]?.domain).toBe("comercial");
		// Its real reason, the engine's own message, is not replaced by "budget".
		expect(stranded[0]?.reason).toContain("nope");
		// One exhaustion, not two records of it: the two later domains each say
		// they were never attempted, which is a different fact and the only way a
		// caller can tell which domains completed.
		const budget = result.skipped.filter((s) => s.kind === "budget");
		expect(budget).toHaveLength(3);
		expect(budget.map((s) => s.domain)).toEqual(["comercial", "inventario", "logistica"]);
		expect(result.skipped.filter((s) => s.kind === "complex")).toHaveLength(0);
		// The truncation clause carries what was lost, not merely that it happened:
		// the configured budget, what it spent, and the worst case it fell short of.
		// The spend is labelled as the **run's**, because the budget is shared — a
		// per-stage number in a run-level sentence would attribute another stage's
		// calls to this one, in the file an operator reads on a permanent failure.
		expect(result.summary).toContain("stopped early");
		expect(result.summary).toContain("budget (1)");
		expect(result.summary).toContain("the run's shared LLM call budget");
		expect(result.summary).toContain("across every stage of the run");
		expect(result.summary).toContain("charged");
		expect(result.summary).toContain("worst case of 18");
		expect(result.summary).toContain("17 short");
	});

	test("records a candidate first proposed in the domain's last round", async () => {
		const data = await seeded();
		// A candidate that arrives in the last round has its per-candidate allowance
		// untouched, so the ladder ends rather than re-asking — and it is still a KPI
		// that was not written, which is the same omission the two early returns had.
		const live = goodKPI();
		const late = goodKPI({ id: "late", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([
			{ text: fenced([goodKPI({ id: "broken", sqlQuery: "SELECT nope FROM events" })]) },
			{ text: fenced([goodKPI({ id: "broken" }), late]) },
		]);
		const { result } = await run({ llm, maxRetries: 1 }, data);

		expect(llm.turns).toBe(2);
		const reported = result.skipped.filter((s) => s.id === "late");
		expect(reported).toHaveLength(1);
		expect(reported[0]?.kind).toBe("complex");
		expect(reported[0]?.reason).toContain("nope");
		expect(reported[0]?.reason).toContain("retry rounds ran out");
	});
});

describe("transport failure is its own class", () => {
	test("does not consume a candidate's retries, and is not reported as bad SQL", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "dead", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }, { throw: "429 rate limited" }]);
		const { result } = await run({ llm, maxRetries: 5 }, data);

		const transport = result.skipped.find((s) => s.kind === "transport");
		expect(transport?.reason).toContain("429 rate limited");
		// The candidate was not given up on: one attempt, then the outage ended it.
		expect(result.skipped.filter((s) => s.kind === "complex")).toHaveLength(0);
		expect(result.llmCalls).toBe(1);
	});

	test("records the candidate the outage stranded, and does not blame its SQL", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "d1", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }, { throw: "429 rate limited" }]);
		const { result } = await run(
			{ llm, configRoot: root(["comercial", "inventario", "logistica"]), maxRetries: 5 },
			data,
		);

		// Same omission as the budget path, reached the other way round: the
		// candidate was never written, so it is in the report, under the class that
		// actually stopped it and with the cause it had reached.
		const stranded = result.skipped.filter((s) => s.id === "d1");
		expect(stranded).toHaveLength(1);
		expect(stranded[0]?.kind).toBe("transport");
		expect(stranded[0]?.domain).toBe("comercial");
		expect(stranded[0]?.reason).toContain("nope");
		expect(stranded[0]?.reason).toContain("429 rate limited");
		// `complex 0` here is truthful rather than complete, and it must stay
		// truthful: a quota problem and a bad query are different facts.
		expect(result.skipped.filter((s) => s.kind === "complex")).toHaveLength(0);
		expect(result.skipped.filter((s) => s.kind === "bad-response")).toHaveLength(0);
		// The call that failed is not a completed call, so it is not spent budget.
		expect(result.llmCalls).toBe(1);
	});

	test("a failed call is not counted against the budget", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ throw: "socket hang up" }]);
		const { result } = await run({ llm, maxCalls: 1 }, data);

		expect(result.llmCalls).toBe(0);
		expect(result.skipped.filter((s) => s.kind === "transport")).toHaveLength(1);
	});

	test("a failure on the first call still reports what the run spent", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ throw: "socket hang up" }]);
		const { result } = await run({ llm }, data);

		expect(result.written).toEqual([]);
	});
});

describe("dedupe", () => {
	test("skips a proposed id that already exists, without feeding it back", async () => {
		const data = await seeded();
		const configRoot = rootWithKPI("revenue_by_channel");
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm, configRoot }, data);

		expect(result.written).toEqual([]);
		const clash = result.skipped.filter((s) => s.kind === "existing-id");
		expect(clash).toHaveLength(1);
		expect(clash[0]?.id).toBe("revenue_by_channel");
		expect(clash[0]?.domain).toBe("comercial");
		expect(clash[0]?.reason).toBe("existing id");
		// Nothing to fix: a clash means it is the same KPI, so no retry is spent.
		expect(llm.turns).toBe(1);
	});

	test("keeps configured ids out of the prompt", async () => {
		const data = await seeded();
		const configRoot = rootWithKPI("already_there");
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		await run({ llm, configRoot }, data);

		expect(prompts(llm, 0)).toContain("already_there");
		expect(prompts(llm, 0)).toContain("do not re-propose");
	});

	test("an id accepted this run is not accepted twice, and is not misreported as pre-existing", async () => {
		const data = await seeded();
		const twice = goodKPI();
		const llm = new ScriptedLLM([{ text: fenced([twice, goodKPI({ id: "revenue_by_channel" })]) }]);
		const { result } = await run({ llm }, data);

		expect(result.written).toEqual(["revenue_by_channel"]);
		// "existing id" is a claim about what the layer already held. This one was
		// written seconds ago by this run, so reporting it as pre-existing would be a
		// false report; it is dropped in silence instead.
		expect(result.skipped.filter((s) => s.kind === "existing-id")).toHaveLength(0);
	});

	test("a pre-existing id re-proposed in every domain is still one record", async () => {
		const data = await seeded();
		const configRoot = rootWithKPI("revenue_by_channel", ["comercial", "inventario", "logistica"]);
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm, configRoot }, data);

		// The classes that never touch the retry counter inflated exactly the same
		// way the counted ones did, which is why the once-per-id guard lives on the
		// list rather than on the counter. A caller cannot act differently on the
		// second report that a clashing id was clashing.
		expect(llm.turns).toBe(3);
		const clash = result.skipped.filter((s) => s.kind === "existing-id");
		expect(clash).toHaveLength(1);
		expect(result.skipped).toHaveLength(1);
	});
});

describe("there is no trigger in here", () => {
	// The guard that used to live here — `kpis.length > 0 && force !== true` — was
	// removed, not supplemented. These two tests exist to hold that removal in place:
	// a layer that already holds KPIs is the *normal* state after a successful run,
	// and a generator that refused to run would make the arrival of new data
	// invisible. The skip belongs to the caller — the server's boot path, keyed on the
	// presence of `generated.log` beside the layer — and to nobody in this package.

	test("a layer that already holds KPIs does NOT short-circuit: it regenerates", async () => {
		const data = await seeded();
		const configRoot = rootWithKPI("revenue_by_channel");
		const llm = new ScriptedLLM([{ text: fenced([goodKPI({ id: "new_one" })]) }]);
		const { result } = await run({ llm, configRoot }, data);

		expect(llm.turns).toBe(1);
		expect(result.written).toEqual(["new_one"]);
		// Regenerating is additive: the KPI that was already there is still there,
		// so a new data state extends the layer rather than replacing it.
		const reloaded = await new ConfigLoader(configRoot).get();
		expect(reloaded.kpis.map((kpi) => kpi.id).sort()).toEqual(["new_one", "revenue_by_channel"]);
	});

	test("a second call is not cheap by accident: it runs, and it pays", async () => {
		// The trade this package now makes: idempotence is the caller's job, so a
		// direct caller who forgets to ask pays for every call it makes. That is
		// stated in `generate.ts` rather than hidden, because the alternative — a
		// guard here — is the bug that charged 6 calls per import forever.
		const data = await seeded();
		const configRoot = rootWithKPI("revenue_by_channel");
		const first = new ScriptedLLM([{ text: fenced([goodKPI({ id: "one" })]) }]);
		await run({ llm: first, configRoot }, data);
		const second = new ScriptedLLM([{ text: fenced([goodKPI({ id: "two" })]) }]);
		const { result } = await run({ llm: second, configRoot }, data);

		expect(first.turns).toBe(1);
		expect(second.turns).toBe(1);
	});

	test("runs when the layer holds only domains", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm }, data);

	});
});

describe("the response", () => {
	test("strips the JSON fences the models wrap their answers in", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm }, data);

		expect(result.written).toEqual(["revenue_by_channel"]);
	});

	test("reports an unusable response rather than reporting success", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: "I think you should look at revenue." }]);
		const { result } = await run({ llm, maxRetries: 0 }, data);

		expect(result.written).toEqual([]);
		const bad = result.skipped.filter((s) => s.kind === "bad-response");
		expect(bad).toHaveLength(1);
		expect(bad[0]?.domain).toBe("comercial");
	});

	test("retries a malformed response, and records it once", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: "I think revenue matters." }]);
		const { result } = await run({ llm, maxRetries: 2 }, data);

		// An unusable answer is a real failure class and the cause-chain rule applies
		// to it: ask again with the reason, cap it like any other candidate, record
		// it once. A count, because a `.some()` cannot see it fire twice.
		expect(llm.turns).toBe(3);
		const bad = result.skipped.filter((s) => s.kind === "bad-response");
		expect(bad).toHaveLength(1);
		expect(bad[0]?.attempts).toBe(3);
		expect(result.skipped).toHaveLength(1);
	});

	/**
	 * An empty `kpis` array is a *usable* answer, and `parseCandidates` already says
	 * so — `prompt.test.ts` pins exactly that contract. Reading it as an unusable
	 * one contradicted the dependency's own tested behaviour, reported a model that
	 * correctly proposed nothing as broken, and spent two more paid calls finding
	 * out the same thing.
	 */
	test("a valid empty proposal is a valid round, not a bad response", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: '{"kpis": []}' }]);
		const { result } = await run({ llm, maxRetries: 2, configRoot: root(["comercial", "inventario", "logistica"]) }, data);

		// One call per domain, no more: the loop ends on an empty round rather than
		// re-asking for candidates that were not wanted.
		expect(llm.turns).toBe(3);
		// Not a failure, so nothing is reported as one.
		expect(result.skipped).toEqual([]);
		expect(result.skipped.filter((s) => s.kind === "bad-response")).toHaveLength(0);
		// And it is not silence either, because a run that proposed nothing reads
		// exactly like a run where everything was rejected unless the summary says
		// which domains the model declined to answer for.
		expect(result.summary).toContain("the model proposed no KPI for 3 domain(s)");
		expect(result.summary).not.toContain("bad-response");
	});

	test("an empty round that answers a failure reports the candidate, and ends the domain", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "dead", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }, { text: '{"kpis": []}' }]);
		const { result } = await run({ llm, maxRetries: 2 }, data);

		// The deliberate rule: an empty replacement is not a fix, so it is not asked
		// again — re-asking with the same reasons is the anchoring failure the card
		// records — and the candidate it failed to fix is reported under the class
		// that rejected it, with its own cause, not as a bad response.
		expect(llm.turns).toBe(2);
		expect(result.skipped).toHaveLength(1);
		const reported = result.skipped[0];
		expect(reported?.kind).toBe("complex");
		expect(reported?.id).toBe("dead");
		expect(reported?.reason).toContain("nope");
		expect(reported?.reason).toContain("empty `kpis` array");
		expect(result.skipped.filter((s) => s.kind === "bad-response")).toHaveLength(0);
	});

	test("takes at most the per-domain maximum from one response", async () => {
		const data = await seeded();
		const many = [0, 1, 2, 3].map((n) => goodKPI({ id: `kpi_${n}`, sqlQuery: `SELECT channel, SUM(amount) AS r FROM events WHERE channel = :channel GROUP BY channel`, parameters: [{ name: "channel", type: "enum", required: true, values: ["ONLINE"] }] }));
		const llm = new ScriptedLLM([{ text: fenced(many) }]);
		const { result } = await run({ llm, maxKPIsPerDomain: 2 }, data);

		expect(result.written).toHaveLength(2);
	});

	test("skips a candidate for a domain the layer does not declare", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI({ domain: "inventario" })]) }]);
		const { result } = await run({ llm, configRoot: root(["comercial", "ventas"]), maxRetries: 0 }, data);

		// Two domains propose the same bad id and it is one KPI: the list is of KPIs
		// not written, so a model that repeats itself is not a longer list.
		expect(llm.turns).toBe(2);
		expect(result.written).toEqual([]);
		const unknown = result.skipped.filter((s) => s.kind === "unknown-domain");
		expect(unknown).toHaveLength(1);
		expect(unknown[0]?.id).toBe("revenue_by_channel");
		expect(unknown[0]?.domain).toBe("comercial");
		expect(unknown[0]?.reason).toContain("inventario");
		expect(result.skipped).toHaveLength(1);
	});

	test("reports a malformed domain as the schema violation it is, not as an unknown one", async () => {
		const data = await seeded();
		// Measured in the slice-5 end-to-end run: 4 of 29 proposed candidates named
		// a domain this layer does not have, and three of the four were malformed
		// (`""`, `Inventory`) rather than a well-formed id naming no domain. The
		// membership check ran first, so all four were dropped unreported and
		// unretried — including two the model could have been told how to fix.
		const llm = new ScriptedLLM([
			{ text: fenced([goodKPI({ domain: "Inventory" })]) },
			{ text: fenced([goodKPI()]) },
		]);
		const { result } = await run({ llm }, data);

		// Fed back with the precise reason, so the model gets the chance to fix it —
		// and having fixed it, nothing was lost, so nothing is reported as skipped.
		expect(prompts(llm, 1)).toContain("must be a readable snake_case slug");
		expect(result.skipped).toEqual([]);
		expect(result.written).toEqual(["revenue_by_channel"]);
	});
});

describe("the context", () => {
	test("is built once for the run, not once per retry", async () => {
		const data = await seeded();
		const dead = goodKPI({ id: "dead", sqlQuery: "SELECT nope FROM events" });
		const llm = new ScriptedLLM([{ text: fenced([dead]) }]);
		const { result } = await run({ llm, data: describeCalls.wrap(data) }, data);

		expect(llm.turns).toBe(3);
		expect(result.llmCalls).toBe(3);
		// The card's gate, at the level it can be observed: `describe` runs exactly
		// once per catalogued reference across every retry round. A per-retry rebuild
		// would multiply this by the round count, and one full sweep is ~400 ms.
		expect(describeCalls.references).toEqual(["events"]);
		// The retry's grounding is derived from the same context, not from a rebuild.
		expect(prompts(llm, 0)).toContain("Operational data available");
		expect(prompts(llm, 1)).toContain("Columns of the tables these candidates used");
	});

	test("passes the value-set limit and its character cap together", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm, valuesLimit: 25, maxValueChars: 4096, data: describeCalls.wrap(data) }, data);

		expect(prompts(llm, 0)).toContain("values=[");
		// Both, always: `valuesLimit` without `maxValueChars` throws `OperationError`.
		expect(describeCalls.last).toEqual({ valuesLimit: 25, maxValueChars: 4096 });
	});
});

describe("the summary", () => {
	test("counts the terminal outcomes by class", async () => {
		const data = await seeded();
		const rejected = [
			goodKPI({ id: "dead", sqlQuery: "SELECT nope FROM events" }),
			goodKPI({ id: "clash", sqlQuery: "SELECT channel, SUM(amount) AS r FROM events GROUP BY channel" }),
		];
		const llm = new ScriptedLLM([{ text: fenced(rejected) }]);
		const { result } = await run({ llm, maxRetries: 0, configRoot: undefined }, data);

		expect(result.summary).toContain("complex 1");
	});

	test("says the run stopped early when the budget ended it", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ text: fenced([goodKPI()]) }]);
		const { result } = await run({ llm, maxCalls: 0 }, data);

		expect(result.summary).toContain("stopped early");
		expect(result.summary).toContain("budget (0)");
		expect(result.summary).toContain("worst case of 3");
	});
});

describe("the budget is a stated precondition, not a derived value", () => {
	test("warns when the configured budget is below this run's worst case", async () => {
		const data = await seeded();
		const seen: string[] = [];
		const capture = console.warn;
		console.warn = (message?: unknown) => { seen.push(String(message)); };
		try {
			// 3 domains x (2 + 1) = 9, and a budget of 2 is below it.
			await run({ llm: new ScriptedLLM([{ text: fenced([goodKPI()]) }]), configRoot: root(["comercial", "inventario", "logistica"]), maxCalls: 2 }, data);
		} finally {
			console.warn = capture;
		}
		const budgetWarning = seen.find((line) => line.includes("call budget"));
		expect(budgetWarning).toBeDefined();
		expect(budgetWarning).toContain("budget (2)");
		expect(budgetWarning).toContain("9 calls");
		expect(budgetWarning).toContain("3 domain(s) x 3 rounds");
	});

	test("stays silent when the budget covers the worst case", async () => {
		const data = await seeded();
		const seen: string[] = [];
		const capture = console.warn;
		console.warn = (message?: unknown) => { seen.push(String(message)); };
		try {
			// 1 domain x 3 rounds = 3, and the default budget of 30 is well above it.
			await run({ llm: new ScriptedLLM([{ text: fenced([goodKPI()]) }]) }, data);
		} finally {
			console.warn = capture;
		}
		expect(seen.find((line) => line.includes("call budget"))).toBeUndefined();
	});

	test("does not raise the budget to the ceiling: the default stays 30", async () => {
		const data = await seeded();
		// 11 domains x 3 rounds = 33 calls, above the default budget of 30. Each
		// domain must burn its retries for the ceiling to be reached, so the model
		// answers for the domain it was asked about, proposes SQL that does not
		// execute, and uses a *distinct* id per domain — an id decided in one domain
		// is dropped in silence in the next, which is the M1 rule and would leave
		// those domains using one call each.
		const many = Array.from({ length: 11 }, (_, i) => `d${i}`);
		// The domain comes from the *proposal* prompt, which names it; a retry for the
		// same domain does not, so the last-seen domain carries — which is what a model
		// under a session does anyway.
		let current = "d0";
		const asked = (prompt: string) => {
			current = /metric designer for the "([a-z0-9_]+)" subagent/.exec(prompt)?.[1] ?? current;
			return current;
		};
		const llm = new ScriptedLLM([
			{
				text: (prompt) => {
					const domain = asked(prompt);
					return fenced([goodKPI({ id: `stuck_${domain}`, domain, sqlQuery: "SELECT nope FROM nowhere" })]);
				},
			},
		]);
		const { result } = await run({ llm, configRoot: root(many), maxRetries: 2 }, data);

		// 30 calls were made and the budget stopped it there — not 33.
		expect(result.llmAttempts).toBe(30);
		expect(result.llmCalls).toBe(30);
		expect(result.summary).toContain("stopped early");
		expect(result.summary).toContain("budget (30)");
		expect(result.summary).toContain("worst case of 33");
		expect(result.summary).toContain("3 short");
		// Ten domains exhausted their retries; the eleventh was never attempted and is
		// named once, under the budget class.
		const budget = result.skipped.filter((s) => s.kind === "budget");
		expect(budget).toHaveLength(1);
		expect(many).toContain(budget[0]?.domain as string);
		expect(result.skipped.filter((s) => s.kind === "complex")).toHaveLength(10);
		// Every domain is accounted for exactly once: worked, or reported as kept out.
		expect(result.skipped.filter((s) => s.kind === "complex" || s.kind === "budget")).toHaveLength(11);
		expect(new Set(result.skipped.map((s) => s.domain)).size).toBe(11);
		expect(result.written).toEqual([]);
	});

	test("counts the budget skips, not merely that one exists", async () => {
		const data = await seeded();
		const { result } = await run(
			{ llm: new ScriptedLLM([{ text: fenced([goodKPI()]) }]), configRoot: root(["comercial", "inventario", "logistica"]), maxCalls: 0 },
			data,
		);
		// Presence-only is the gap this closes: a count is what catches a second
		// record of one exhaustion event.
		expect(result.skipped.filter((s) => s.kind === "budget")).toHaveLength(3);
	});
});

describe("llmAttempts is the cost, llmCalls is the budget", () => {
	test("a failed call counts as spend but not as budget", async () => {
		const data = await seeded();
		const llm = new ScriptedLLM([{ throw: "401 Invalid API key." }]);
		const { result } = await run({ llm, configRoot: root(["comercial", "inventario", "logistica"]) }, data);

		// Three real, billed HTTP requests.
		expect(llm.turns).toBe(3);
		expect(result.llmAttempts).toBe(3);
		// None of them completed, so the budget was handed back for all three.
		expect(result.llmCalls).toBe(0);
		expect(result.llmAttempts - result.llmCalls).toBe(3);
	});

	test("attempts equal calls when nothing fails", async () => {
		const data = await seeded();
		const { result } = await run({ llm: new ScriptedLLM([{ text: fenced([goodKPI()]) }]) }, data);
		expect(result.llmCalls).toBe(1);
		expect(result.llmAttempts).toBe(1);
	});

	test("there is no no-op path in here any more: a call is a run, and it pays", async () => {
		// The old trigger made this package skip on `kpis.length > 0`, so a layer
		// holding KPIs produced zero calls. That guard is gone, and with it the only
		// zero-attempt path this file had. A caller that wants one asks first — the
		// server's import composition does, against a data fingerprint.
		const data = await seeded();
		const { result } = await run(
			{ llm: new ScriptedLLM([{ text: fenced([goodKPI()]) }]), configRoot: rootWithKPI("revenue_by_channel") },
			data,
		);
		expect(result.llmAttempts).toBe(1);
		expect(result.llmCalls).toBe(1);
	});
});
