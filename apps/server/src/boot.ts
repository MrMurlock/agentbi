/**
 * The boot order, once.
 *
 * Seven steps, in this order, and the order is the whole content of this file:
 *
 * ```
 * 1. root    ← CONFIG_ROOT env, else the default; created if absent
 * 2. the data-integration instance               built by the caller; published here
 * 3. new ConfigLoader(root)                      built by the caller; published here
 * 4. get()  → the layer into memory, memo populated
 * 5. kpis.length > 0      → skip generation, go to 7
 * 6. kpis.length === 0
 *      generated.log exists → skip generation, go to 7          ← the no-loop case
 *      absent              → back up domains/ + kpis/; clear both
 *                           → Stage A (writeDomains) → Stage B
 *                           → write generated.log, success or throw
 * 7. serve. config + data-integration are the SAME objects the generator used
 * ```
 *
 * **Boot does not import.** The seven steps do not include it, and the operational
 * import belongs to `db:ops:import`, which is a separate process with its own two
 * positional arguments. An import failure is that CLI's and propagates out of it;
 * it is not something this order has to survive.
 *
 * **`deps` is required and nothing inside this function has a default.** A boot that
 * defaulted its own data layer or loader would construct a real one whenever a
 * caller forgot — precisely the mistake that makes a test open DuckDB and heartbeat
 * ChromaDB. The one default in the signature is the *registry*, and it is defaulted
 * because production wants the process-wide one and a test wants its own: that is a
 * substitution, not a construction.
 *
 * **Step 2 is "the instance is published", not "the instance is opened".** `deps` is
 * required and has no defaults, so boot cannot open a data layer itself without
 * inventing a factory dependency — and inventing one would let a caller that forgot
 * `dataLayer` silently get a real database. `main.ts` therefore opens it and hands it
 * in. **The consequence, stated rather than hidden: the root line is not the process's
 * first output**, and a data layer that cannot be opened (ChromaDB down, under
 * `strictEngines`) fails *before* the root is created or logged. Boot order is not
 * moved to fix that — it would mean a two-phase boot and a registry populated twice —
 * so the ordering is recorded here and the failure is loud either way.
 *
 * **There is no reload and no restart.** `ConfigLoader.write()` and `writeDomains()`
 * both assign `this.memo` on every exit, so the read at step 7 returns what the run
 * committed. The generator writes only through the loader — `packages/kpi-generator`'s
 * `surface.test.ts` is what holds that — so there is no second writer to reconcile.
 */

import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConfigLoader, type Config, type ConfDefinition } from "config";
import { createCallBudget, createSessionId, createZenClient, generateDomains, generateKPIs } from "kpi-generator";
import type { LLMClient } from "kpi-generator";
import type { DataLayer } from "./data-access";
import type { ResolvedPaths } from "./resolve-paths";
import { servicesModule, type ServiceRegistry } from "./services";

/** The one-bit trigger. Its *existence* is the flag; its contents are never read. */
export const GENERATED_LOG = "generated.log";

/**
 * The backup a forced run takes. A single fixed name, overwritten each time,
 * because the operator restores the **last attempt** by hand and a pile of
 * timestamped directories is a second thing to choose between under pressure. The
 * cost is that only one generation back is retained, which is what "simple" means
 * here and is stated rather than assumed.
 */
export const LAYER_BACKUP = "layer.bak";

/** The seed `conf.yaml` does not supply. An app constant: the package writes no default. */
const DEFAULT_DOMAIN_COUNT = 6;

/** The run's LLM ceiling. Stage A and Stage B share this one object. */
const MAX_CALLS = 30;

/** What boot needs from the outside. Required, so nothing here is constructed implicitly. */
export interface BootDeps {
	/** The data layer, opened with the resolved database path. */
	dataLayer: DataLayer;
	/** The loader for the resolved root. Boot does not construct it. */
	configLoader: ConfigLoader;
	/**
	 * Builds the run's LLM client. Called **only** when generation will run, so a
	 * boot that skips constructs no client and reads no key — which is why this is a
	 * function rather than a client.
	 *
	 * Typed as the `LLMClient` **interface**, not as the Zen client: boot needs a
	 * client, and the provider is `realDeps`' business. Typing it as the concrete
	 * class would make every call site pass a Zen client and would make this file
	 * name a provider it has no business choosing.
	 */
	createLlm: () => LLMClient;
}

export interface BootOptions {
	/** Paths, already resolved. Boot does no environment reading of its own. */
	paths: ResolvedPaths;
	/** `--force-gen`: clear both directories and regenerate, whatever the flag says. */
	forceGen?: boolean;
}

export type BootGeneration = "skipped-populated" | "skipped-logged" | "ran" | "failed";

export interface BootResult {
	/** The instances, published and shared. The generator used these same objects. */
	registry: ServiceRegistry;
	/** The layer the process will serve — from the memo, not a second disk read. */
	config: Config;
	/** The absolute root, as logged. */
	root: string;
	/** What the generation branch decided. */
	generation: BootGeneration;
	/** The backup taken, when one was. Named in the boot log on every forced run. */
	backupPath: string | null;
	/** Charged and attempted calls for the run, or null when nothing was generated. */
	budget: { max: number; spent: number; attempts: number } | null;
}

/**
 * The cold-start sentinel: the **inner** message, not the wrapper.
 *
 * `get()` wraps every cause in `Failed to load KPI configuration: …`, so the wrapper
 * matches all nine-odd failure causes and identifies nothing. The both-empty text is
 * the one that says "nothing has been generated here yet" — and it is what the
 * triage keys on, so it is named once here rather than inlined at the call site.
 */
const COLD_START = "No KPI configuration found";

/**
 * Read the layer, and decide what a failure means.
 *
 * **The both-empty throw is the cold-start signal; every other throw fails the boot,
 * naming the cause.** This is not tidiness. A non-both-empty throw that fell through
 * to cold start would reach `writeDomains` with `kpis: []` seeded over a root that
 * *does* hold KPIs, and the memo would under-report the layer for the life of the
 * process — with no later read able to correct it, because there is no reload.
 *
 * The match is deliberately narrow. `get()` throws for at least nine causes and
 * leaves `memo === null` for all of them, so a null memo implies nothing; only this
 * one string means "nothing has been generated here yet".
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
				"Fix the file the cause names, or point CONFIG_ROOT elsewhere. " +
				`Cause: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/**
 * Move both directories aside, together, and report where they went.
 *
 * **The backup is unconditional, and that is the correction.** This used to fire only
 * under `--force-gen`, so the *ordinary* path — which also clears, because a root with
 * a catalogue and no KPIs takes step 6 on every boot — deleted both directories with
 * no way back. The ordinary path is not a soft `--force-gen`: it is the path every
 * first run and every crashed-run recovery takes, and a clearing step that can
 * destroy the layer irrecoverably is not a step anyone would consent to.
 *
 * **Both directories, always.** Clearing only `kpis/` would leave a catalogue that no
 * KPI references and a KPI file whose domain was removed — a layer the reader rejects
 * for cross-file consistency, i.e. an unusable one produced by a recovery step.
 */
function backUpAndClear(root: string): string {
	const backup = join(root, LAYER_BACKUP);
	// A stale backup from an earlier run is replaced, not merged: the operator wants
	// the *last* attempt, and a merge would accumulate layers. The cost is that only
	// one generation back is retained, which is what "simple" means here.
	rmSync(backup, { recursive: true, force: true });
	mkdirSync(backup, { recursive: true });
	for (const dir of ["domains", "kpis"]) {
		const live = join(root, dir);
		if (existsSync(live)) {
			renameSync(live, join(backup, dir));
		}
	}
	return resolve(backup);
}

/**
 * The seed, through `ConfigLoader.getConf()` and defaulted **here** — an app constant.
 *
 * `getConf()` and not `get().conf`, because the boot that needs the seed is the one
 * where the layer does not load: `get()` parses the seed and then throws the
 * both-empty error, discarding it. Reading the file is what makes an operator's
 * `count` honoured on the one boot that creates the layer. The app still never opens
 * `conf.yaml` itself.
 */
function seedFrom(conf: ConfDefinition | null): { count: number; names?: string[] } {
	return { count: conf?.domains.count ?? DEFAULT_DOMAIN_COUNT, names: conf?.domains.names };
}

/**
 * Run the two stages, and write the flag whatever happens.
 *
 * **The log is written on a throw as well as on success**, which is the accepted cost
 * of a one-bit trigger: a wrong `OPENCODE_API_KEY` becomes *permanent* until the
 * operator deletes the file or passes `--force-gen`. The alternative — not writing on
 * a throw — reintroduces the loop this design exists to close, charging a
 * misconfigured run on every boot indefinitely.
 */
async function generateLayer(
	deps: BootDeps,
	root: string,
	seed: { count: number; names?: string[] },
	budget: ReturnType<typeof createCallBudget>,
): Promise<{ outcome: BootGeneration; written: string[]; cause?: string }> {
	const logPath = join(root, GENERATED_LOG);
	const started = new Date().toISOString();
	try {
		const stageA = await generateDomains({
			data: deps.dataLayer,
			configLoader: deps.configLoader,
			llm: deps.createLlm(),
			count: seed.count,
			names: seed.names,
			budget,
		});
		if (stageA.written.length === 0) {
			// A short catalogue is a hard failure, and the one that matters most: it is
			// the precondition every later step needs, and committing nothing leaves the
			// log to record an emptiness nothing will repair.
			throw new Error(`Stage A committed no domain catalogue: ${stageA.summary}`);
		}
		console.log(`Domain catalogue committed: ${stageA.written.join(", ")}`);

		// Stage B runs over **exactly** what Stage A wrote: `writeDomains` refreshed
		// the memo, and `generateKPIs` reads the catalogue through the same loader, so
		// there is no reload and nothing to pass between the two stages but the loader.
		const stageB = await generateKPIs({
			data: deps.dataLayer,
			configLoader: deps.configLoader,
			llm: deps.createLlm(),
			budget,
		});
		console.log(stageB.summary);
		for (const skip of stageB.skipped) {
			console.warn(`  skipped ${skip.id ?? "(no id)"} [${skip.kind}]: ${skip.reason}`);
		}

		// **The run total is labelled as the run total.** Each stage's own
		// `llmCalls`/`llmAttempts` is a per-stage share, so putting the shared total on
		// Stage B's line would attribute Stage A's calls to Stage B — in the one file an
		// operator is told to read when a wrong key has left the layer permanently empty.
		writeFileSync(
			logPath,
			[
				`generated at ${started}`,
				`run: ${budget.spent} call(s) charged, ${budget.attempts} attempted, of ${budget.max}`,
				`stage A: ${stageA.summary} (this stage: ${stageA.llmCalls} charged)`,
				`stage B: ${stageB.summary} (this stage: ${stageB.llmCalls} charged)`,
				"",
			].join("\n"),
		);
		return { outcome: "ran", written: stageA.written };
	} catch (error) {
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
		// The cause travels with the outcome, so the boot failure can **name** it rather
		// than only pointing at the log. An operator reading a stack trace should not have
		// to open a second file to learn why their layer is empty.
		return { outcome: "failed", written: [], cause: message };
	}
}

/**
 * Boot the process: resolve, open, read, maybe generate, and publish.
 *
 * `registry` defaults to the **process-wide** one, so every production call site
 * shares a single instance — the requirement, satisfied by module caching rather
 * than by a convention. A test passes its own and needs no reset: a fresh registry
 * is a fresh registry.
 */
export async function boot(
	deps: BootDeps,
	options: BootOptions,
	registry: ServiceRegistry = servicesModule,
): Promise<BootResult> {
	const root = resolve(options.paths.root);
	// The first line names the absolute resolved root. One line, observability — a
	// mistyped `CONFIG_ROOT` gets a fresh layer, and this is how that is noticed.
	console.log(`Metric layer root: ${root}`);

	// Step 1. Created if absent, which is the whole policy: no window analysis, no
	// expected-id check, no refusal. A root that does not exist is a root nobody has
	// generated into yet.
	mkdirSync(root, { recursive: true });

	// Steps 2 and 3. **The data layer is constructed by the caller, not here** — `deps`
	// are required and have no defaults, so a boot that forgot one cannot fall back to
	// opening a real database. What boot does is publish both, and hand the *same*
	// objects to the generator below, which is what makes step 7 an identity claim.
	registry.publish({ dataLayer: deps.dataLayer, configLoader: deps.configLoader });

	// Step 4, and the triage.
	const layer = await readLayerOrTriage(deps.configLoader, root);
	const forced = options.forceGen === true;

	if (layer.kpis.length > 0 && !forced) {
		console.log(`Serving ${layer.kpis.length} KPI(s) across ${layer.domains.length} domain(s); generation skipped.`);
		return { registry, config: layer, root, generation: "skipped-populated", backupPath: null, budget: null };
	}

	if (!forced && existsSync(join(root, GENERATED_LOG))) {
		// The no-loop case, and the reason manual regeneration is **two** deletions:
		// step 5 short-circuits on a populated layer, so removing the log alone does
		// nothing at all.
		//
		// The log is written on a *throw* as well as on success, so its presence does not
		// say a layer was produced — it says a run *happened*. An empty layer beside it is
		// the signature of a run that failed, and this is the one boot that would
		// otherwise serve an empty metric layer with no error at all: the under-report
		// hazard this whole design exists to prevent, reached through the trigger rather
		// than through the memo. The trigger rule is unchanged — generate iff the layer is
		// empty **and** the log is absent — so the fix is this line and nothing else.
		console.log(
			`WARNING: ${GENERATED_LOG} is present but the layer holds no KPIs, so the generation it records ` +
				"did not complete. Nothing is being generated, because the log's existence is the trigger — but an " +
				"empty metric layer is being served. Recover with `--force-gen`, or restore the previous layer from " +
				"the layer.bak beside it.",
		);
		return { registry, config: layer, root, generation: "skipped-logged", backupPath: null, budget: null };
	}

	// Step 6. The seed is read through `getConf()` — from the file, not the layer —
	// so a fresh root's `conf.yaml` is honoured on the one boot that creates the layer.
	const seed = seedFrom(deps.configLoader.getConf());
	const backupPath = backUpAndClear(root);
	console.log(`Layer backed up to ${backupPath} — restore by hand if this run does not finish.`);

	const budget = createCallBudget(MAX_CALLS);
	const { outcome, cause } = await generateLayer(deps, root, seed, budget);
	console.log(`LLM calls: ${budget.spent} charged, ${budget.attempts} attempted, of ${budget.max}.`);

	// **Step 7 on failure: the boot fails.** Serving the memo would be worse than
	// useless on a root that *loaded* — a catalogue with no KPIs, which is exactly what
	// a crashed run or a `--force-gen` leaves. That memo still describes the directories
	// step 6 just removed, so the process would serve a layer that is not on disk. And a
	// fresh `get()` on a cleared root throws the both-empty error, so the only other
	// candidate is an empty layer. Both are the under-report hazard *The `get()` triage*
	// exists to prevent, reached from the other side. Failing loudly is the posture this
	// design already takes everywhere else, and `--force-gen` is a reliable recovery.
	if (outcome === "failed") {
		throw new Error(
			`Generation failed, so the boot stops here: ${cause ?? "no cause was reported"}. The layer directories ` +
				`were cleared before the run, and the previous layer is at '${backupPath}' — restore it by hand, or ` +
				`pass --force-gen to regenerate. The full run record is at ${join(root, GENERATED_LOG)}.`,
		);
	}

	// Step 7 on success: from the memo, which both write verbs refreshed — so this is
	// what the run committed, with no reload and nothing to reconcile.
	const served = await deps.configLoader.get().catch(() => layer);
	return {
		registry,
		config: served,
		root,
		generation: outcome,
		backupPath,
		budget: { max: budget.max, spent: budget.spent, attempts: budget.attempts },
	};
}

/** The real dependencies, assembled from a resolved path set. Used only by `main.ts`. */
export function realDeps(paths: ResolvedPaths, dataLayer: DataLayer): BootDeps {
	return {
		dataLayer,
		configLoader: new ConfigLoader(paths.root),
		createLlm: () => createZenClient({ sessionId: createSessionId() }),
	};
}
