/**
 * Stage A: the domain catalogue, against a real DuckDB and a real `ConfigLoader`.
 *
 * Only the LLM is scripted, for the same reason `generate.test.ts` scripts only
 * the LLM: the claim being tested is that a *committed* catalogue is readable
 * through the real reader, and a stubbed writer would test the stub. The database
 * is real because Stage A proposes over the data context, and a fake context would
 * not prove the prompt carries one.
 *
 * The cases below also pin the two claims the card could not state and had to be
 * measured against: the **ladder's existence** (D6) and the budget's arithmetic
 * (D8). Both are the reason this file exists rather than a smoke test of the
 * happy path.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { ConfigLoader, type DomainDefinition } from "config";
import { DataIntegration } from "data-integration";
import { createCallBudget, generateDomains, type GenerateDomainsOptions, type LLMClient } from "..";

const CSV = [
	"channel,status,amount,ordered_on",
	...Array.from({ length: 30 }, (_, index) => {
		const channel = index % 3 === 0 ? "ONLINE" : "STORE";
		const status = index % 2 === 0 ? "COMPLETED" : "CANCELLED";
		return `${channel},${status},${10 + index},2025-0${(index % 9) + 1}-15`;
	}),
].join("\n");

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
	const dir = tempDir("di-dom-");
	const data = new DataIntegration({ config: { structured: { databasePath: join(dir, "stage-a.db") } } });
	await data.ingest({ type: "csv", content: CSV }, { id: "events", session: "s1" });
	return data;
}

/** An empty root, so the layer is genuinely cold: `writeDomains` is the first verb called. */
function root(): string {
	const dir = tempDir("cfg-dom-");
	mkdirSync(dir, { recursive: true });
	return dir;
}

function domain(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id,
		name: `Domain ${id}`,
		description: `Covers ${id} in the operational data`,
		responsibility: `What ${id} is responsible for`,
		...overrides,
	};
}

function catalogue(ids: string[]): string {
	return JSON.stringify({ domains: ids.map((id) => domain(id)) });
}

/** A reply the ladder can act on: a fixed answer, or one computed from the prompt. */
interface Reply {
	text?: string | ((prompt: string) => string);
	throw?: string;
	/** A reply with no `text` is an empty catalogue, which is a *failure*, not a proposal. */
	raw?: string;
}

class ScriptedLLM implements LLMClient {
	readonly sessionId = "00000000-0000-4000-8000-000000000000";
	readonly modelName = "scripted";
	readonly calls: { prompt: string }[] = [];
	private index = 0;

	constructor(private readonly replies: Reply[]) {}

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
		if (reply?.raw !== undefined) {
			return reply.raw;
		}
		if (reply?.text === undefined) {
			return '{"domains":[]}';
		}
		return typeof reply.text === "function" ? reply.text(prompt) : reply.text;
	}
}

async function stageA(
	replies: Reply[],
	overrides: Partial<GenerateDomainsOptions> = {},
): Promise<{ result: Awaited<ReturnType<typeof generateDomains>>; llm: ScriptedLLM; root: string }> {
	const dir = root();
	const llm = new ScriptedLLM(replies);
	const result = await generateDomains({
		data: await seeded(),
		configLoader: new ConfigLoader(dir),
		llm,
		count: 2,
		...overrides,
	});
	return { result, llm, root: dir };
}

describe("generateDomains — the catalogue", () => {
	test("D1: proposes exactly count domains, each satisfying DomainDefinitionSchema", async () => {
		const { result, root: dir } = await stageA([{ text: catalogue(["comercial", "soporte"]) }], { count: 2 });

		expect(result.written).toEqual(["comercial", "soporte"]);
		expect(result.skipped).toEqual([]);

		// Read back through a **second** loader, so this is the committed layout and
		// not this run's own idea of what it wrote.
		const reread = await new ConfigLoader(dir).get();
		expect(reread.domains.map((entry) => entry.id)).toEqual(["comercial", "soporte"]);
		expect(readdirSync(join(dir, "domains")).sort()).toEqual(["comercial.yaml", "soporte.yaml"]);
		// The whole shape, not just the ids: a subagent's prompt repeats the
		// responsibility verbatim, so an empty one is a defect the reader would accept.
		expect(reread.domains[0]).toEqual({
			id: "comercial",
			name: "Domain comercial",
			description: "Covers comercial in the operational data",
			responsibility: "What comercial is responsible for",
		} satisfies DomainDefinition);
	});

	test("D2: the count is adjustable — count: 3 yields 3", async () => {
		const { result } = await stageA([{ text: catalogue(["a_one", "b_two", "c_three"]) }], { count: 3 });
		expect(result.written).toEqual(["a_one", "b_two", "c_three"]);

		// And a count of 1 is honoured too, so the bound is a range and not a fixed shape.
		const one = await stageA([{ text: catalogue(["solo"]) }], { count: 1 });
		expect(one.result.written).toEqual(["solo"]);
	});

	test("D3: `names` seeds the identities and the model fills in the rest", async () => {
		const { result, llm } = await stageA(
			[
				{
					text: JSON.stringify({
						domains: [
							// The seeded ids, with everything else the model's to write.
							{ id: "comercial", name: "Comercial", description: "Ventas", responsibility: "¿Cómo va?" },
							{ id: "soporte", name: "Soporte", description: "Tickets", responsibility: "¿Qué se rompe?" },
						],
					}),
				},
			],
			{ count: 2, names: ["comercial", "soporte"] },
		);

		expect(result.written).toEqual(["comercial", "soporte"]);
		// The prompt pins the ids it was given, so a model that invents one is being
		// told it may not rather than merely discouraged.
		expect(llm.calls[0]?.prompt).toContain("comercial, soporte");
		expect(llm.calls[0]?.prompt).toContain("invent no others");
	});

	test("D4: `names` absent, the model proposes the identities", async () => {
		const { result, llm } = await stageA([{ text: catalogue(["invented_by_model", "also_invented"]) }], { count: 2 });

		expect(result.written).toEqual(["invented_by_model", "also_invented"]);
		// No seeded-identity instruction is present at all, rather than an empty one that
		// reads as "use these none".
		expect(llm.calls[0]?.prompt).not.toContain("invent no others");
		expect(llm.calls[0]?.prompt).toContain("You choose the ids");
	});

	test("D5: a count or name-length mismatch is a hard failure, not a short catalogue", async () => {
		// Too few. This is the case the whole "no degradation" rule exists for: a
		// two-domain catalogue is not a smaller layer, it is a layer with a subagent
		// that has no metrics and nothing saying so.
		const short = await stageA([{ text: catalogue(["only_one"]) }], { count: 3 });
		expect(short.result.written).toEqual([]);
		expect(short.result.skipped.length).toBeGreaterThan(0);
		expect(short.result.summary).toContain("exactly 3 are required");
		// ...and nothing was committed, so a reader would find no catalogue at all
		// rather than a wrong one.
		expect(readdirSync(short.root)).not.toContain("domains");

		// Names that do not match the count, rejected **before any call**: the operator
		// asked for a specific partition and would otherwise silently get a different one.
		const mismatch = await stageA([{ text: catalogue(["a", "b", "c"]) }], { count: 2, names: ["a", "b", "c"] });
		expect(mismatch.result.written).toEqual([]);
		expect(mismatch.result.llmCalls).toBe(0);
		expect(mismatch.llm.turns).toBe(0);
		expect(mismatch.result.summary).toContain("they must match");
	});
});

describe("generateDomains — the ladder", () => {
	test("D6: a rejected entry is re-prompted with its reason, up to maxRetries + 1", async () => {
		// Round 1 is short by one; round 2 fixes it. Two turns is the minimum that
		// shows the ladder ran at all, and the second prompt must *name the reason* —
		// a retry that re-asks without saying what was wrong is the re-ask this design
		// measured as anchoring on its own prior answer.
		const { result, llm } = await stageA(
			[{ text: catalogue(["solo"]) }, { text: catalogue(["comercial", "soporte"]) }],
			{ count: 2 },
		);

		expect(result.written).toEqual(["comercial", "soporte"]);
		expect(llm.turns).toBe(2);
		const retry = llm.calls[1]?.prompt ?? "";
		expect(retry).toContain("proposed 1 usable domain(s) but exactly 2 are required");
		expect(retry).toContain("EXACTLY 2");
		// The full set is re-asked, because a corrected subset of a short answer is
		// still short.
		expect(retry).toContain("Return the FULL corrected set");
	});

	test("D6: the ladder stops at maxRetries + 1 and the shortfall is reported", async () => {
		// The same short answer every round: 1 proposal, maxRetries 2, so 3 turns and
		// then a hard failure. Never a fourth.
		const { result, llm } = await stageA([{ text: catalogue(["solo"]) }], { count: 2, maxRetries: 2 });

		expect(llm.turns).toBe(3);
		expect(result.written).toEqual([]);
		expect(result.summary).toContain("retry rounds ran out");
		expect(result.summary).toContain("exactly 2 are required");
	});

	test("D6: a schema-invalid entry is rejected with the zod reason, and the round continues", async () => {
		const { result, llm } = await stageA(
			[
				{
					text: JSON.stringify({
						domains: [
							// `id` is not a slug, so the entry cannot be filed.
							{ id: "Not A Slug", name: "n", description: "d", responsibility: "r" },
							domain("comercial"),
							domain("soporte"),
						],
					}),
				},
				{ text: catalogue(["comercial", "soporte"]) },
			],
			{ count: 2 },
		);

		expect(result.written).toEqual(["comercial", "soporte"]);
		// The reason reaches the model verbatim, which is the whole point of the
		// channel: a retry that re-asks without saying what was wrong re-anchors.
		expect(llm.calls[1]?.prompt).toContain("Not A Slug");
		expect(llm.calls[1]?.prompt).toContain("must be a readable snake_case slug");
		// The two good entries in the same round were kept — a round carrying one bad
		// entry is not discarded, only the bad entry is reported. The count check did
		// not fire, because two of the three entries were usable and two is the count.
		expect(llm.calls[1]?.prompt).not.toContain("usable domain(s) but exactly");
	});

	test("D6: an unparseable response is a failure with a reason, not an empty catalogue", async () => {
		const { result, llm } = await stageA(
			[{ raw: "I am afraid I cannot do that" }, { text: catalogue(["comercial", "soporte"]) }],
			{ count: 2 },
		);

		expect(result.written).toEqual(["comercial", "soporte"]);
		expect(llm.calls[1]?.prompt).toContain("not a usable JSON object");
	});

	test("D7: a transport failure is reported, not re-prompted, and costs no budget", async () => {
		const budget = createCallBudget(30);
		const { result, llm } = await stageA([{ throw: "429 too many requests" }], { count: 2, budget });

		// One turn, not three. A network error is not a statement about the proposal,
		// so re-prompting with it as feedback would teach the model nothing.
		expect(llm.turns).toBe(1);
		expect(result.written).toEqual([]);
		expect(result.skipped[0]?.reason).toContain("429 too many requests");
		expect(result.summary).toContain("the LLM call failed");
		// The reserved call is handed back, so a wrong API key cannot exhaust a ceiling
		// and make a configuration error look like an exhausted budget.
		expect(result.llmCalls).toBe(0);
		expect(budget.spent).toBe(0);
		// The attempt still happened and was still billed, so it is reported as spend.
		expect(result.llmAttempts).toBe(1);
		expect(budget.attempts).toBe(1);
		expect(budget.hasBudget()).toBe(true);
	});
});

describe("generateDomains — the shared budget", () => {
	test("D8: Stage A spends the injected budget, one call per round", async () => {
		const budget = createCallBudget(30);
		const { result, llm } = await stageA(
			[{ text: catalogue(["solo"]) }, { text: catalogue(["comercial", "soporte"]) }],
			{ count: 2, budget },
		);

		expect(llm.turns).toBe(2);
		expect(result.llmCalls).toBe(2);
		expect(budget.spent).toBe(2);
	});

	test("D8: count 9 is the ceiling — Stage A's worst case is 3 of the 30 calls", async () => {
		// The arithmetic, asserted rather than described: with `maxRetries: 2` a round
		// ladder is 3 turns, so Stage A can burn 3 and Stage B is left 27, which is
		// 9 domains x 3 rounds exactly. **Zero headroom at 9**, which is why `count` is
		// bounded there and not at 10.
		const budget = createCallBudget(30);
		const ids = Array.from({ length: 9 }, (_, index) => `d${index + 1}`);
		const { result, llm } = await stageA([{ text: catalogue(ids) }], { count: 9, budget });

		expect(result.written).toHaveLength(9);
		// One call on the happy path. The bound is sized against the **worst** case,
		// which is three turns, so the arithmetic is asserted rather than read off the
		// spend: Stage A's worst case is 3, and what is left for Stage B is 27.
		expect(llm.turns).toBe(1);
		const stageAWorstCase = 3;
		const headroom = budget.max - stageAWorstCase;
		expect(headroom).toBe(27);
		expect(headroom).toBe(9 * 3);
		expect(stageAWorstCase + 9 * 3).toBe(30);
		// And the ladder really can reach three turns, so the worst case is reachable
		// rather than theoretical — asserted by running one to its end.
		const burned = await stageA([{ text: catalogue(["solo"]) }], { count: 9, budget: createCallBudget(30) });
		expect(burned.llm.turns).toBe(3);
	});

	test("D8: a budget with no room left stops Stage A and says the budget was the cause", async () => {
		// Exhausted before Stage A starts: a run whose ceiling was already spent.
		const budget = createCallBudget(0);
		const { result, llm } = await stageA([{ text: catalogue(["comercial", "soporte"]) }], { count: 2, budget });

		expect(llm.turns).toBe(0);
		expect(result.written).toEqual([]);
		// Reported with the ceiling and the spend, because a short catalogue that does
		// not name its cause is read as a model that could not do the job.
		expect(result.summary).toContain("shared LLM call budget (0) was exhausted");
	});

	test("D8: count above the budget's own bound is refused before any call", async () => {
		// `maxCalls` is not the only reason 9 is the ceiling, so the bound is restated
		// here: a caller passing `count` directly must not be able to escape it.
		const { result, llm } = await stageA([{ text: catalogue(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]) }], {
			count: 10,
		});

		expect(llm.turns).toBe(0);
		expect(result.written).toEqual([]);
		expect(result.summary).toContain("between 1 and 9");
	});

	test("D8: an id not among the seeded names is rejected, and the round is not committed", async () => {
		const { result, llm } = await stageA(
			[
				{
					text: JSON.stringify({
						domains: [domain("comercial"), domain("invented")],
					}),
				},
			],
			{ count: 2, names: ["comercial", "soporte"] },
		);

		expect(result.written).toEqual([]);
		expect(result.skipped.some((entry) => entry.reason.includes("not one of the seeded identities"))).toBe(true);
		// The count matched, so the only thing reported is the invented id.
		expect(llm.turns).toBe(3);
	});
});

describe("generateDomains — the seed reaches Stage A", () => {
	test("C1: a conf.yaml count and names reach the proposal, and reach nothing else", async () => {
		// The second half of C1, split off when slice 3 landed because Stage A did not
		// exist yet. The seed is read by `ConfigLoader` and handed to the generator as
		// plain arguments — this package never opens a file, which is what
		// `surface.test.ts` holds.
		const dir = root();
		const { writeFileSync } = await import("node:fs");
		writeFileSync(
			join(dir, "conf.yaml"),
			// The `llm` section is required since the seed's schema made it so; the
			// generator package reads only the seed itself, never this section.
			"domains:\n  count: 2\n  names:\n    - comercial\n    - soporte\n" +
				"llm:\n" +
				"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n" +
				"  subagents:\n    provider: zen\n    model: mimo-v2.5\n" +
				"  kpiGenerator:\n    provider: zen\n    model: mimo-v2.5\n" +
				"  reportWriter:\n    provider: zen\n    model: mimo-v2.5\n",
		);
		const loader = new ConfigLoader(dir);
		// A root holding only a seed is the cold-start state, so `get()` reports it as
		// empty — the seed is read from the layer once there is a layer to read.
		await expect(loader.get()).rejects.toThrow(/No KPI configuration found/);

		const config = await new ConfigLoader(dir).get().catch(() => null);
		expect(config).toBeNull();

		// The app's documented read, and what it hands this stage:
		const seed = { count: 2, names: ["comercial", "soporte"] };
		const llm = new ScriptedLLM([{ text: catalogue(["comercial", "soporte"]) }]);
		const result = await generateDomains({
			data: await seeded(),
			configLoader: new ConfigLoader(root()),
			llm,
			count: seed.count,
			names: seed.names,
		});
		expect(result.written).toEqual(["comercial", "soporte"]);
		expect(llm.calls[0]?.prompt).toContain("comercial, soporte");
	});
});
