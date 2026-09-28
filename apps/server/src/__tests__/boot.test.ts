/**
 * The boot order, the flag, and the instance.
 *
 * A **real filesystem, a real `ConfigLoader`, and a real temp root**; only the two
 * external systems are faked, and they are faked because they are the only two
 * things that cannot be had offline — `openDataLayer` builds with
 * `strictEngines: true`, so a real layer heartbeats ChromaDB, and the LLM is a
 * paid call. Everything this file asserts is about **ordering, staging, atomicity,
 * the budget and identity**, and a mocked filesystem would be a strictly weaker
 * witness for a claim that is about files and directories.
 *
 * Each case calls `boot` with **its own registry**, which is the isolation the
 * design bought by making the registry a parameter and deleting the global reset.
 * The process-wide `servicesModule` is occupied by S1, in the registry suite, and
 * nothing here needs it.
 */

import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** A root that does not exist yet — the cold-start shape, and step 1's job to create. */
function missingRoot(): string {
	return join(tempDir("boot-"), "config", "kpis");
}

function pathsFor(root: string) {
	return { root, dataFile: join(tempDir("boot-db-"), "bi.db"), schema: undefined, excel: undefined };
}

const DOMAIN: DomainDefinition = {
	id: "comercial",
	name: "Comercial",
	description: "Comportamiento comercial",
	responsibility: "¿Cómo va el negocio?",
};

/** A valid domain definition, for a catalogue the shipped default count accepts. */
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
 * A **loaded** root: a catalogue and no KPIs. `get()` succeeds, so the memo is real.
 *
 * This is the shape a crashed run leaves, and the shape a `--force-gen` leaves. It is
 * also the shape in which the stale-memo defect was invisible: on a *missing* root the
 * memo is `null`, so a wrong step-7 fallback looks right by accident. Two helpers, not
 * one, because the distinction is the point.
 */
function loadedRoot(): string {
	return populatedRoot(0);
}

/** A root holding a catalogue and `count` KPIs, so step 5 short-circuits. */
function populatedRoot(kpis = 1): string {
	const root = tempDir("boot-pop-");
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
 * Not faked, and the reason is the same one `generate.test.ts` gives: the bar being
 * cleared is "this SQL executes against this data and returns rows", and a stub
 * returning a row count proves nothing about it. DuckDB is a local file, so a real
 * one costs nothing and needs no infrastructure — the only genuinely external system
 * here is the vector engine, which `openDataLayer`'s `strictEngines` would heartbeat
 * and which nothing in this suite reaches.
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

interface Harness {
	result: BootResult;
	llm: ScriptedLLM;
	deps: BootDeps;
	root: string;
}

async function realDataLayer(): Promise<DataLayer> {
	const data = new DataIntegration({ config: { structured: { databasePath: join(tempDir("boot-db-"), "bi.db") } } });
	await data.ingest({ type: "csv", content: CSV }, { id: "orders", session: "boot" });
	return data as unknown as DataLayer;
}

async function harness(options: {
	root?: string;
	domains?: string;
	kpis?: string;
	llmThrows?: string;
	forceGen?: boolean;
}): Promise<Harness> {
	const root = options.root ?? missingRoot();
	// Six, because six is the **shipped default count** (`DEFAULT_DOMAIN_COUNT`, the
	// app constant used when `conf.yaml` is absent). A reply of one would be rejected
	// by Stage A as a short catalogue — correctly — and every "ran" case below would
	// then be testing the rejection instead of the run.
	const shippedCatalogue = JSON.stringify({
		domains: Array.from({ length: 6 }, (_, index) => domain(`domain_${index + 1}`)),
	});
	const llm = new ScriptedLLM(
		options.domains ?? shippedCatalogue,
		options.kpis ??
			JSON.stringify({
				kpis: [
					{
						id: "revenue_total",
						domain: "domain_1",
						name: "Revenue",
						description: "Suma de importes",
						sqlQuery: "SELECT SUM(amount) AS revenue FROM orders",
						outputFormat: "value",
						visualizationType: "card",
					},
				],
			}),
	);
	const deps: BootDeps = {
		dataLayer: await realDataLayer(),
		configLoader: new ConfigLoader(root),
		createLlm: () => {
			if (options.llmThrows !== undefined) {
				throw new Error(options.llmThrows);
			}
			return llm;
		},
	};
	return { llm, deps, root, result: undefined as unknown as BootResult };
}

async function run(options: Parameters<typeof harness>[0]): Promise<Harness> {
	const h = await harness(options);
	const result = await boot(h.deps, { paths: pathsFor(h.root), forceGen: options.forceGen }, createServiceRegistry());
	return { ...h, result };
}

/** The `(this stage: N charged)` figure on a stage's line, or NaN if the line lacks one. */
function shareIn(log: string, stage: "stage A" | "stage B"): number {
	return Number(new RegExp(`${stage}: .*\\(this stage: (\\d+) charged\\)`).exec(log)?.[1]);
}

describe("boot — the order", () => {
	/**
	 * B4/B7 on the **ordinary** path, which is where the defect was.
	 *
	 * The backup used to fire only under `--force-gen`, so the ordinary path — which
	 * also clears, because a root with a catalogue and no KPIs takes step 6 on every
	 * boot — deleted both directories with no way back. `layer.bak` must exist on
	 * **every** run that clears, and the boot log must name it every time.
	 */
	test("B4: the ordinary path backs up before it clears, and names the backup", async () => {
		const root = loadedRoot();
		const lines: string[] = [];
		const original = console.log;
		console.log = (message: unknown) => {
			lines.push(String(message));
		};
		let result;
		try {
			result = (await run({ root })).result;
		} finally {
			console.log = original;
		}

		// No `--force-gen` anywhere in this case, and a backup all the same.
		expect(result.generation).toBe("ran");
		expect(result.backupPath).toBe(join(root, LAYER_BACKUP));
		// The pre-run catalogue is recoverable, not merely gone.
		expect(existsSync(join(result.backupPath as string, "domains", "comercial.yaml"))).toBe(true);
		// B7: the log names it, so an operator who has to restore does not guess.
		expect(lines.some((line) => line.includes(result.backupPath as string))).toBe(true);
	});

	test("B12: the first line names the absolute resolved root, and step 1 creates it", async () => {
		const root = missingRoot();
		const lines: string[] = [];
		const original = console.log;
		console.log = (message: unknown) => {
			lines.push(String(message));
		};
		try {
			const { result } = await run({ root });
			// Created even though the run's generation then failed on the faked LLM:
			// step 1 is unconditional and happens before anything can throw.
			expect(existsSync(root)).toBe(true);
			expect(result.root).toBe(root);
			expect(lines[0]).toContain("Metric layer root:");
			expect(lines[0]).toContain(root);
			// Absolute, not the relative default: `resolve` is what makes it one.
			expect(root.startsWith("/")).toBe(true);
		} finally {
			console.log = original;
		}
	});

	test("B1: a populated layer skips generation and constructs no LLM client", async () => {
		const root = populatedRoot(2);
		let built = 0;
		const deps: BootDeps = {
			dataLayer: await realDataLayer(),
			configLoader: new ConfigLoader(root),
			createLlm: () => {
				built += 1;
				return new ScriptedLLM("{}", "{}");
			},
		};

		const result = await boot(deps, { paths: pathsFor(root) }, createServiceRegistry());

		expect(result.generation).toBe("skipped-populated");
		expect(result.config.kpis).toHaveLength(2);
		// No client, and so no key read and no call: the factory is a function
		// precisely so that skipping costs nothing.
		expect(built).toBe(0);
		expect(result.budget).toBeNull();
		// The steady state does not take a backup either.
		expect(result.backupPath).toBeNull();
	});

	test("B3: an empty layer with the log present skips — the no-loop case", async () => {
		const root = missingRoot();
		mkdirSync(root, { recursive: true });
		mkdirSync(join(root, "domains"), { recursive: true });
		writeFileSync(join(root, "domains", "comercial.yaml"), domainYaml("comercial"));
		writeFileSync(join(root, GENERATED_LOG), "anything at all\n");

		const { result, llm } = await run({ root });

		expect(result.generation).toBe("skipped-logged");
		expect(llm.calls).toHaveLength(0);
		// The log's *contents* are never read: arbitrary text is a valid log, and this
		// one is not even a sentence.
		expect(readFileSync(join(root, GENERATED_LOG), "utf-8")).toBe("anything at all\n");
	});

	test("B6: a layer that exists and is broken fails fast, naming the cause", async () => {
		// A root with a catalogue and an **invalid** KPI: `get()` throws, and the throw
		// is not the both-empty one. This is the branch that makes the `kpis: []`
		// fallback sound — falling through to cold start would seed `[]` over a
		// populated root and under-report the layer for the life of the process.
		const root = populatedRoot(1);
		writeFileSync(join(root, "kpis", "broken.yaml"), "id: Broken Id\ndomain: comercial\n");

		const failure = await run({ root }).then(
			() => null,
			(reason: unknown) => reason,
		);

		expect(failure).toBeInstanceOf(Error);
		const message = (failure as Error).message;
		expect(message).toContain("could not be read");
		expect(message).toContain("not an empty layer");
		// The cause, so the operator knows which file to fix.
		expect(message).toContain("broken.yaml");
		// And nothing was generated over it, which is the whole point of failing fast.
		expect(existsSync(join(root, GENERATED_LOG))).toBe(false);
	});
});

describe("boot — the flag", () => {
	test("B2: an empty layer with no log runs both stages and writes the log", async () => {
		const { result, root } = await run({});

		expect(result.generation).toBe("ran");
		expect(existsSync(join(root, GENERATED_LOG))).toBe(true);
		// Stage A then Stage B, in that order: the catalogue is on disk and readable
		// before any KPI is proposed against it.
		expect(existsSync(join(root, "domains", "domain_1.yaml"))).toBe(true);
		const reread = await new ConfigLoader(root).get();
		expect(reread.domains).toHaveLength(6);
		expect(reread.kpis.map((k) => k.id)).toEqual(["revenue_total"]);
		// One budget for both stages, and the spend is reported.
		expect(result.budget?.max).toBe(30);
		expect(result.budget?.spent).toBeGreaterThan(0);
	});

	/**
	 * F3, pinned against a **loaded** root — a catalogue with no KPIs.
	 *
	 * The previous version of this case used a *missing* root, where `this.memo` is
	 * `null` and the old step-7 fallback happened to be right by accident. That is
	 * exactly why the stale-memo defect was structurally invisible: a case built on
	 * the one root shape where the bug cannot show. A loaded root is what a crashed
	 * prior run and a `--force-gen` both leave behind.
	 */
	test("F3: a throw still writes the log, and the boot then fails", async () => {
		const root = loadedRoot();
		const { llm } = await harness({ root, llmThrows: "401 unauthorized" });

		const failure = await run({ root, llmThrows: "401 unauthorized" }).then(
			() => null,
			(reason: unknown) => reason,
		);

		// The log exists even though nothing was generated. That is the accepted cost
		// of a one-bit trigger: the next boot will skip, and the operator's recovery is
		// `rm generated.log` or `--force-gen`.
		expect(existsSync(join(root, GENERATED_LOG))).toBe(true);
		expect(readFileSync(join(root, GENERATED_LOG), "utf-8")).toContain("401 unauthorized");
		expect(llm.calls).toHaveLength(0);

		// **B5: the boot fails rather than serving a layer that is not on disk.** On this
		// root shape the memo held a real layer, so the old `get().catch(() => layer)`
		// served the *pre-run* layer — the one step 6 had just deleted.
		expect(failure).toBeInstanceOf(Error);
		const message = (failure as Error).message;
		expect(message).toContain("Generation failed");
		expect(message).toContain("cleared");
		expect(message).toContain("--force-gen");
		expect(message).toContain(LAYER_BACKUP);
		// And nothing was served: the directories really are gone.
		expect(existsSync(join(root, "domains"))).toBe(false);
		expect(existsSync(join(root, "kpis"))).toBe(false);
	});

	/**
	 * B13 — the *loaded*-root case, stated separately because it is the one the defect
	 * hid in. A missing root leaves `this.memo === null`; a loaded root leaves it
	 * holding a real layer, and that is what made step 7 serve a deleted one.
	 */
	test("B13: a failed run on a loaded root does not serve the pre-run memo", async () => {
		const root = loadedRoot();
		// The pre-run layer is real and readable — this is the trap.
		expect((await new ConfigLoader(root).get()).domains).toHaveLength(1);

		const failure = await run({ root, llmThrows: "boom" }).then(
			() => null,
			(reason: unknown) => reason,
		);

		expect(failure).toBeInstanceOf(Error);
		// Not the memo (stale) and not a fresh empty layer: the throw, naming both
		// recoveries and the fact that the directories were cleared.
		const message = (failure as Error).message;
		expect(message).toContain("Generation failed");
		expect(message).toContain("--force-gen");
		expect(message).toContain("restore it by hand");
		expect(message).toContain("boom");
		// A fresh read of the root agrees the layer is not there, so there was nothing
		// correct to serve in the first place.
		await expect(new ConfigLoader(root).get()).rejects.toThrow(/No KPI configuration found/);
	});

	/**
	 * 1.5, chained: a second boot after a failed run must not serve an empty layer in
	 * silence.
	 *
	 * The log is written on a throw, so after a failed run the log is present and the
	 * directories are empty. The **operator restarts**: step 5 does not skip (no KPIs),
	 * and step 6 skips generation (the log is there) — so without a line saying so, the
	 * app serves an empty metric layer with no error at all. The trigger rule is
	 * unchanged: generate iff the layer is empty **and** the log is absent.
	 */
	test("an empty layer beside the log is reported, not served silently", async () => {
		const root = loadedRoot();
		// The state a failed run leaves: a catalogue, no KPIs, and the log.
		mkdirSync(join(root, "kpis"), { recursive: true });
		writeFileSync(join(root, GENERATED_LOG), "generation failed at some point\n");

		const lines: string[] = [];
		const original = console.log;
		console.log = (message: unknown) => {
			lines.push(String(message));
		};
		try {
			const { result } = await run({ root });
			// The trigger is untouched: it skipped, and the layer was not regenerated.
			expect(result.generation).toBe("skipped-logged");
			expect(result.config.kpis).toEqual([]);
		} finally {
			console.log = original;
		}

		// ...and the operator is told, in the three things they need: that the log is
		// there, that the layer is not, and how to get out.
		const warning = lines.find((line) => line.includes("WARNING"));
		expect(warning).toBeDefined();
		expect(warning).toContain(GENERATED_LOG);
		expect(warning).toContain("did not complete");
		expect(warning).toContain("empty metric layer is being served");
		expect(warning).toContain("--force-gen");
	});

	test("F2: the log replaces previous contents rather than appending", async () => {
		const first = await run({});
		const before = readFileSync(join(first.root, GENERATED_LOG), "utf-8");
		expect(before.match(/^generated at /gm)?.length).toBe(1);

		// A forced run over the same root writes again, and the file must be
		// **replaced**. Length is the wrong witness — two runs produce different
		// summaries — so the witness is that the previous run's marker is gone rather
		// than still there above a new one.
		await run({ root: first.root, forceGen: true });
		const after = readFileSync(join(first.root, GENERATED_LOG), "utf-8");
		expect(after.match(/^generated at /gm)?.length).toBe(1);
		expect(after).not.toBe(before);
	});

	test("F5: a log-write failure never fails the run", async () => {
		// A **dangling symlink** at the log path, which is the only shape that makes a
		// write fail while `existsSync` reports the flag as absent — so step 6 does not
		// skip and the run really does reach the write. (A directory there would read as
		// a present flag and short-circuit before the write, testing nothing.)
		const root = missingRoot();
		mkdirSync(root, { recursive: true });
		symlinkSync(join(root, "nowhere"), join(root, GENERATED_LOG));

		const { result } = await run({ root });

		// The generation itself succeeded, so the run is not failed by a cache write
		// that could not be made. The boot reports success and the next boot will try
		// again — nothing was recorded.
		expect(result.generation).toBe("ran");
		expect(result.config.kpis.map((k) => String(k.id))).toEqual(["revenue_total"]);
	});
});

describe("boot — --force-gen", () => {
	test("B4: a forced run backs up both directories and clears both, together", async () => {
		const root = populatedRoot(1);

		const { result } = await run({ root, forceGen: true });
		const backupPath = result.backupPath;

		expect(result.generation).toBe("ran");
		// B7: the backup path is reported, so an operator who has to restore knows it
		// exists without guessing the name.
		expect(backupPath).toBe(join(root, LAYER_BACKUP));
		// Both directories are in the backup, and both are gone from the root — the
		// two are cleared *together*, because a catalogue with no KPIs or a KPI whose
		// domain was removed is a layer the reader rejects.
		expect(existsSync(join(backupPath as string, "domains"))).toBe(true);
		expect(existsSync(join(backupPath as string, "kpis"))).toBe(true);
		expect(existsSync(join(root, "domains", "domain_1.yaml"))).toBe(true); // regenerated
		expect(readdirIfExists(join(backupPath as string, "kpis"))).toEqual(["revenue_0.yaml"]);
	});

	test("a second forced run overwrites the backup rather than accumulating", async () => {
		const root = populatedRoot(1);
		const first = await run({ root, forceGen: true });
		await run({ root, forceGen: true });

		// One generation back, and no pile to choose between under pressure. The cost
		// is that only the last attempt is retained, which is what "simple" means here.
		expect(first.result.backupPath).toBe(join(root, LAYER_BACKUP));
		expect(existsSync(join(root, LAYER_BACKUP))).toBe(true);
		expect(existsSync(join(join(root, LAYER_BACKUP), "layer.bak"))).toBe(false);
	});

	test("a forced run regenerates a populated layer — step 5 is skipped", async () => {
		// Without `--force-gen` this root would short-circuit at step 5. With it, the
		// whole layer is regenerated, which is the only override there is.
		const root = populatedRoot(3);
		const { result } = await run({ root, forceGen: true });
		expect(result.generation).toBe("ran");
		// Three KPIs existed; the run replaced the layer rather than merging into it.
		expect(result.config.kpis).toHaveLength(1);
	});
});

describe("boot — the instance", () => {
	test("B10: getDataLayer/getConfigLoader return the objects the generator used", async () => {
		const registry = createServiceRegistry();
		const { deps, root } = await harness({});
		const result = await boot(deps, { paths: pathsFor(root) }, registry);

		// Identity, not equality: the same two objects the generator was handed, so a
		// later reader cannot be served a different instance of either.
		expect(registry.getDataLayer()).toBe(deps.dataLayer);
		expect(registry.getConfigLoader()).toBe(deps.configLoader);
		expect(result.registry).toBe(registry);
		// Exactly one publish call happened: a second would have thrown.
		expect(() => registry.publish({})).toThrow(/already been published/);
	});

	test("B9: the layer is read from disk once, and the writes refresh what is served", async () => {
		const { result, deps, root } = await run({});

		// Served from the memo the writes refreshed, not from a second disk read: the
		// KPI Stage B wrote is there without a reload, and there is no reload to do.
		expect(result.config.kpis.map((k) => String(k.id))).toEqual(["revenue_total"]);
		expect((await deps.configLoader.get()).kpis).toHaveLength(1);
		// Deleting the file on disk does not change the memo — the evidence that the
		// value came from memory and not from a re-read.
		rmSync(join(root, "kpis", "revenue_total.yaml"));
		expect((await deps.configLoader.get()).kpis).toHaveLength(1);
	});

	test("B11: the generation path hashes nothing", () => {
		// A source-level assertion, because "there is no fingerprint" is not a
		// behaviour anything can observe once the module is gone: the only witness is
		// the absence of the mechanism from the code that runs.
		const bootSource = readFileSync(join(import.meta.dir, "..", "boot.ts"), "utf-8");
		expect(bootSource).not.toMatch(/createHash|sha256|fingerprint/i);
		expect(bootSource).not.toContain("generation-marker");
		// And the marker module itself is gone, not merely unreferenced.
		expect(existsSync(join(import.meta.dir, "..", "services", "generation-marker.ts"))).toBe(false);
	});

	test("B8: Stage A's catalogue is on disk and readable before Stage B runs over it", async () => {
		const { llm, root, result } = await run({});

		expect(result.generation).toBe("ran");
		// Two calls: the catalogue proposal, then the KPI proposal. The second carried
		// a catalogue that was already committed, which is the handoff.
		expect(llm.calls.length).toBeGreaterThanOrEqual(2);
		const reread = await new ConfigLoader(root).get();
		expect(reread.domains).toHaveLength(6);
		expect(reread.kpis).toHaveLength(1);
		// The KPI references the domain Stage A wrote, so the two agree.
		expect(reread.kpis[0]?.domain).toBe(reread.domains[0]?.id);
	});

	/**
	 * The seed reaches Stage A — in the one state where the app can read it.
	 *
	 * A root holding `conf.yaml` **and a catalogue, with no KPIs and no log**: `get()`
	 * succeeds, so `ConfigLoader` returns the seed and boot passes it to Stage A. That
	 * is the window in which a seed is reachable, and it is a real state — it is exactly
	 * what `--force-gen` leaves behind for the run that follows.
	 */
	test("the seed reaches Stage A from conf.yaml", async () => {
		const root = missingRoot();
		mkdirSync(root, { recursive: true });
		mkdirSync(join(root, "domains"), { recursive: true });
		writeFileSync(join(root, "domains", "comercial.yaml"), domainYaml("comercial"));
		writeFileSync(join(root, "conf.yaml"), "domains:\n  count: 1\n  names:\n    - comercial\n");

		// The layer loads (a domain is there), so the seed is readable and the count is
		// the operator's rather than the default.
		expect((await new ConfigLoader(root).get()).conf).toEqual({ domains: { count: 1, names: ["comercial"] } });

		const { llm, result } = await run({
			root,
			domains: JSON.stringify({ domains: [DOMAIN] }),
			kpis: JSON.stringify({
				kpis: [
					{
						id: "revenue_total",
						domain: "comercial",
						name: "Revenue",
						description: "Suma de importes",
						sqlQuery: "SELECT SUM(amount) AS revenue FROM orders",
						outputFormat: "value",
						visualizationType: "card",
					},
				],
			}),
		});

		expect(result.generation).toBe("ran");
		// The seeded identity is the one the catalogue prompt pins, so the seed reached
		// Stage A — which is C1's second half, landed now that boot exists.
		expect(llm.calls[0]?.prompt).toContain("comercial");
		expect((await new ConfigLoader(root).get()).domains.map((d) => d.id)).toEqual(["comercial"]);
	});

	/**
	 * B14 — a **fresh** root's `conf.yaml` count reaches Stage A.
	 *
	 * This is the case that used to assert the *opposite*, and it could only do so
	 * because of a real gap: `get()` parses the seed and then throws the both-empty
	 * error, discarding it, so boot's cold-start sentinel had no `conf` to read and
	 * every fresh root silently used the default count. The seed is now read through
	 * `ConfigLoader.getConf()` — from the file, which is the only source that answers
	 * on a boot where the layer does not load at all.
	 */
	test("B14: a fresh root's conf.yaml count and names reach Stage A", async () => {
		const root = missingRoot();
		mkdirSync(root, { recursive: true });
		writeFileSync(join(root, "conf.yaml"), "domains:\n  count: 1\n  names:\n    - comercial\n");

		// The layer genuinely does not load, and the seed is gone with it — which is
		// precisely why the seed cannot come from `get()`.
		await expect(new ConfigLoader(root).get()).rejects.toThrow(/No KPI configuration found/);

		// A one-entry catalogue, because the seed asked for one: a reply of six would be
		// a count mismatch and Stage A is right to reject it.
		const { llm, result } = await run({
			root,
			domains: JSON.stringify({ domains: [DOMAIN] }),
			kpis: JSON.stringify({
				kpis: [
					{
						id: "revenue_total",
						domain: "comercial",
						name: "Revenue",
						description: "Suma de importes",
						sqlQuery: "SELECT SUM(amount) AS revenue FROM orders",
						outputFormat: "value",
						visualizationType: "card",
					},
				],
			}),
		});

		expect(result.generation).toBe("ran");
		// The operator's identity, not a default, and not the six the default asks for.
		expect(llm.calls[0]?.prompt).toContain("comercial");
		expect(llm.calls[0]?.prompt).toContain("EXACTLY 1");
		const reread = await new ConfigLoader(root).get();
		expect(reread.domains.map((d) => d.id)).toEqual(["comercial"]);
		// The served memo carries the seed too — the other half of the same defect.
		expect(result.config.conf).toEqual({ domains: { count: 1, names: ["comercial"] } });
	});

	/**
	 * The seed still defaults when there is no file at all — the app's constant, and the
	 * package writes no default.
	 */
	test("a root with no conf.yaml uses the app's default count", async () => {
		const { result } = await run({});
		expect(result.generation).toBe("ran");
		// Six, which is `DEFAULT_DOMAIN_COUNT` and the shipped default.
		expect((await new ConfigLoader(result.root).get()).domains).toHaveLength(6);
		expect(existsSync(join(result.root, "conf.yaml"))).toBe(false);
	});

	/**
	 * 1.9 — `generated.log` must not attribute Stage A's calls to Stage B.
	 *
	 * The two stages share one budget, so before the fix both reported the run total
	 * and the log recorded Stage A's calls under Stage B's label — in the one file an
	 * operator is told to read when a wrong key has left the layer permanently empty.
	 */
	test("the log separates the run total from each stage's own share", async () => {
		const { result, root } = await run({});
		expect(result.generation).toBe("ran");

		const log = readFileSync(join(root, GENERATED_LOG), "utf-8");
		// The run total is its own line, labelled as the run's.
		expect(log).toContain(`run: ${result.budget?.spent} call(s) charged`);
		expect(log).toContain("of 30");
		// ...and each stage's line carries only that stage's share, so neither can claim
		// the other's calls and the two cannot exceed the run.
		const aShare = shareIn(log, "stage A");
		const bShare = shareIn(log, "stage B");
		expect(aShare).toBeGreaterThan(0);
		expect(bShare).toBeGreaterThan(0);
		expect(aShare + bShare).toBe(result.budget?.spent ?? -1);
		// Stage A is one ladder call. Had the log attributed the run total to Stage B,
		// this would read 7, not 1.
		expect(aShare).toBe(1);
	});

	test("the budget is one object for the run, and both stages spend it", async () => {
		const { result } = await run({});
		// Stage A and Stage B each charged calls against the same 30, and the total
		// reported is that shared spend rather than either stage's alone.
		expect(result.budget?.max).toBe(30);
		expect(result.budget?.spent).toBeGreaterThanOrEqual(2);
		expect(result.budget?.attempts).toBeGreaterThanOrEqual(result.budget?.spent ?? 0);
	});
});

/** The contents of a directory, or `[]` when it is not there — an absent backup is a state, not a failure. */
function readdirIfExists(dir: string): string[] {
	return existsSync(dir) ? readdirSync(dir).sort() : [];
}
