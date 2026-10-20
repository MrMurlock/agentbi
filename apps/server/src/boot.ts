/**
 * The boot order, once — now a **two-rung ladder**.
 *
 * The order is the whole content of this file:
 *
 * ```
 * 1. root    ← logged verbatim, before anything else
 * 2. guard   ← conf.yaml must exist and validate; NO directory is created first
 * 3. mkdir   ← the root exists from here on
 * 4. publish ← the data layer and loader this process serves
 * 5. budget  ← ONE CallBudget(30), shared by both rungs
 * 6. branch  ← --force-domain-gen: archive both dirs PRE-CLEAR, never read first;
 *              otherwise: read the layer, or triage
 * 7. rung 1  ← Stage A (the catalogue), iff cold start or cascade
 * 8. rung 2, check 1 ← populated layer, unforced → skip (serve)
 * 9. rung 2, check 2 ← empty layer beside a log → throw naming both recoveries
 * 10. rung 2, run    ← archive kpis/, Stage B, log written on success or throw
 * 11. serve  ← from the memo; nothing is read twice
 * ```
 *
 * **Rung 1 is the catalogue's fallback rung, not its owner.** On a fresh clone
 * the tracked, hand-authored `domains/` makes Stage A unnecessary: `get()`
 * succeeds and rung 1 skips. Only a root with neither a catalogue nor KPIs
 * generates, and an operator cascade (`--force-domain-gen`) explicitly asks for
 * it. Outside a cascade the catalogue is never deleted — the ordinary rung-2
 * path archives `kpis/` alone.
 *
 * **The conf guard comes before the directory.** `getConf()` reports `null` for
 * a missing file and needs no directory to exist, so a fresh clone that has not
 * authored `conf.yaml` fails the boot without leaving a layer root behind —
 * there is nothing to regenerate into, because there is no model to generate
 * with either. `conf.yaml` ships tracked (the whole layer is, since 73f6306),
 * so a fresh clone boots as-is; the guard's charge is now a missing/corrupted
 * file only, and that is where it is charged.
 *
 * **`deps` is required and nothing inside this function has a default.** A boot
 * that defaulted its own data layer or loader would construct a real one
 * whenever a caller forgot. The one default in the signature is the *registry*,
 * and it is defaulted because production wants the process-wide one and a test
 * wants its own: that is a substitution, not a construction.
 *
 * **There is no reload and no restart.** The write verbs replace the memo with
 * exactly what disk holds, so the serve at step 11 reads what the run committed.
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Config, type ConfDefinition, type ConfigLoader } from "config";
import {
	type CallBudget,
	createCallBudget,
	createSessionId,
	createZenClient,
	generateDomains,
	generateKPIs,
} from "kpi-generator";
import type { LLMClient } from "kpi-generator";
import type { DataLayer } from "./data-access";
import type { ResolvedPaths } from "./resolve-paths";
import { servicesModule, type ServiceRegistry } from "./services";

/** The one-bit trigger, checked at rung 2 only. Its *existence* is the flag; its contents are never read. */
export const GENERATED_LOG = "generated.log";

/**
 * The backup the cascade and the ordinary rung-2 run each take. A single fixed
 * name, overwritten each time, because the operator restores the **last attempt**
 * by hand and a pile of timestamped directories is a second thing to choose
 * between under pressure. The cost is that only one generation back is retained,
 * which is what "simple" means here and is stated rather than assumed.
 */
export const LAYER_BACKUP = "layer.bak";

/** The run's LLM ceiling. Rung 1 and rung 2 share this one object. */
const MAX_CALLS = 30;

/**
 * What boot needs from the outside. Required, so nothing here is constructed
 * implicitly.
 *
 * The model id arrives in `createLlm`'s parameter rather than in the factory's
 * closure: boot reads it from `conf.yaml`'s `llm.kpiGenerator` — the schema
 * guarantees it is present and its provider is "zen" — and hands it down, so the
 * caller's factory stays a decision about *transport*, not *model*.
 */
export interface BootDeps {
	/** The data layer, opened with the resolved database path. */
	dataLayer: DataLayer;
	/** The loader for the resolved root. Boot does not construct it. */
	configLoader: ConfigLoader;
	/**
	 * Builds a stage's LLM client. Called **only** when a stage will run, so a
	 * boot that skips constructs no client and reads no key — which is why this
	 * is a function rather than a client.
	 *
	 * Typed as the `LLMClient` **interface**, not as any concrete class: boot
	 * needs a client, and the provider is `realDeps`' business.
	 */
	createLlm: (model: string) => LLMClient;
}

export interface BootOptions {
	/** Paths, already resolved. Boot does no environment reading of its own. */
	paths: ResolvedPaths;
	/** `--force-kpi-gen`: back up + clear `kpis/` and re-run Stage B, whatever populated the layer. */
	forceKpiGen?: boolean;
	/**
	 * `--force-domain-gen`: the **cascade**. Both directories are archived
	 * PRE-CLEAR and the whole layer is regenerated — Stage A on the cleared
	 * state, then Stage B unconditionally. The layer is never read first.
	 */
	forceDomainGen?: boolean;
}

export interface BootResult {
	/** The instances, published and shared. The generator used these same objects. */
	registry: ServiceRegistry;
	/** The layer the process will serve — from the memo, not a second disk read. */
	config: Config;
	/** The absolute root, as logged. */
	root: string;
	/** Whether the catalogue was generated this run, or served from disk. */
	stageA: "skipped" | "ran";
	/**
	 * Whether KPIs were generated, or served because the layer was already
	 * populated. **`"failed"` cannot be observed**: a failed Stage B throws out
	 * of boot before any result is built.
	 */
	stageB: "skipped-populated" | "ran";
	/**
	 * The backup taken, when one was: the cascade's pre-clear archive, or the
	 * ordinary rung-2 run's `kpis/` archive. Named in the boot log on every run
	 * that takes one.
	 */
	backupPath: string | null;
	/** Charged and attempted calls for the run, or null when nothing was generated. */
	budget: { max: number; spent: number; attempts: number } | null;
}

/**
 * The cold-start sentinel: the **inner** message, not the wrapper.
 *
 * `get()` wraps every cause in `Failed to load KPI configuration: …`, so the
 * wrapper matches all nine-odd failure causes and identifies nothing. The
 * both-empty text is the one that says "nothing has been generated here yet" —
 * and it is what the triage keys on, so it is named once here rather than
 * inlined at the call site.
 */
const COLD_START = "No KPI configuration found";

/**
 * Read the layer, and decide what a failure means.
 *
 * **The both-empty throw is the cold-start signal; every other throw fails the
 * boot, naming the cause.** This is not tidiness. A non-both-empty throw that
 * fell through to cold start would reach `writeDomains` with `kpis: []` seeded
 * over a root that *does* hold KPIs, and the memo would under-report the layer
 * for the life of the process — with no later read able to correct it, because
 * there is no reload.
 *
 * The match is deliberately narrow. `get()` throws for at least nine causes and
 * leaves `memo === null` for all of them, so a null memo implies nothing; only
 * this one string means "nothing has been generated here yet".
 */
async function readLayerOrTriage(configLoader: ConfigLoader, root: string): Promise<Config> {
	try {
		return await configLoader.get();
	} catch (error) {
		if (error instanceof Error && error.message.includes(COLD_START)) {
			return { conf: null, domains: [], kpis: [] };
		}
		throw new Error(
			`The metric layer at '${root}' could not be read, and this is not an empty layer: the root exists ` +
				"and holds content the reader rejected, so generating over it would replace a layer that is there. " +
				"Fix the file the cause names, point CONFIG_ROOT elsewhere, or pass --force-domain-gen to replace " +
				"the layer anyway under operator consent. " +
				`Cause: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/**
 * The backup a run takes: the fixed name, cleared, and the given live
 * directories moved into it only when they exist.
 *
 * The backup is unconditional on every path that clears, which is the
 * correction an earlier boot lacked: a clearing step that can destroy the layer
 * irrecoverably is not a step anyone has consented to. What differs between the
 * two callers is **width**: the cascade replays the whole layer and archives
 * both directories, while the ordinary rung-2 run touches only `kpis/` — a
 * hand-authored catalogue is never archived-and-removed by a path the operator
 * did not ask for.
 */
function backUpInto(root: string, dirs: readonly ("domains" | "kpis")[]): string {
	const backup = join(root, LAYER_BACKUP);
	// A stale backup from an earlier run is replaced, not merged: the operator
	// wants the *last* attempt, and a merge would accumulate layers. The cost is
	// that only one generation back is retained, which is what "simple" means here.
	rmSync(backup, { recursive: true, force: true });
	mkdirSync(backup, { recursive: true });
	for (const dir of dirs) {
		const live = join(root, dir);
		if (existsSync(live)) {
			renameSync(live, join(backup, dir));
		}
	}
	return resolve(backup);
}

/** The cascade's pre-clear archive: both directories, while they still hold the layer being replaced. */
function backUpAndClearBoth(root: string): string {
	return backUpInto(root, ["domains", "kpis"]);
}

/** The ordinary rung-2 archive: only `kpis/` — the catalogue is never deleted outside a cascade. */
function backUpAndClearKpis(root: string): string {
	return backUpInto(root, ["kpis"]);
}

/**
 * The seed, through the conf the guard has already validated.
 *
 * The blank-default fallback is gone on purpose: `llm` and the seed are on the
 * same file now, so a boot with no `conf.yaml` throws at the guard instead of
 * guessing a count. The app still never opens the file itself.
 */
function seedFrom(conf: ConfDefinition): { count: number; names?: readonly string[] } {
	return { count: conf.domains.count, names: conf.domains.names };
}

/**
 * The loose YAML files sitting DIRECTLY in a directory — the stale-layout
 * guard's clause (b) evidence. A listing here names the layer-root case only:
 * the correct layout's derived root holds `domains/`, `kpis/` and the log, and
 * the config folder's own conf.yaml is read by NAME, never by a listing
 * (packages/config's reader discipline), so neither conf location is a loose
 * yaml a correct layout exhibits.
 */
function looseYamlFiles(dir: string): string[] {
	if (!existsSync(dir)) {
		return [];
	}
	return readdirSync(dir)
		.filter((name) => name.endsWith(".yaml") || name.endsWith(".yml"))
		.sort();
}

/**
 * The failure record a generation throw leaves: the log is written even on a
 * throw, which is the accepted cost of a one-bit trigger. A wrong key becomes
 * *permanent* — the next boot reads the log as "a run happened here" and refuses
 * to serve or regenerate the empty layer silently, naming both recoveries.
 */
function writeGenerationFailureRecord(logPath: string, started: string, error: unknown): void {
	const message = error instanceof Error ? error.message : String(error);
	console.error(`Generation failed: ${message}`);
	try {
		writeFileSync(logPath, `generation failed at ${started}: ${message}\n`);
	} catch (writeError) {
		// A flag write that fails must never fail the run. Nothing was recorded, so
		// the next boot will try again — and saying so is the whole message.
		console.warn(
			`Generation failed (${message}) and the flag could not be written ` +
				`(${writeError instanceof Error ? writeError.message : String(writeError)}), so the next boot ` +
				"will try again rather than skip.",
		);
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** What a stage hands the log: its summary and its own share of the shared budget. */
interface StageRun {
	summary: string;
	llmCalls: number;
}

/**
 * Rung 1: Stage A, the catalogue proposal, validate-commit cycle and all.
 *
 * A short catalogue is a hard failure, and the one that matters most: it is the
 * precondition every later step needs, and committing nothing leaves the log
 * record an emptiness the rung-2 check would otherwise report without a cause.
 * The failure record is written here, and the throw propagates — boot names the
 * recoveries around it.
 */
async function runStageA(
	deps: BootDeps,
	root: string,
	seed: { count: number; names?: readonly string[] },
	model: string,
	budget: CallBudget,
): Promise<StageRun> {
	const started = new Date().toISOString();
	try {
		const stageA = await generateDomains({
			data: deps.dataLayer,
			configLoader: deps.configLoader,
			llm: deps.createLlm(model),
			count: seed.count,
			names: seed.names,
			budget,
		});
		if (stageA.written.length === 0) {
			throw new Error(`Stage A committed no domain catalogue: ${stageA.summary}`);
		}
		console.error(`Domain catalogue committed: ${stageA.written.join(", ")}`);
		return { summary: stageA.summary, llmCalls: stageA.llmCalls };
	} catch (error) {
		writeGenerationFailureRecord(join(root, GENERATED_LOG), started, error);
		throw error;
	}
}

/** The outcome rung 2 reports upward: `"failed"` carries the cause for boot's named throw. */
type StageBOutcome =
	| { outcome: "ran" }
	| { outcome: "failed"; cause: string };

/**
 * Rung 2: Stage B, the KPI generation, **and both stages' log lifecycle**.
 *
 * The log is written here rather than the two stages writing halves, because it
 * is one record of one run: the run total, each stage's own share of the shared
 * budget, and — on a throw — the failure, which the next boot reads as "a run
 * happened here" without buying the loop back.
 *
 * The run total is labelled as the run total, and each stage's `llmCalls` share
 * of it. Stage A's entry appears only when Stage A actually ran this run: a
 * Stage-B-only run (populated catalogue) charges Stage A nothing, and a log line
 * claiming otherwise would misattribute spend in the one file an operator is
 * told to read.
 */
async function runStageB(
	deps: BootDeps,
	root: string,
	model: string,
	budget: CallBudget,
	stageA: StageRun | null,
): Promise<StageBOutcome> {
	const logPath = join(root, GENERATED_LOG);
	const started = new Date().toISOString();
	try {
		const stageB = await generateKPIs({
			data: deps.dataLayer,
			configLoader: deps.configLoader,
			llm: deps.createLlm(model),
			budget,
		});
		console.error(stageB.summary);
		for (const skip of stageB.skipped) {
			console.warn(`  skipped ${skip.id ?? "(no id)"} [${skip.kind}]: ${skip.reason}`);
		}

		const lines = [
			`generated at ${started}`,
			`run: ${budget.spent} call(s) charged, ${budget.attempts} attempted, of ${budget.max}`,
		];
		if (stageA !== null) {
			lines.push(`stage A: ${stageA.summary} (this stage: ${stageA.llmCalls} charged)`);
		}
		lines.push(`stage B: ${stageB.summary} (this stage: ${stageB.llmCalls} charged)`, "");
		writeFileSync(logPath, lines.join("\n"));
		return { outcome: "ran" };
	} catch (error) {
		writeGenerationFailureRecord(logPath, started, error);
		return { outcome: "failed", cause: errorMessage(error) };
	}
}

/**
 * Boot the process: guard, publish, and run the two rungs.
 *
 * `registry` defaults to the **process-wide** one, so every production call
 * site shares a single instance — the requirement, satisfied by module caching
 * rather than by a convention. A test passes its own and needs no reset: a
 * fresh registry is a fresh registry.
 */
export async function boot(
	deps: BootDeps,
	options: BootOptions,
	registry: ServiceRegistry = servicesModule,
): Promise<BootResult> {
	const root = resolve(options.paths.root);
	const confRoot = resolve(options.paths.confRoot);
	// Step 1. The first line names the absolute resolved root. One line,
	// observability — a mistyped `CONFIG_ROOT` gets a fresh layer, and this is
	// how that is noticed.
	console.error(`Metric layer root: ${root}`);

	// Step 2 — the guard, BEFORE the directory is created. `getConf()` reads the
	// file in the CONFIG FOLDER (confRoot — CONFIG_ROOT's own meaning since the
	// config-folder card) by name and reports null for a missing one, so a fresh
	// clone with no `conf.yaml` throws here and no layer root is ever created. An
	// invalid file throws from the read, and the wrap names the LOCATION it was
	// found at — the confRoot, not the layer root.
	let conf: ConfDefinition | null;
	try {
		conf = deps.configLoader.getConf();
	} catch (error) {
		throw new Error(`conf.yaml at '${confRoot}' is invalid: ${errorMessage(error)}`);
	}
	if (conf === null) {
		throw new Error(
			`conf.yaml is missing at '${confRoot}' — author it with the required llm: section ` +
				"(orchestrator, subagents, kpiGenerator, reportWriter) before the first boot; see docs/CONTEXT.md.",
		);
	}

	// Step 2b — the stale-layout migration guard, also BEFORE the directory step.
	// CONFIG_ROOT now names the CONFIG FOLDER and the layer is DERIVED at
	// `confRoot/kpis`, so the pre-slice-1 layout (conf.yaml + domains/ + kpis/
	// directly inside the config folder) reads as a populated wrongly-rooted
	// layer — and proceeding would cold-start-generate a FULL layer beside the
	// ignored real one. The guard fires on two collision-free clauses, named; a
	// fresh install (derived root absent, no stray domains/ in the folder) trips
	// neither. Deliberately NO "empty" conjunct: in that stale layout the derived
	// root IS the old kpis/ directory — one path, two roles — so emptiness can
	// never be load-bearing here.
	const staleLayout = [
		existsSync(join(confRoot, "domains"))
			? `a domains/ directory sits directly inside the config folder '${confRoot}'`
			: null,
		looseYamlFiles(root).length > 0
			? `loose YAML files sit directly inside the derived layer root '${root}'`
			: null,
	].filter((clause): clause is string => clause !== null);
	if (staleLayout.length > 0) {
		throw new Error(
			`A pre-slice-1 metric-layer layout was found: ${staleLayout.join("; ")}. ` +
				`Migrate by hand: the layer (domains/ + kpis/ + generated.log) belongs INSIDE '${root}' ` +
				"and conf.yaml belongs inside the config folder as written — " +
				"see docs/stories/config-folder-root-and-agent-assets.md, slice 1.",
		);
	}
	const seed = seedFrom(conf);
	const generatorModel = conf.llm.kpiGenerator.model;

	// Step 3. Created if absent, which is the whole policy: no window analysis,
	// no expected-id check, no refusal. A root that does not exist yet is a root
	// nobody has generated into.
	mkdirSync(root, { recursive: true });

	// Step 4. **The data layer is constructed by the caller, not here** — `deps`
	// are required and have no defaults, so a boot that forgot one cannot fall
	// back to opening a real database. What boot does is publish both, and hand
	// the *same* objects to the generator below, which is what makes the serve
	// an identity claim.
	registry.publish({ dataLayer: deps.dataLayer, configLoader: deps.configLoader });

	// Step 5 — ONE budget, both rungs. Rung 1's worst case is 3 calls (one per
	// ladder round at two retries); rung 2's is 9 domains × 3 rounds = 27, so the
	// shared 30 is the only thing that makes `domains.count ≤ 9` safe.
	const budget = createCallBudget(MAX_CALLS);

	// Step 6. The cascade never reads the layer first: the operator has already
	// decided what is being replaced, and the archive is taken while the layer
	// still exists to be taken from.
	const cascade = options.forceDomainGen === true;
	let cascadeBackupPath: string | null = null;
	if (cascade) {
		console.warn(
			`WARNING: --force-domain-gen replaces the whole layer at operator request: ` +
				"the layer is not read first, and a new catalogue is generated on the cleared state.",
		);
		cascadeBackupPath = backUpAndClearBoth(root);
		console.error(`Layer backed up to ${cascadeBackupPath} — restore by hand if this run does not finish.`,);
	}
	const layer = cascade ? null : await readLayerOrTriage(deps.configLoader, root);
	const coldStart = !cascade && layer !== null && layer.domains.length === 0;

	// Step 7 — rung 1. A tracked catalogue on a fresh clone makes `get()` succeed,
	// so this skips and the admin-authored path is taken: the catalogue that ships
	// in git is the layer's catalogue unless the operator asks otherwise.
	let stageARun: StageRun | null = null;
	let stageA: "skipped" | "ran" = "skipped";
	if (cascade || coldStart) {
		try {
			stageARun = await runStageA(deps, root, seed, generatorModel, budget);
		} catch (error) {
			// The recovery line is honest about width: on the ordinary cold start no
			// backup exists yet (the rung-2 archive happens at step 10), so the only
			// recovery is the cause itself — rung 1 re-arms on the next cold-start
			// boot. A cascade's pre-clear archive is the one case where restoring by
			// hand is possible, and the message names it only then.
			const recovery =
				cascadeBackupPath !== null
					? `The cascade archived the former layer at '${cascadeBackupPath}' — restore by hand if that ` +
						"layer is the one you want. Recover with --force-domain-gen only if you want the whole layer " +
						"regenerated."
					: "No backup was taken and the layer is unchanged, so fix the cause and reboot: rung 1 re-arms on " +
						"a cold start, and --force-domain-gen regenerates the whole layer only if you say so.";
			throw new Error(
				`Stage A failed, so the boot stops here: ${errorMessage(error)}. ${recovery} ` +
					`Record: ${join(root, GENERATED_LOG)}.`,
				{ cause: error },
			);
		}
		stageA = "ran";
		// Re-read from the refreshed memo, so the serve and the checks below see
		// exactly what Stage A committed.
		await deps.configLoader.get();
	}

	// Steps 8–10 — rung 2, over the (possibly just-committed, possibly cleared) memo.
	const current = cascade || coldStart ? await deps.configLoader.get() : (layer as Config);

	// Check 1: a populated layer serves as-is. The catalogue the cascade just
	// generated cannot trip this — a cleared root holds no KPIs — so it is the
	// unforced, non-cascade steady state and nothing else.
	if (current.kpis.length > 0 && options.forceKpiGen !== true && !cascade) {
		console.error(
			`Serving ${current.kpis.length} KPI(s) across ${current.domains.length} domain(s); generation skipped.`,
		);
		return { registry, config: current, root, stageA, stageB: "skipped-populated", backupPath: null, budget: null };
	}

	// Check 2 — the HARD FAIL. A run happened and saved nothing: regenerating
	// unchanged would loop, and serving silently would under-report the layer for
	// the life of the process. Both recoveries are named, and the failed run's
	// record — written on the throw — is where the cause is read.
	if (
		current.kpis.length === 0 &&
		options.forceKpiGen !== true &&
		!cascade &&
		existsSync(join(root, GENERATED_LOG))
	) {
		throw new Error(
			`${GENERATED_LOG} is present but the layer holds no KPIs, so the generation it recorded committed ` +
				"nothing. Re-running generation unchanged would loop. Recover by fixing the cause and passing " +
				"--force-kpi-gen (clears only kpis/), or remove generated.log AFTER fixing the cause — removal " +
				"re-arms Stage B on every boot until a run succeeds. The failed run's record is in the log.",
		);
	}

	// Step 10 — the run itself. The cascade reuses the pre-clear archive; an
	// ordinary run archives `kpis/` alone, and never the catalogue.
	const backupPath = cascade && cascadeBackupPath !== null ? cascadeBackupPath : backUpAndClearKpis(root);
	if (!cascade) {
		console.error(`Layer backed up to ${backupPath} — restore by hand if this run does not finish.`,);
	}

	const stageB = await runStageB(deps, root, generatorModel, budget, stageARun);
	console.error(`LLM calls: ${budget.spent} charged, ${budget.attempts} attempted, of ${budget.max}.`);

	// **On failure: the boot fails.** Serving the memo would be worse than useless
	// on a root that loaded — a catalogue with no KPIs, or whatever the removed
	// `kpis/` described; neither is a layer on disk. The explicit posture: a
	// failed Stage B throws out of boot before any result exists, which is why
	// `"failed"` is not an observable `stageB` value.
	if (stageB.outcome === "failed") {
		throw new Error(
			`Stage B failed, so the boot stops here: ${stageB.cause}. Recover with --force-kpi-gen (clears only ` +
				`kpis/) or --force-domain-gen. The previous kpis/ are at '${backupPath}' — restore by hand. ` +
				`Record: ${join(root, GENERATED_LOG)}.`,
		);
	}

	// Step 11 — from the memo, which both write verbs refreshed while the run was
	// under way, so this is what the run committed, with no reload and nothing to
	// reconcile.
	return {
		registry,
		config: await deps.configLoader.get(),
		root,
		stageA,
		stageB: "ran",
		backupPath,
		budget: { max: budget.max, spent: budget.spent, attempts: budget.attempts },
	};
}

/**
 * The real dependencies, assembled from a resolved path set. Used only by `main.ts`.
 *
 * The loader is a **parameter**, not a construction: `main.ts` owns the one
 * `new ConfigLoader` site (G3's occurrence count) — the conf must be read there
 * before the data layer opens — and hands the instance in, so `boot` re-reads
 * through the same loader its caller already served from. Any second
 * construction attempt anywhere else in `src/` goes G3-red, by design.
 */
export function realDeps(paths: ResolvedPaths, dataLayer: DataLayer, configLoader: ConfigLoader): BootDeps {
	return {
		dataLayer,
		configLoader,
		createLlm: (model: string) => createZenClient({ sessionId: createSessionId(), model }),
	};
}
