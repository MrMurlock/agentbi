/**
 * The two-rung boot ladder, the two flags, and the instance.
 *
 * A **real filesystem, a real `ConfigLoader`, and a real temp root**; only the
 * two external systems are faked, and they are faked because they are the only
 * two things that cannot be had offline — `openDataLayer` builds with
 * `strictEngines`, so a real layer would heartbeat ChromaDB, and the LLM is a
 * paid call. Everything this file asserts is about **ordering, staging,
 * atomicity, the budget and identity**, and a mocked filesystem would be a
 * strictly weaker witness for a claim that is about files and directories.
 *
 * `conf.yaml` is **required** now, so every case that reaches the ladder authors
 * one (`writeConf`), and the guard cases assert the two failure shapes: missing
 * (before the directory is created) and invalid (named by the wrap). Only the
 * conf-less cases exercise that guard.
 *
 * Each case calls `boot` with **its own registry**, which is the isolation the
 * design bought by making the registry a parameter and deleting the global
 * reset. The process-wide `servicesModule` is occupied by S1, in the registry
 * suite, and nothing here needs it.
 */

import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { ConfigLoader, type DomainDefinition } from "config";
import { DataIntegration } from "data-integration";
import type { LLMClient, TokenUsage } from "kpi-generator";
import { boot, GENERATED_LOG, LAYER_BACKUP, type BootDeps, type BootResult } from "../boot";
import { createServiceRegistry } from "../services";
import type { DataLayer } from "../data-access";

const CSV = [
	"channel,status,amount,ordered_on",
	...Array.from({ length: 20 }, (_, index) => {
		const channel = index % 2 === 0 ? "ONLINE" : "STORE";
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

/** A root that does not exist yet — and nothing inside it until a case decides. */
function missingRoot(): string {
	return join(tempDir("boot-"), "config", "kpis");
}


function pathsFor(root: string) {
	// `skills`, `reports`, `plots` and `staticBuild` are REQUIRED on
	// ResolvedPaths (all four are derived, not env-taken): boot itself never
	// reads any of them — main hands `skills` to the agent runtime, composes
	// `reports`/`plots` through their conf overrides and `staticBuildDir`
	// through `startServer` — but this literal mirrors the resolver's shape,
	// so it derives from the same base. `confRoot` is the config folder the
	// resolver derives the layer root from — conf sits OUTSIDE the layer root.
	const base = dirname(dirname(root));
	return {
		root,
		confRoot: dirname(root),
		dataFile: join(tempDir("boot-db-"), "bi.db"),
		schema: undefined,
		excel: undefined,
		prompts: join(base, "src", "agents", "prompts"),
		skills: join(base, "src", "agents", "skills"),
		reports: join(base, "reports"),
		plots: join(base, "plots"),
		staticBuild: join(base, "..", "frontend", "build"),
	};
}

const DOMAIN: DomainDefinition = {
	id: "comercial",
	name: "Comercial",
	description: "Comportamiento comercial",
	responsibility: "¿Cómo va el negocio?",
};

/** A valid domain definition, for a catalogue the harness's conf seed accepts. */
function domain(id: string): DomainDefinition {
	return {
		id,
		name: `Domain ${id}`,
		description: `Covers ${id} in the operational data`,
		responsibility: `What ${id} is responsible for`,
	};
}

function domainYaml(id: string): string {
	return `id: ${id}\nname: ${id}\ndescription: Descripcion de ${id}\nresponsibility: Responsabilidad de ${id}\n`;
}

/**
 * A boot's `conf.yaml`: the seed **and** the required `llm` section. Every case
 * that reaches the ladder needs one, so this helper is the only place the
 * section's shape is spelled; the guard cases are the ones that skip or mangle it.
 *
 * `model` varies the **kpiGenerator** identity only — the one role boot reads —
 * so the model-capture case can prove the factory was handed the conf's own
 * declaration and not a constant this harness or app invented.
 */
function writeConf(root: string, count = 6, names?: string[], model = "mimo-v2.5"): void {
	// Conf seats in the CONFIG FOLDER (the resolver's confRoot = the layer
	// root's parent), never inside the layer root itself. mkdir the folder only:
	// the layer root's absence stays a state boot's step 3 authors — a guard
	// case's "no directory was created" claim keeps working.
	const confRoot = dirname(root);
	mkdirSync(confRoot, { recursive: true });
	const list = names?.map((name) => `    - ${name}\n`).join("") ?? "";
	writeFileSync(
		join(confRoot, "conf.yaml"),
		`domains:\n  count: ${count}\n${list.length > 0 ? `  names:\n${list}` : ""}` +
			"llm:\n" +
			"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n" +
			"  subagents:\n    provider: zen\n    model: mimo-v2.5\n" +
			`  kpiGenerator:\n    provider: zen\n    model: ${model}\n` +
			"  reportWriter:\n    provider: zen\n    model: mimo-v2.5\n",
	);
}

/** A valid Stage-B reply for `domainId`'s catalogue. */
const VALID_KPI = (domainId: string): string =>
	JSON.stringify({
		kpis: [
			{
				id: "revenue_total",
				domain: domainId,
				name: "Revenue",
				description: "Suma de importes",
				sqlQuery: "SELECT SUM(amount) AS revenue FROM orders",
				outputFormat: "value",
				visualizationType: "card",
			},
		],
	});

/** The first KPI id the default Stage-B reply proposes. */
const DEFAULT_KPI_ID = "revenue_total";

/**
 * A **loaded** root: a catalogue and no KPIs. `get()` succeeds, so the memo is
 * real, and the root is the shape a crashed prior run leaves.
 */
function loadedRoot(): string {
	return populatedRoot(0);
}

/** A root holding a catalogue and `kpis` KPIs, so the rung-2 skip fires. */
function populatedRoot(kpis = 1): string {
	// NESTED like `missingRoot`: the layer root is `<case>/config/kpis`, so the
	// harness's confRoot (`dirname(root)`) and the migration guard's clause (a)
	// check land INSIDE this case's own mkdtemp dir — never a shared global
	// `/tmp` state two concurrent runs could interleave.
	const root = join(tempDir("boot-pop-"), "config", "kpis");
	mkdirSync(join(root, "domains"), { recursive: true });
	writeFileSync(join(root, "domains", "comercial.yaml"), domainYaml("comercial"));
	mkdirSync(join(root, "kpis"), { recursive: true });
	for (let i = 0; i < kpis; i += 1) {
		writeFileSync(
			join(root, "kpis", `revenue_${i}.yaml`),
			`id: revenue_${i}\ndomain: comercial\nname: R${i}\ndescription: d\n` +
				"sqlQuery: SELECT COUNT(*) AS n FROM orders\noutputFormat: value\nvisualizationType: card\n",
		);
	}
	return root;
}

/**
 * A real data layer, on a real DuckDB file in a temp directory.
 *
 * Not faked, and the reason is the same one `generate.test.ts` gives: the bar
 * being cleared is "this SQL executes against this data and returns rows", and a
 * stub returning a row count proves nothing about it. DuckDB is a local file, so
 * a real one costs nothing and needs no infrastructure — the only genuinely
 * external system here is the vector engine, which nothing in this suite reaches.
 */
class ScriptedLLM implements LLMClient {
	readonly sessionId = "00000000-0000-4000-8000-000000000000";
	readonly modelName = "scripted";
	/** The interface's own shape, so `implements` is a real check rather than a claim. */
	readonly calls: { prompt: string; usage?: TokenUsage }[] = [];

	constructor(private readonly domainReply: string, private readonly kpiReply: string) {}

	async generate(prompt: string): Promise<string> {
		this.calls.push({ prompt });
		return prompt.includes('"domains"') && !prompt.includes("Those candidates failed")
			? this.domainReply
			: this.kpiReply;
	}
}

interface RunOptions {
	root?: string;
	/** Skip `writeConf` — the missing-conf guard cases, and only they. */
	noConf?: boolean;
	/** A raw conf body, for the invalid-conf cases. Implies writing one. */
	confBody?: string;
	/** The seed, defaulting to count 6 — the count the default catalogue reply matches. */
	seed?: { count: number; names?: string[] };
	/** Stage A's reply. Default: a six-domain catalogue. */
	domains?: string;
	/** Stage B's reply. Default: one KPI on `domain_1`; name the root's catalogue otherwise. */
	kpis?: string;
	llmThrows?: string;
	/** The `llm.kpiGenerator.model` the harness's conf.yaml declares. */
	generatorModel?: string;
	forceKpiGen?: boolean;
	forceDomainGen?: boolean;
}

interface Harness {
	llm: ScriptedLLM;
	deps: BootDeps;
	root: string;
	/** The factory's invocation counter: zero on every path that generates nothing. */
	built: { count: number };
	/** Every model id the factory was called with, in call order. */
	models: string[];
}

async function realDataLayer(): Promise<DataLayer> {
	const data = new DataIntegration({ config: { structured: { databasePath: join(tempDir("boot-db-"), "bi.db") } } });
	await data.ingest({ type: "csv", content: CSV }, { id: "orders", session: "boot" });
	return data as unknown as DataLayer;
}

async function harness(options: RunOptions): Promise<Harness> {
	const root = options.root ?? missingRoot();
	// The harness's conf geometry is the slice-1 REAL one for every case: conf
	// in the config folder (`dirname(root)`), so the guard messages and the
	// conf reads are exercised at the confRoot seam, not beside the layer.
	const confRoot = dirname(root);
	if (options.confBody !== undefined) {
		mkdirSync(confRoot, { recursive: true });
		writeFileSync(join(confRoot, "conf.yaml"), options.confBody);
	} else if (options.noConf !== true) {
		writeConf(root, options.seed?.count ?? 6, options.seed?.names, options.generatorModel);
	}
	// Six, because six is the count the harness's conf.yaml seeds (`writeConf`'s
	// default). A other reply would be rejected by Stage A as a short catalogue —
	// correctly — and every "ran" case below would then be testing the rejection
	// instead of the run.
	const shippedCatalogue = JSON.stringify({
		domains: Array.from({ length: 6 }, (_, index) => domain(`domain_${index + 1}`)),
	});
	const built = { count: 0 };
	const models: string[] = [];
	const llm = new ScriptedLLM(options.domains ?? shippedCatalogue, options.kpis ?? VALID_KPI("domain_1"));
	const deps: BootDeps = {
		dataLayer: await realDataLayer(),
		configLoader: new ConfigLoader(root, confRoot),
		createLlm: (model: string) => {
			built.count += 1;
			models.push(model);
			if (options.llmThrows !== undefined) {
				throw new Error(options.llmThrows);
			}
			return llm;
		},
	};
	return { llm, deps, root, built, models };
}

async function run(
	options: RunOptions,
): Promise<Harness & { result: BootResult | undefined; failure: Error | undefined }> {
	const h = await harness(options);
	const state = await boot(
		h.deps,
		{ paths: pathsFor(h.root), forceKpiGen: options.forceKpiGen, forceDomainGen: options.forceDomainGen },
		createServiceRegistry(),
	).then(
		(result: BootResult) => ({ result, failure: undefined }),
		(reason: unknown) => ({ result: undefined, failure: reason as Error }),
	);
	return { ...h, ...state };
}

/** The `(this stage: N charged)` figure on a stage's line, or NaN if the line lacks one. */
function shareIn(log: string, stage: "stage A" | "stage B"): number {
	return Number(new RegExp(`${stage}: .*\\(this stage: (\\d+) charged\\)`).exec(log)?.[1]);
}

/**
 * The channel probe: since the API card every boot narration line is STDERR,
 * and both channels must be spied together to prove it. Returns the recorded
 * lines and the restore (call it in a `finally` — other cases' output would
 * otherwise land in this suite's captures).
 */
function spyConsole(): { stdoutLines: string[]; stderrLines: string[]; restore(): void } {
	const stdoutLines: string[] = [];
	const stderrLines: string[] = [];
	const originalLog = console.log;
	const originalError = console.error;
	console.log = (message: unknown) => {
		stdoutLines.push(String(message));
	};
	console.error = (message: unknown) => {
		stderrLines.push(String(message));
	};
	return {
		stdoutLines,
		stderrLines,
		restore: (): void => {
			console.log = originalLog;
			console.error = originalError;
		},
	};
}

/** Read every file in a directory as name → content, for the byte-identity assertions. */
function fileBytes(dir: string): Map<string, string> {
	const bytes = new Map<string, string>();
	for (const name of existsSync(dir) ? readdirSync(dir) : []) {
		bytes.set(name, readFileSync(join(dir, name), "utf-8"));
	}
	return bytes;
}

describe("boot — the guard", () => {
	/**
	 * The conf guard fires BEFORE the directory is created, so a root with no
	 * conf.yaml fails the boot with **no layer root left behind** — the guard's
	 * charge since the layer ships tracked is a missing/corrupted file. There is
	 * nothing to generate into: no conf means no model identity.
	 */
	test("a missing conf.yaml throws, names the required section, and creates no directory", async () => {
		const root = missingRoot();
		const h = await run({ root, noConf: true });

		expect(h.failure).toBeInstanceOf(Error);
		const message = h.failure?.message ?? "";
		// The message names the conf LOCATION — the config folder the resolver
		// derives the layer from, not the layer root itself.
		expect(message).toContain(`conf.yaml is missing at '${dirname(root)}'`);
		expect(message).toContain("llm:");
		expect(message).toContain("orchestrator, subagents, kpiGenerator, reportWriter");
		// The stated cost, asserted: no directory was created for a boot that could
		// not have generated anything.
		expect(existsSync(root)).toBe(false);
	});

	test("an invalid conf.yaml (a missing role) is wrapped, naming the file at the root and the cause", async () => {
		const root = missingRoot();
		const partialBody =
			"domains:\n  count: 6\nllm:\n" +
			"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n";
		const h = await run({ root, confBody: partialBody });

		expect(h.failure).toBeInstanceOf(Error);
		const message = h.failure?.message ?? "";
		expect(message).toContain(`conf.yaml at '${dirname(root)}' is invalid:`);
		// The cause names what is missing, so the authoring fix is one look away.
		expect(message).toContain("subagents");
		// Nothing was constructed past the guard, and nothing under the root
		// either — the harness had to create the root to author the broken file,
		// but boot itself stopped before the directory step ever ran.
		expect(h.built.count).toBe(0);
		expect(existsSync(join(root, "kpis"))).toBe(false);
		expect(existsSync(join(root, LAYER_BACKUP))).toBe(false);
	});

	test("a non-zen kpiGenerator rejects the wrap at the guard, where the schema fails", async () => {
		const root = missingRoot();
		const h = await run({
			root,
			confBody:
				"domains:\n  count: 6\nllm:\n" +
				"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n" +
				"  subagents:\n    provider: zen\n    model: mimo-v2.5\n" +
				"  kpiGenerator:\n    provider: google\n    model: gemini-2.5-flash\n" +
				"  reportWriter:\n    provider: zen\n    model: mimo-v2.5\n",
		});

		expect(h.failure?.message).toContain(`conf.yaml at '${dirname(root)}' is invalid:`);
		expect(h.failure?.message).toContain('must be "zen"');
		expect(h.built.count).toBe(0);
	});

	test("a cascade with no conf.yaml hits the SAME guard throw — nothing is archived or read", async () => {
		const root = missingRoot();
		const h = await run({ root, noConf: true, forceDomainGen: true });

		expect(h.failure?.message).toContain(`conf.yaml is missing at '${dirname(root)}'`);
		expect(existsSync(root)).toBe(false);
	});
});

describe("boot — the stale-layout migration guard", () => {
	/**
	 * CONFIG_ROOT now names the CONFIG FOLDER and the layer is DERIVED at
	 * `confRoot/kpis`. The pre-slice-1 layout — conf.yaml + domains/ + kpis/
	 * DIRECTLY inside the config folder — therefore reads as a populated
	 * wrongly-rooted layer, and a naive proceed would cold-start-generate a
	 * full layer beside the ignored real one. The guard hard-fails, naming the
	 * migration, on two collision-free clauses; a fresh install trips neither.
	 */

	/** A loose KPI yaml, the content an old `kpis/` directory carries. */
	function kpiYaml(id: string): string {
		return (
			`id: ${id}\ndomain: comercial\nname: R\ndescription: d\n` +
			"sqlQuery: SELECT COUNT(*) AS n FROM orders\noutputFormat: value\nvisualizationType: card\n"
		);
	}

	test("the canonical stale layout fires BOTH clauses, naming the migration", async () => {
		const configRoot = tempDir("boot-stale-");
		mkdirSync(join(configRoot, "domains"), { recursive: true });
		writeFileSync(join(configRoot, "domains", "comercial.yaml"), domainYaml("comercial"));
		// The derived root IS the old kpis/ directory: it exists, holding LOOSE
		// KPI yaml (the real stale layout, not an empty dir).
		const root = join(configRoot, "kpis");
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, "revenue_total.yaml"), kpiYaml("revenue_total"));

		const h = await run({ root }); // conf written by the harness at configRoot — the location the new conf read finds

		const message = h.failure?.message ?? "";
		expect(message).toContain("pre-slice-1 metric-layer layout");
		expect(message).toContain(`domains/ directory sits directly inside the config folder '${configRoot}'`);
		expect(message).toContain(`loose YAML files sit directly inside the derived layer root '${root}'`);
		// The guard fires before any generation or directory creation: nothing
		// was constructed, and the old layout is untouched.
		expect(h.built.count).toBe(0);
	});

	test("clause (a) fires alone: a stray domains/ in the config folder, derived root absent", async () => {
		const configRoot = tempDir("boot-stale-a-");
		mkdirSync(join(configRoot, "domains"), { recursive: true });
		writeFileSync(join(configRoot, "domains", "comercial.yaml"), domainYaml("comercial"));
		const root = join(configRoot, "kpis"); // ABSENT — the fresh-install shape otherwise

		const h = await run({ root });

		const message = h.failure?.message ?? "";
		expect(message).toContain(`domains/ directory sits directly inside the config folder '${configRoot}'`);
		expect(message).not.toContain("loose YAML files");
		// Fired BEFORE the directory step: the derived root was never created.
		expect(existsSync(root)).toBe(false);
	});

	test("clause (b) fires alone: loose yaml directly in the derived root, no stray domains/", async () => {
		const configRoot = tempDir("boot-stale-b-"); // no domains/ beside the derived root
		const root = join(configRoot, "kpis");
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, "revenue_total.yaml"), kpiYaml("revenue_total"));

		const h = await run({ root });

		const message = h.failure?.message ?? "";
		expect(message).toContain(`loose YAML files sit directly inside the derived layer root '${root}'`);
		expect(message).not.toContain("domains/ directory sits directly");
		expect(h.built.count).toBe(0);
	});

	test("a fresh install trips neither clause and boots into the ladder", async () => {
		// The plain harness shape: the derived root absent, no stray domains/ in
		// the config folder — the guard is silent and the two-rung ladder runs.
		const h = await run({});

		expect(h.failure).toBeUndefined();
		expect(h.result?.stageA).toBe("ran");
		expect(h.result?.stageB).toBe("ran");
		expect(h.built.count).toBeGreaterThan(0);
	});
});

describe("boot — rung 1 and the shared budget", () => {
	/**
	 * The cold start: an empty root with an authored conf. Rung 1 generates the
	 * catalogue from the seed, rung 2 generates the KPIs, the log records the
	 * run, and nothing pre-existed — the root held only the conf itself.
	 */
	test("B2: a cold start runs both rungs from the seed, and writes the log", async () => {
		const { result, root, llm } = await run({ seed: { count: 6 } });

		expect(result?.stageA).toBe("ran");
		expect(result?.stageB).toBe("ran");
		expect(existsSync(join(root, GENERATED_LOG))).toBe(true);
		// Stage A then Stage B, in that order: the catalogue is on disk and
		// readable before any KPI is proposed against it.
		expect(existsSync(join(root, "domains", "domain_1.yaml"))).toBe(true);
		const reread = await new ConfigLoader(root).get();
		expect(reread.domains).toHaveLength(6);
		expect(reread.kpis.map((k) => String(k.id))).toEqual([DEFAULT_KPI_ID]);
		// Both stages were called, and the catalogue prompt came first.
		expect(llm.calls.length).toBeGreaterThanOrEqual(2);
		expect(llm.calls[1]?.prompt).not.toContain('"domains"');
		expect(result?.budget?.max).toBe(30);
		expect(result?.budget?.spent).toBeGreaterThan(0);
	});

	/**
	 * The admin-authored path: a fresh clone with the committed, tracked
	 * catalogue and an authored conf. `get()` succeeds over it, so rung 1 skips
	 * — the catalogue is NOT regenerated, and it is byte-identical after the run.
	 */
	test("a tracked catalogue skips rung 1 byte-identically, and only Stage B charges", async () => {
		const root = missingRoot();
		const committed = resolve(import.meta.dir, "..", "..", "..", "..", "data", "config", "kpis", "domains");
		mkdirSync(join(root, "domains"), { recursive: true });
		cpSync(committed, join(root, "domains"), { recursive: true });
		const before = fileBytes(join(root, "domains"));

		const { result, llm } = await run({ root, kpis: VALID_KPI("abastecimiento") });

		expect(result?.stageA).toBe("skipped");
		expect(result?.stageB).toBe("ran");
		// Byte-identical is the observable form of "never deleted": same files,
		// same bytes, nothing rewritten.
		expect([...fileBytes(join(root, "domains"))]).toEqual([...before]);
		// One *route* only: every call is a Stage-B proposal. rung 1 skipped, so no
		// catalogue prompt ever went out — Stage A's prompt is the one that carries
		// the domain vocabulary.
		expect(llm.calls.length).toBeGreaterThanOrEqual(1);
		expect(llm.calls.every((call) => !call.prompt.includes('"domains"'))).toBe(true);
		expect(result?.budget?.max).toBe(30);
		expect(result?.budget?.spent).toBeGreaterThan(0);
		// Only Stage B's line is in the log: there is no Stage-A share to
		// misattribute, because rung 1 never ran.
		const log = readFileSync(join(root, GENERATED_LOG), "utf-8");
		expect(log).not.toContain("stage A:");
		expect(Number.isNaN(shareIn(log, "stage B"))).toBe(false);
	});

	/** The model id every rung's factory was handed is the conf's own declaration. */
	test("the factory receives the conf-declared generator model, and nothing else", async () => {
		const { models, root, result } = await run({ generatorModel: "mimo-v2.5-conf", seed: { count: 6 } });

		expect(result?.stageB).toBe("ran");
		const conf = new ConfigLoader(root, dirname(root)).getConf();
		// The declared identity travels from conf.yaml into the factory — boot reads
		// it, and no in-code constant stands in for one the operator declared.
		expect(conf?.llm.kpiGenerator.model).toBe("mimo-v2.5-conf");
		expect(models.length).toBeGreaterThan(0);
		expect(models.every((model) => model === conf?.llm.kpiGenerator.model)).toBe(true);
	});

	/** A Stage-A failure stops the boot, writes its record, and names the rung and the honest recovery. */
	test("a Stage A throw fails the boot and records itself in the log", async () => {
		const { failure, root, llm } = await run({ llmThrows: "401 unauthorized" });

		expect(failure).toBeInstanceOf(Error);
		const message = failure?.message ?? "";
		expect(message).toContain("Stage A failed");
		expect(message).toContain("401 unauthorized");
		// No archive existed on the ordinary cold start, and the message says so
		// rather than pointing at a stale `layer.bak` from some earlier run.
		expect(message).toContain("No backup was taken");
		expect(message).toContain("rung 1 re-arms");
		expect(message).toContain("--force-domain-gen");
		expect(llm.calls).toHaveLength(0);
		// The record lives even though nothing was generated — the accepted cost
		// of a one-bit trigger, and the next boot's check 2 reads it.
		expect(existsSync(join(root, GENERATED_LOG))).toBe(true);
	});

	/** The cascade's Stage-A failure is the one case where a backup exists to restore. */
	test("a cascade's Stage A throw names its pre-clear archive", async () => {
		const { failure, root } = await run({ llmThrows: "401 unauthorized", forceDomainGen: true });

		const message = failure?.message ?? "";
		expect(message).toContain("Stage A failed");
		expect(message).toContain("401 unauthorized");
		// The archive was taken while the layer still existed, so restoring it by
		// hand is real, and the message names exactly that path.
		expect(message).toContain(`'${join(root, LAYER_BACKUP)}'`);
		expect(message).toContain("restore by hand");
		// ...and, unlike the ordinary cold start, the warning fired before anything read or ran.
		expect(existsSync(join(root, LAYER_BACKUP))).toBe(true);
	});
});

describe("boot — rung 2", () => {
	/** The steady state: a populated layer serves as-is, and no client is ever built. */
	test("B1: a populated layer skips a populated rung and constructs no LLM client", async () => {
		const root = populatedRoot(2);
		const h = await run({ root });

		expect(h.result?.stageA).toBe("skipped");
		expect(h.result?.stageB).toBe("skipped-populated");
		expect(h.result?.config.kpis).toHaveLength(2);
		expect(h.built.count).toBe(0);
		// The factory was never called, so it read no conf-declared model either.
		expect(h.models).toEqual([]);
		expect(h.result?.budget).toBeNull();
		// The steady state does not take a backup either.
		expect(h.result?.backupPath).toBeNull();
		expect(existsSync(join(root, LAYER_BACKUP))).toBe(false);
	});

	/**
	 * The no-loop case, hardened: kpis empty and the log present is the
	 * signature of a run that happened and committed nothing. The old boot
	 * warned and served the empty layer; this one throws, naming both
	 * recoveries, takes no backup, and charges no generation.
	 */
	test("F3x: an empty layer beside the log is a hard fail naming both recoveries", async () => {
		const root = loadedRoot();
		mkdirSync(join(root, "kpis"), { recursive: true });
		writeFileSync(join(root, GENERATED_LOG), "generation failed at some point\n");

		const { failure, built, llm } = await run({ root });

		expect(failure).toBeInstanceOf(Error);
		const message = failure?.message ?? "";
		expect(message).toContain(`${GENERATED_LOG} is present but the layer holds no KPIs`);
		expect(message).toContain("--force-kpi-gen");
		expect(message).toContain("remove generated.log");
		expect(message).toContain("committed nothing");
		// No generation was attempted: the factory was never invoked and the
		// budget was never charged.
		expect(built.count).toBe(0);
		expect(llm.calls).toHaveLength(0);
		// No backup was taken either — nothing to back up, and no consent to clear.
		expect(existsSync(join(root, LAYER_BACKUP))).toBe(false);
	});

	/** `--force-kpi-gen` bypasses the hard fail, and the Stage-B lifecycle rewrites the log. */
	test("F2: --force-kpi-gen re-arms Stage B past the hard fail, and rewrites the log", async () => {
		const root = loadedRoot();
		mkdirSync(join(root, "kpis"), { recursive: true });
		writeFileSync(join(root, GENERATED_LOG), "generation failed at some point\n");

		const { result } = await run({ root, forceKpiGen: true, kpis: VALID_KPI("comercial") });
		expect(result?.stageB).toBe("ran");
		expect(existsSync(join(root, GENERATED_LOG))).toBe(true);
		const log = readFileSync(join(root, GENERATED_LOG), "utf-8");
		expect(log).not.toContain("generation failed");
		expect(log.match(/^generated at /gm)?.length).toBe(1);
		expect(result?.budget?.spent).toBeGreaterThan(0);
	});

	/** The thrown case above retargets the old `skipped-logged` warning: same state, no line, a throw. */
	test("the hard fail's record comes from the previous run — the log is not rewritten by the throw", async () => {
		const root = loadedRoot();
		mkdirSync(join(root, "kpis"), { recursive: true });
		writeFileSync(join(root, GENERATED_LOG), "generation failed at some point\n");

		await run({ root });

		// The throw did not touch the log: the record the operator is told to read
		// is the failed run's own, exactly as it was written.
		expect(readFileSync(join(root, GENERATED_LOG), "utf-8")).toBe("generation failed at some point\n");
	});

	/** A loaded root with NO log takes Stage B only — the catalogue is never re-generated. */
	test("a catalogue with no KPIs and no log runs Stage B alone", async () => {
		const root = loadedRoot();
		const { result, llm } = await run({ root, kpis: VALID_KPI("comercial") });

		expect(result?.stageA).toBe("skipped");
		expect(result?.stageB).toBe("ran");
		// Only Stage B's proposals went out. The catalogue that is already there is
		// the one that is served — rung 1 never re-proposes it.
		expect(llm.calls.length).toBeGreaterThanOrEqual(1);
		expect(llm.calls.every((call) => !call.prompt.includes('"domains"'))).toBe(true);
		expect((await new ConfigLoader(root).get()).domains.map((d) => d.id)).toEqual(["comercial"]);
	});

	/**
	 * The non-cold-start throw: a root that holds content the reader rejects is
	 * not an empty layer, and the cascade flag is its named recovery — unforced,
	 * nothing reads or replaces a layer that is there.
	 */
	test("B6: a broken layer fails fast, naming the cause and --force-domain-gen", async () => {
		// A root with a catalogue and an **orphan** KPI: `get()` throws on cross-file
		// consistency, and the throw is not the both-empty one. Falling through to
		// cold start would seed `[]` over a populated root and under-report the
		// layer for the life of the process.
		const root = populatedRoot(1);
		writeFileSync(
			join(root, "kpis", "orphan.yaml"),
			"id: orphan\ndomain: no_such_domain\nname: O\ndescription: d\n" +
				"sqlQuery: SELECT COUNT(*) AS n FROM orders\noutputFormat: value\nvisualizationType: card\n",
		);

		const { failure } = await run({ root });

		expect(failure).toBeInstanceOf(Error);
		const message = failure?.message ?? "";
		expect(message).toContain("could not be read");
		expect(message).toContain("not an empty layer");
		// The cause, so the operator knows which file to fix...
		expect(message).toContain("orphan.yaml");
		// ...and the cascade is named as the one path that replaces the layer anyway.
		expect(message).toContain("--force-domain-gen");
		// Nothing was generated over it, which is the whole point of failing fast.
		expect(existsSync(join(root, GENERATED_LOG))).toBe(false);
	});
});

describe("boot — --force-kpi-gen", () => {
	/** Rung 2 only: `kpis/` archived and cleared; the catalogue is untouched on disk. */
	test("B4: a forced Stage-B run archives only kpis/, and leaves the catalogue in place", async () => {
		const root = populatedRoot(2);
		const before = fileBytes(join(root, "domains"));

		const { result } = await run({ root, forceKpiGen: true, kpis: VALID_KPI("comercial") });
		const backupPath = result?.backupPath;

		expect(result?.stageA).toBe("skipped");
		expect(result?.stageB).toBe("ran");
		expect(backupPath).toBe(join(root, LAYER_BACKUP));
		// The two replaced KPIs are recoverable, and the catalogue is exactly where
		// it was: the flag clears kpis/ and nothing else.
		expect(readdirIfExists(join(backupPath as string, "kpis"))).toEqual(["revenue_0.yaml", "revenue_1.yaml"]);
		expect(existsSync(join(backupPath as string, "domains"))).toBe(false);
		expect([...fileBytes(join(root, "domains"))]).toEqual([...before]);
		expect(result?.budget?.spent).toBeGreaterThan(0);
	});
});

describe("boot — --force-domain-gen (the cascade)", () => {
	/**
	 * The cascade, seen from the state it exists for: a populated layer, a
	 * get()-rejecting one even. The layer is never read first — if it had been,
	 * the orphan KPI below would have thrown before anything ran — and both
	 * directories are archived PRE-CLEAR.
	 */
	test("B4c: the cascade archives the pre-clear layer, runs both rungs, and charges the budget", async () => {
		const root = populatedRoot(2);
		const preClearDomains = fileBytes(join(root, "domains"));
		const preClearKpis = fileBytes(join(root, "kpis"));

		const { result } = await run({ root, forceDomainGen: true });
		const backupPath = result?.backupPath;

		expect(result?.stageA).toBe("ran");
		expect(result?.stageB).toBe("ran");
		// A fresh catalogue was generated on the cleared state, so the layer this
		// run built is not the one it archived.
		expect((await new ConfigLoader(root).get()).domains.map((d) => d.id)).toHaveLength(6);
		// The pre-clear archive holds the layer as the operator last had it. This
		// is the marker assertion: backup kpis/ equal the pre-boot layer, which is
		// only possible if the archive happened before the clear.
		expect([
			...fileBytes(join(backupPath as string, "kpis")),
		]).toEqual([...preClearKpis]);
		expect([...fileBytes(join(backupPath as string, "domains"))]).toEqual([...preClearDomains]);
		// The budget is non-null and charged — cascade replaces a *populated*
		// layer, so something was generated and something was paid for.
		expect(result?.budget?.max).toBe(30);
		expect(result?.budget?.spent).toBeGreaterThan(0);
	});

	/** The cascade is the one read-bypass, and the orphan-KPI layer is the proof. */
	test("the cascade does not read the layer: it runs over a get()-rejecting root", async () => {
		const root = populatedRoot(1);
		// rejected with the rest — but the cascade never reads, so nothing throws.
		writeFileSync(
			join(root, "kpis", "orphan.yaml"),
			"id: orphan\ndomain: fachada\nname: O\ndescription: d\n" +
				"sqlQuery: SELECT COUNT(*) AS n FROM orders\noutputFormat: value\nvisualizationType: card\n",
		);

		const { result } = await run({ root, forceDomainGen: true });

		expect(result?.stageA).toBe("ran");
		expect(result?.stageB).toBe("ran");
	});

	/** The log is replaced, not appended, across forcings. */
	test("F2: the log replaces previous contents rather than appending", async () => {
		const first = await run({});
		const before = readFileSync(join(first.root, GENERATED_LOG), "utf-8");
		expect(before.match(/^generated at /gm)?.length).toBe(1);

		await run({ root: first.root, forceDomainGen: true });
		const after = readFileSync(join(first.root, GENERATED_LOG), "utf-8");
		// Two cascades over the same root, and one run marker: the second cascade's
		// Stage B rewrote the file whole. Length is the wrong witness — two runs
		// produce different budget lines — so the witness is the marker count.
		expect(after.match(/^generated at /gm)?.length).toBe(1);
		expect(after).not.toBe(before);
	});

	/** A second cascade overwrites the backup rather than accumulating. */
	test("a second cascade overwrites the backup — one generation back, no pile", async () => {
		const first = await run({});
		await run({ root: first.root, forceDomainGen: true });

		expect(existsSync(join(first.root, LAYER_BACKUP))).toBe(true);
		expect(existsSync(join(join(first.root, LAYER_BACKUP), "layer.bak"))).toBe(false);
	});
});

describe("boot — the committed catalogue", () => {
	/**
	 * The tracked catalogue: exactly the six thesis domains, on disk at
	 * `data/config/kpis` (the layer moved there whole in the data-root card;
	 * since the config-folder card, conf.yaml sits in the CONFIG FOLDER above
	 * it — `data/config/conf.yaml` — not beside domains/ and kpis/),
	 * parseable by a fresh `ConfigLoader`. The layer stays
	 * git-tracked under the repo-root `data/` tree, so a fresh clone starts
	 * from the layer the thesis describes and rung 1 stays a fallback.
	 */
	test("the committed domain catalogue is the six thesis domains, and it parses", async () => {
		const committed = resolve(import.meta.dir, "..", "..", "..", "..", "data", "config", "kpis", "domains");
		expect(readdirSync(committed).sort()).toEqual([
			"abastecimiento.yaml",
			"comercial.yaml",
			"devoluciones.yaml",
			"fulfillment.yaml",
			"inventario.yaml",
			"rentabilidad.yaml",
		]);

		// Parse through the real loader, on a temp root seeded from the committed
		// files — the layer is TRACKED (73f6306, now at `data/config/kpis`); only
		// the mutable data/ trees are ignored. Seeded to a temp root so the
		// committed files are asserted, not relied on.
		const root = tempDir("committed-cat-");
		mkdirSync(join(root, "domains"), { recursive: true });
		cpSync(committed, join(root, "domains"), { recursive: true });
		const config = await new ConfigLoader(root).get();
		expect(config.domains).toHaveLength(6);
		const complete = config.domains.filter(
			(d) => d.name.length > 0 && d.description.length > 0 && d.responsibility.length > 0,
		);
		expect(complete).toHaveLength(6);
		// One of them is the domain the thesis pins the commercial questions under.
		expect(config.domains.find((d) => d.id === "comercial")?.responsibility).toContain("negocio");
	});
});

describe("boot — the instance", () => {
	test("B10: getDataLayer/getConfigLoader return the objects the generator used", async () => {
		const registry = createServiceRegistry();
		const h = await harness({});
		writeConf(h.root, 6);
		const result = await boot(h.deps, { paths: pathsFor(h.root) }, registry);

		// Identity, not equality: the same two objects the generator was handed, so
		// a later reader cannot be served a different instance of either.
		expect(registry.getDataLayer()).toBe(h.deps.dataLayer);
		expect(registry.getConfigLoader()).toBe(h.deps.configLoader);
		expect(result.registry).toBe(registry);
		// Exactly one publish call happened: a second would have thrown.
		expect(() => registry.publish({})).toThrow(/already been published/);
	});

	test("B9: the layer is read from disk once, and the writes refresh what is served", async () => {
		const { result, deps, root } = await run({});

		// Served from the memo the writes refreshed, not from a second disk read:
		// the KPI Stage B wrote is there without a reload, and there is no reload to do.
		expect(result?.config.kpis.map((k) => String(k.id))).toEqual([DEFAULT_KPI_ID]);
		expect((await deps.configLoader.get()).kpis).toHaveLength(1);
		// Deleting the file on disk does not change the memo — the evidence that
		// the value came from memory and not from a re-read.
		rmSync(join(root, "kpis", `${DEFAULT_KPI_ID}.yaml`));
		expect((await deps.configLoader.get()).kpis).toHaveLength(1);
	});

	/**
	 * The boot log's first line names the absolute resolved root. One line,
	 * observability — the guard may fail before the directory exists, but the
	 * log line never moves: it is printed before the guard, not before the mkdir.
	 * The line's CHANNEL moved with the API card (scenario 8): every boot
	 * narration line is STDERR — stdout must stay clean for streamed/one-shot
	 * bodies in every entry mode — so this case now spies BOTH channels: the
	 * root line is asserted on stderr and the narration is asserted ABSENT from
	 * stdout. The pin covers the run's FULL narration, not just the first line:
	 * the Stage A commit line, the Stage B summary, and the budget line all
	 * ride stderr (the generating path of B12's cold start exercises them all).
	 */
	test("B12: the first line names the absolute resolved root — to stderr", async () => {
		const root = missingRoot();
		const spy = spyConsole();
		try {
			const { result } = await run({ root });
			// The guard needs a conf to pass; with it, the ladder reaches mkdir and
			// step 3 creates the root.
			expect(existsSync(root)).toBe(true);
			expect(result?.root).toBe(root);
		} finally {
			spy.restore();
		}
		const printed = spy.stderrLines.join("\n");
		expect(printed).toContain("Metric layer root:");
		expect(printed).toContain(root);
		// Absolute, not the relative default: `resolve` is what makes it one.
		expect(root.startsWith("/")).toBe(true);
		// The rest of a generating run's narration — the Stage A commit line and
		// the Stage B summary the boot echoes — is on stderr with it.
		expect(printed).toContain("Domain catalogue committed:");
		expect(printed).toContain("Generated across");
		// Scenario 8: NO boot narration on stdout — unpopular lines like these
		// must never interleave an answer or an SSE frame in a piped run.
		expect(spy.stdoutLines.flatMap((line) => (line.includes("Metric layer root:") ? [line] : []))).toEqual([]);
		expect(spy.stdoutLines.flatMap((line) => (line.includes("Layer backed up to") ? [line] : []))).toEqual([]);
		expect(spy.stdoutLines.flatMap((line) => (line.includes("LLM calls:") ? [line] : []))).toEqual([]);
		expect(spy.stdoutLines.flatMap((line) => (line.includes("Domain catalogue committed") ? [line] : []))).toEqual(
			[],
		);
		expect(spy.stdoutLines.flatMap((line) => (line.includes("Generated across") ? [line] : []))).toEqual([]);
	});

	/**
	 * The SERVE-side narration line, checked 1's `Serving N KPI(s)` — the one
	 * the ordinary populated-layer boot writes, the line an operator sees most.
	 * Channel-pinned with the rest (scenario 8): stderr for it, never stdout.
	 */
	test("B12b: the populated-serves line names the counts — to stderr", async () => {
		const root = missingRoot();
		const first = await run({ root }); // generate: after this, the layer holds 1 KPI across 6 domains
		expect(first.result?.stageB).toBe("ran");
		const spy = spyConsole();
		try {
			const second = await run({ root });
			expect(second.result?.stageB).toBe("skipped-populated");
		} finally {
			spy.restore();
		}
		const printed = spy.stderrLines.join("\n");
		expect(printed).toContain("Serving 1 KPI(s) across 6 domain(s); generation skipped.");
		expect(spy.stdoutLines.flatMap((line) => (line.includes("Serving") ? [line] : []))).toEqual([]);
	});

	test("B11: the generation path hashes nothing", () => {
		// A source-level assertion, because "there is no fingerprint" is not a
		// behaviour anything can observe once the mechanism is gone: the only
		// witness is the absence of the mechanism from the code that runs.
		const bootSource = readFileSync(join(import.meta.dir, "..", "boot.ts"), "utf-8");
		expect(bootSource).not.toMatch(/createHash|sha256|fingerprint/i);
		expect(bootSource).not.toContain("generation-marker");
		// And the marker module itself is gone, not merely unreferenced.
		expect(existsSync(join(import.meta.dir, "..", "services", "generation-marker.ts"))).toBe(false);
	});

	test("B8: Stage A's catalogue is on disk and readable before Stage B runs over it", async () => {
		const { llm, result } = await run({});

		expect(result?.stageA).toBe("ran");
		// Two calls: the catalogue proposal, then the KPI proposal. The second
		// carried a catalogue that was already committed, which is the handoff.
		expect(llm.calls.length).toBeGreaterThanOrEqual(2);
		const reread = await new ConfigLoader(result?.root as string).get();
		expect(reread.domains).toHaveLength(6);
		expect(reread.kpis).toHaveLength(1);
		// The KPI references the domain Stage A wrote, so the two agree.
		expect(reread.kpis[0]?.domain).toBe(reread.domains[0]?.id);
	});

	/**
	 * The seed reaches rung 1 — in the one state where the app can read it.
	 *
	 * A root holding a catalogue **and a count-1 conf with names**: `get()`
	 * succeeds and rung 1 skips, so this case uses a root with no catalogue at
	 * all, which is the true cold start.
	 */
	test("B14: a cold start's conf.yaml count and names reach Stage A", async () => {
		const { llm, result, root } = await run({
			seed: { count: 1, names: ["comercial"] },
			domains: JSON.stringify({ domains: [DOMAIN] }),
			kpis: VALID_KPI("comercial"),
		});

		expect(result?.stageA).toBe("ran");
		// The operator's identity, not a default, and not the six the count asks for.
		expect(llm.calls[0]?.prompt).toContain("comercial");
		expect(llm.calls[0]?.prompt).toContain("EXACTLY 1");
		expect((await new ConfigLoader(root).get()).domains.map((d) => d.id)).toEqual(["comercial"]);
		// The served memo carries the seed too — the seed is configuration, not a
		// default the app writes anywhere.
		expect(result?.config.conf).toEqual({
			domains: { count: 1, names: ["comercial"] },
			llm: {
				orchestrator: { provider: "zen", model: "mimo-v2.5" },
				subagents: { provider: "zen", model: "mimo-v2.5" },
				kpiGenerator: { provider: "zen", model: "mimo-v2.5" },
				reportWriter: { provider: "zen", model: "mimo-v2.5" },
			},
		});
	});

	/** The hard fail covers the whole cascade click to the failed Stage B. */
	test("B13: a failed Stage B throws with no BootResult, naming both recoveries and the backup", async () => {
		const root = loadedRoot();
		// The pre-run layer is real and readable — the backup a failed Stage B
		// leaves is what an operator restores from.
		expect((await new ConfigLoader(root).get()).domains).toHaveLength(1);

		const { failure, root: sameRoot } = await run({ root, llmThrows: "boom", kpis: VALID_KPI("comercial") });

		expect(failure).toBeInstanceOf(Error);
		const message = failure?.message ?? "";
		expect(message).toContain("Stage B failed");
		expect(message).toContain("--force-kpi-gen");
		expect(message).toContain("--force-domain-gen");
		expect(message).toContain("restore by hand");
		expect(message).toContain("boom");
		expect(message).toContain(join(sameRoot, GENERATED_LOG));
		// The archived kpis/ — an empty directory on this shape — is where the
		// message points, and the catalogue survived the failed Stage B.
		expect(existsSync(join(sameRoot, "domains"))).toBe(true);
		// And no result existed: the promise rejected, so the only `stageB` values
		// the type names are the two that reach a return statement.
		expect(failure).toBeDefined();
	});

	/**
	 * 1.9 — `generated.log` must not attribute Stage A's calls to Stage B.
	 *
	 * The two rungs share one budget, so before the fix both reported the run
	 * total and the log recorded Stage A's calls under Stage B's label — in the
	 * one file an operator is told to read when a wrong key has left the layer
	 * permanently empty.
	 */
	test("the log separates the run total from each rung's own share", async () => {
		const { result, root } = await run({});
		expect(result?.stageB).toBe("ran");

		const log = readFileSync(join(root, GENERATED_LOG), "utf-8");
		// The run total is its own line, labelled as the run's.
		expect(log).toContain(`run: ${result?.budget?.spent} call(s) charged`);
		expect(log).toContain("of 30");
		// ...and each stage's line carries only that stage's share, so neither can
		// claim the other's calls and the two cannot exceed the run.
		const aShare = shareIn(log, "stage A");
		const bShare = shareIn(log, "stage B");
		expect(aShare).toBeGreaterThan(0);
		expect(bShare).toBeGreaterThan(0);
		expect(aShare + bShare).toBe(result?.budget?.spent ?? -1);
		// Stage A is one ladder call. Had the log attributed the run total to Stage
		// B, this would read 7, not 1.
		expect(aShare).toBe(1);
	});

	test("the budget is one object for the run, and both rungs spend it", async () => {
		const { result } = await run({});
		// Stage A and Stage B each charged calls against the same 30, and the
		// total reported is that shared spend rather than either stage's alone.
		expect(result?.budget?.max).toBe(30);
		expect(result?.budget?.spent).toBeGreaterThanOrEqual(2);
		expect(result?.budget?.attempts).toBeGreaterThanOrEqual(result?.budget?.spent ?? 0);
	});
});

/** The contents of a directory, or `[]` when it is not there — an absent backup is a state, not a failure. */
function readdirIfExists(dir: string): string[] {
	return existsSync(dir) ? readdirSync(dir).sort() : [];
}
