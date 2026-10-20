/**
 * Metric Layer Layout Reader and Writer
 *
 * Owns the layout of the multi-file metric layer:
 *
 *   <configPath>/domains/<domain-id>.yaml
 *   <configPath>/kpis/<kpi-id>.yaml
 *   <confRoot>/conf.yaml            the seed — read at `confRoot`, which DEFAULTS
 *                                   to `configPath` (the layout beside its layer,
 *                                   the pre-slice-1 shape); when the caller seats
 *                                   conf elsewhere, `configPath` stays the layer
 *                                   and `confRoot` is only ever used for this file.
 *
 * `get()` reads that layout, validating every file and cross-checking the two
 * directories against each other. `write()` commits KPIs into it, last-wins by
 * id. `writeDomains()` commits the whole domain catalogue, replacing it. Both
 * commits validate first on a staged replica of the root, and both leave the memo
 * describing what the commit actually left behind.
 *
 * `conf.yaml` is configuration, and this class is what reads configuration,
 * holds it in memory and keeps it on disk in step with that memory — so it is
 * read here and not by a caller. It is also **optional**: absent means
 * `conf: null`, never an error and never a file this package invents.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as yaml from "js-yaml";
import type { z } from "zod";
import {
	type Config,
	type ConfDefinition,
	ConfDefinitionSchema,
	type DomainDefinition,
	DomainDefinitionSchema,
	type KPIDefinition,
	KPIDefinitionSchema,
} from "./kpi.schema";
import { SQLValidator } from "./sql-validator";

/**
 * Outcome of one `write` or `writeDomains` call. `failed` non-empty means the
 * commit was partial — which only `write` can produce, since `writeDomains`
 * either commits the whole catalogue or throws having written nothing.
 */
export type WriteResult = {
	/** Ids committed, in commit order */
	written: string[];
	/** Ids left out, and why each one was left out */
	failed: { id: string; reason: string }[];
};

/** The extension this package writes, and the one legacy files may still carry. */
const FILE_EXTENSION = ".yaml";
const LEGACY_FILE_EXTENSION = ".yml";

/** The root's one global file, read by name. See `readConf` for why. */
const CONF_FILE = "conf.yaml";

/** Staging directories are siblings of the root, so the commit is a same-filesystem rename. */
const STAGING_PREFIX = ".kpi-staging-";

/** The one place this package decides how a KPI file is serialised. */
const YAML_DUMP_OPTIONS = { noRefs: true, lineWidth: 120 } as const;

/** A parsed file plus the path it came from, for error messages that name the file. */
interface FileEntry<T> {
	value: T;
	file: string;
}

/**
 * A commit that stopped part-way.
 *
 * Carries the ids that actually reached the root. The process survives the throw,
 * so whatever holds the memo has to learn what landed: a memo still describing
 * the pre-write layer would contradict disk for the rest of its life, and the
 * layer has no `reload` to correct it.
 */
class PartialCommitError extends Error {
	constructor(
		readonly landed: string[],
		cause: unknown,
	) {
		super(errorMessage(cause), { cause });
		this.name = "PartialCommitError";
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The staged layer, less the ids that must not be in the memo.
 *
 * `conf` is carried across, not rebuilt. All three keys are read from the staged
 * layer, which is a faithful copy of the root, so a literal here that listed only
 * two of them would drop the root's global config from the memo on **every**
 * successful write — silently, and with nothing left on disk to contradict it.
 */
function withoutIds(config: Config, excluded: ReadonlySet<string>): Config {
	return {
		conf: config.conf,
		domains: config.domains,
		kpis: config.kpis.filter((kpi) => !excluded.has(kpi.id)),
	};
}

function formatZodError(error: z.ZodError): string {
	return error.issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ");
}

/**
 * Every YAML file in a directory, in deterministic (sorted) order. Both
 * extensions are accepted because a hand-written file is not this package's to
 * rename.
 */
function listYamlFiles(dir: string): string[] {
	if (!existsSync(dir)) {
		return [];
	}
	return readdirSync(dir)
		.filter((name) => name.endsWith(FILE_EXTENSION) || name.endsWith(LEGACY_FILE_EXTENSION))
		.sort();
}

function readYaml(file: string): unknown {
	try {
		return yaml.load(readFileSync(file, "utf-8"));
	} catch (error) {
		throw new Error(`Failed to parse YAML file '${file}': ${errorMessage(error)}`);
	}
}

/**
 * The root's `conf.yaml`, or `null` when the file is not there.
 *
 * Absent is a **normal** state, not an error: a root that has never been
 * configured is a fresh root, by the same reasoning that already lets a layer
 * with domains and no KPIs load. This reader writes no default and invents no
 * file, so `null` means "nothing declared" and the caller supplies its own.
 *
 * **The file is read by name, never found by scanning.** `listYamlFiles` walks
 * one directory, non-recursively, and the root is not one of the two it is ever
 * pointed at — `domains/` and `kpis/`. A listing here would therefore return
 * nothing, silently, on every root: `conf` would read as `null` everywhere,
 * every seed would be ignored, and nothing would fail.
 */
function readConfFile(file: string): ConfDefinition | null {
	if (!existsSync(file)) {
		return null;
	}
	const parsed = ConfDefinitionSchema.safeParse(readYaml(file));
	if (!parsed.success) {
		// Named, and rejected at read time. A seed that only failed later — when a
		// paid generation run asked the model for the wrong number of domains — would
		// be the most expensive place this file could first be wrong.
		throw new Error(`Invalid conf file '${file}': ${formatZodError(parsed.error)}`);
	}
	return parsed.data;
}

/**
 * Read the root's `conf.yaml`, or `null` when the file is not there.
 *
 * **Module-level on purpose, and exported the same way**: `ConfigLoader.getConf()`
 * delegates to this one function, so exporting it re-surfaces the reader the
 * loader already shares between `getConf()` and `readConfig()` — the SAME
 * messages, the SAME zod path, one identity. It exists because a conf consumer
 * may be a **separate process** (the ingest CLI): such a process cannot import
 * the app's entry point, and constructing a second `ConfigLoader` is exactly
 * the second memo the one-per-process invariant exists to prevent — so an aux
 * process reads with this function and constructs nothing. It reads only; it
 * constructs no loader and no layer, and `null` means exactly what it means to
 * `getConf()`: nothing declared, never an error here (the caller reads it).
 */
export function readConf(root: string): ConfDefinition | null {
	return readConfFile(join(root, CONF_FILE));
}

function readDomains(root: string): DomainDefinition[] {
	const dir = join(root, "domains");
	const domains: DomainDefinition[] = [];
	const fileById = new Map<string, string>();

	for (const name of listYamlFiles(dir)) {
		const file = join(dir, name);
		const parsed = DomainDefinitionSchema.safeParse(readYaml(file));
		if (!parsed.success) {
			throw new Error(`Invalid domain file '${file}': ${formatZodError(parsed.error)}`);
		}

		const duplicate = fileById.get(parsed.data.id);
		if (duplicate !== undefined) {
			throw new Error(`Duplicate domain id '${parsed.data.id}' in '${file}' (already defined in '${duplicate}')`);
		}

		fileById.set(parsed.data.id, file);
		domains.push(parsed.data);
	}

	return domains;
}

function readKpis(root: string): FileEntry<KPIDefinition>[] {
	const dir = join(root, "kpis");
	const entries: FileEntry<KPIDefinition>[] = [];
	const fileById = new Map<string, string>();

	for (const name of listYamlFiles(dir)) {
		const file = join(dir, name);
		const parsed = KPIDefinitionSchema.safeParse(readYaml(file));
		if (!parsed.success) {
			throw new Error(`Invalid KPI file '${file}': ${formatZodError(parsed.error)}`);
		}

		const duplicate = fileById.get(parsed.data.id);
		if (duplicate !== undefined) {
			throw new Error(`Duplicate KPI id '${parsed.data.id}' in '${file}' (already defined in '${duplicate}')`);
		}

		fileById.set(parsed.data.id, file);
		entries.push({ value: parsed.data, file });
	}

	return entries;
}

/**
 * Read and validate one root.
 *
 * A root with no domains *and* no KPIs throws, and **the predicate is
 * unchanged**: `conf.yaml` is not content, so a root holding only a seed is
 * still empty and still throws. The package does not decide what that means —
 * this throw is a fact about the layer, and it is the **caller** that reads it as
 * the cold-start signal and generates a catalogue. A root with domains and no
 * KPIs loads as an empty KPI list, which is a layer mid-generation.
 */
function readConfig(root: string, confRoot: string = root): Config {
	if (!existsSync(root)) {
		throw new Error(`Configuration root '${root}' does not exist`);
	}

	// The seed is read at `confRoot` — defaulted, so a one-arg read keeps the
	// pre-slice-1 conf-beside-the-layer geometry, and a caller seating conf
	// elsewhere reads THAT position while the layer layout stays on `root`.
	const conf = readConf(confRoot);
	const domains = readDomains(root);
	const entries = readKpis(root);

	if (domains.length === 0 && entries.length === 0) {
		throw new Error(`No KPI configuration found in '${root}' (expected 'domains/' and/or 'kpis/' files)`);
	}

	// Cross-file consistency: every KPI must reference a declared domain.
	const domainIds = new Set(domains.map((domain) => domain.id));
	const orphans = entries.filter((entry) => !domainIds.has(entry.value.domain));
	if (orphans.length > 0) {
		const reported = orphans
			.map(
				(entry) =>
					`KPI '${entry.value.id}' in '${entry.file}' references unknown domain '${entry.value.domain}'`,
			)
			.join("; ");
		throw new Error(`Cross-file consistency failed: ${reported}`);
	}

	// Validate SQL queries per KPI (existing per-KPI guarantees).
	const sqlErrors: string[] = [];
	for (const entry of entries) {
		const result = SQLValidator.validate(entry.value.sqlQuery);
		if (!result.valid) {
			sqlErrors.push(`KPI '${entry.value.id}' in '${entry.file}': ${result.errors.join(", ")}`);
		}
	}
	if (sqlErrors.length > 0) {
		throw new Error(`SQL validation failed: ${sqlErrors.join("; ")}`);
	}

	return { conf, domains, kpis: entries.map((entry) => entry.value) };
}

/**
 * One metric layer root.
 *
 * Construct it with the config path the caller owns: there is no default and no
 * lookup, because a package that guesses which layer it is reading is a package
 * that can read the wrong one without saying so. The root is the caller's to
 * create; this class only reads and writes what it finds there.
 *
 * **One instance per process.** `get()` memoizes, so a second instance is a
 * second memo — divergence with no error to notice it by.
 */
export class ConfigLoader {
	private readonly configPath: string;
	private readonly confRootPath: string;
	private memo: Config | null = null;

	/**
	 * `confRoot` defaults to `configPath` — the appended-only contract shape
	 * (`config-folder-root-and-agent-assets` slice 1): defaulted callers see the
	 * exact pre-slice behavior (conf beside domains/ and kpis/), and a caller
	 * seating conf in the config folder passes it explicitly. The LAYER layout —
	 * domains/, kpis/, staging, the backup — lives on `configPath` either way.
	 */
	constructor(configPath: string, confRoot: string = configPath) {
		if (configPath.length === 0) {
			throw new Error("A metric layer root is required");
		}
		if (confRoot.length === 0) {
			throw new Error("A conf root is required");
		}
		this.configPath = configPath;
		this.confRootPath = confRoot;
	}

	/**
	 * The root's global configuration, read fresh from `conf.yaml`.
	 *
	 * **Not** a shortcut for `get().conf`, and the difference is the whole point of this
	 * method. `get()` reads the seed and then **throws** when the layer is empty, so on
	 * the boot that creates the layer — the only boot that needs the seed — `get()`
	 * gives the caller nothing at all. Reading the file directly is what makes the
	 * seed readable in exactly the state where it is needed and useless everywhere
	 * else.
	 *
	 * **`this.memo` is not touched.** A memo populated from a conf-only read would
	 * stop meaning "the layer this loader holds", and `writeDomains`' `kpis: []`
	 * fallback depends on that meaning: it is sound only because a cold-start
	 * `writeDomains` follows a both-empty *throw*, which leaves the memo `null`.
	 *
	 * Returns `null` when the file is absent — the same optional contract `get()`
	 * reports — and throws on a malformed one, naming it.
	 */
	getConf(): ConfDefinition | null {
		return readConf(this.confRootPath);
	}

	/**
	 * The whole layer: every domain and every KPI, validated and cross-checked.
	 *
	 * Reads disk on the first call and memory after it. Only `write` changes
	 * what a later call returns, and it does so by replacing the memo.
	 */
	async get(): Promise<Config> {
		if (this.memo !== null) {
			return this.memo;
		}

		try {
			this.memo = readConfig(this.configPath, this.confRootPath);
		} catch (error) {
			throw new Error(`Failed to load KPI configuration: ${errorMessage(error)}`);
		}
		return this.memo;
	}

	/**
	 * Commit KPIs into the root, then make the memo match what is on disk.
	 *
	 * Each accepted KPI lands at `<configPath>/kpis/<id>.yaml`, replacing any
	 * file carrying that id. Nothing is committed until the complete
	 * post-commit layout (existing files plus the new ones) has been validated
	 * on a staged replica, so a rejected layout leaves the real root untouched.
	 *
	 * A KPI the layout cannot accept is collected in `failed` and the batch
	 * carries on: one bad candidate must not cost the rest. `domain` is the
	 * exception — it throws, because a committed KPI naming an undeclared
	 * domain would make the reader reject the whole layer.
	 *
	 * The memo is left describing exactly what disk holds: the staged layer less
	 * the rejected ids, and — if the commit itself failed part-way — less
	 * whatever never reached the root.
	 */
	async write(kpis: KPIDefinition[]): Promise<WriteResult> {
		const root = this.configPath;

		// Precondition, checked before anything is staged: the root exists and
		// declares the domain catalogue the new KPIs are written against.
		if (!existsSync(root)) {
			throw new Error(`Cannot write KPIs: configuration root '${root}' does not exist`);
		}
		const domains = readDomains(root);
		if (domains.length === 0) {
			throw new Error(
				`Cannot write KPIs: configuration root '${root}' declares no domains; the domain catalogue must exist first`,
			);
		}

		const domainIds = new Set(domains.map((domain) => domain.id));
		for (const kpi of kpis) {
			if (!domainIds.has(kpi.domain)) {
				throw new Error(`Cannot write KPIs: KPI '${kpi.id}' references unknown domain '${kpi.domain}'`);
			}
		}

		// Last-wins on a repeated id, sorted so a batch commits deterministically.
		const batch = [...new Map(kpis.map((kpi) => [kpi.id, kpi])).values()].sort((a, b) => a.id.localeCompare(b.id));

		const failed: WriteResult["failed"] = [];
		const accepted: KPIDefinition[] = [];
		for (const kpi of batch) {
			const parsed = KPIDefinitionSchema.safeParse(kpi);
			if (!parsed.success) {
				failed.push({ id: kpi.id, reason: formatZodError(parsed.error) });
				continue;
			}
			const sql = SQLValidator.validate(parsed.data.sqlQuery);
			if (!sql.valid) {
				failed.push({ id: kpi.id, reason: sql.errors.join(", ") });
				continue;
			}
			accepted.push(parsed.data);
		}

		const stagingRoot = await mkdtemp(join(dirname(root), STAGING_PREFIX));
		try {
			await this.stage(stagingRoot, root, accepted);

			let staged: Config;
			try {
				// The staged read's conf source: when confRoot is the defaulted
				// `configPath`, the staged replica CARRIES the conf (copied below),
				// which is the pre-slice-1 back-compat path; when confRoot differs,
				// the read goes to the LIVE confRoot — the staged read always
				// validates the conf where the caller seated it.
				staged =
					this.confRootPath === root
						? readConfig(stagingRoot, stagingRoot)
						: readConfig(stagingRoot, this.confRootPath);
			} catch (error) {
				// The staged layout is gone by the time anyone reads this, so the files
				// it names are reported as the real paths the operator still has.
				throw new Error(
					`Cannot write KPIs: the post-commit layout staged for '${root}' is invalid: ` +
						errorMessage(error).replaceAll(stagingRoot, root),
				);
			}

			const failedIds = new Set(failed.map((entry) => entry.id));
			try {
				await this.commit(stagingRoot, root, accepted);
			} catch (error) {
				// The commit stopped part-way. The memo becomes the staged layer less the
				// rejected ids and less whatever did not reach the root, which is what
				// disk now holds — not the pre-write layer, and not the full replica.
				const landed = new Set(error instanceof PartialCommitError ? error.landed : []);
				const absent = new Set(failedIds);
				for (const kpi of accepted) {
					if (!landed.has(kpi.id)) {
						absent.add(kpi.id);
					}
				}
				this.memo = withoutIds(staged, absent);
				throw error;
			}

			this.memo = withoutIds(staged, failedIds);
			return { written: accepted.map((kpi) => kpi.id), failed };
		} finally {
			await rm(stagingRoot, { recursive: true, force: true });
		}
	}

	/**
	 * Commit the whole domain catalogue, replacing whatever is there.
	 *
	 * A **separate verb** rather than a mode of `write`, because the two have
	 * nothing in common at the commit: `write` merges per id and never deletes, and
	 * that is right for a KPI — an id that already exists means it was already
	 * decided — and wrong for a catalogue, which is a whole one caller owns. A
	 * domain a new proposal omits would survive a merge forever and accumulate
	 * orphans across regenerations, so this one replaces.
	 *
	 * Consequently there is no "proposed but rejected" outcome here and `failed` is
	 * always empty: a batch carrying an invalid definition **throws**, having
	 * written nothing, because a partly-committed catalogue is a state the reader
	 * would happily accept and the operator would not. The result shape mirrors
	 * `write` so a caller can read both the same way.
	 *
	 * The root must exist. Creating it is the caller's step 1 and not this verb's:
	 * inventing a root here would hide a mis-resolved path behind a fresh empty
	 * layer, which is the one outcome nothing downstream can distinguish from a
	 * deliberate cold start.
	 */
	async writeDomains(domains: DomainDefinition[]): Promise<WriteResult> {
		const root = this.configPath;
		if (!existsSync(root)) {
			throw new Error(`Cannot write domains: configuration root '${root}' does not exist`);
		}

		// Validate the whole batch before staging any of it, so a rejection leaves
		// the root exactly as it was. The memo is then built from the *parsed* data
		// rather than the caller's objects, so what it reports is what was checked.
		const committed: DomainDefinition[] = [];
		for (const domain of domains) {
			const parsed = DomainDefinitionSchema.safeParse(domain);
			if (!parsed.success) {
				throw new Error(
					`Cannot write domains: '${domain.id}' is not a valid domain definition: ${formatZodError(parsed.error)}`,
				);
			}
			committed.push(parsed.data);
		}

		const stagingRoot = await mkdtemp(join(dirname(root), STAGING_PREFIX));
		try {
			// Staged **empty** and filled from the batch alone. Copying the live
			// catalogue here and renaming it back would be the merge this verb exists
			// to avoid; what is validated is exactly what will be committed, with no
			// dependence on the layer around it.
			const stagedDir = join(stagingRoot, "domains");
			await mkdir(stagedDir, { recursive: true });
			for (const domain of committed) {
				await writeFile(join(stagedDir, `${domain.id}${FILE_EXTENSION}`), dumpDomain(domain));
			}

			try {
				// Standalone, deliberately: `readConfig` would demand a readable whole
				// layer, and on a cold start there is no layer to demand. This reads
				// the staged catalogue and nothing else, which is what "validate the
				// catalogue" means.
				readDomains(stagingRoot);
			} catch (error) {
				throw new Error(
					`Cannot write domains: the catalogue staged for '${root}' is invalid: ` +
						errorMessage(error).replaceAll(stagingRoot, root),
				);
			}

			await this.commitDomains(stagingRoot, root);
			// **`conf` comes from disk, not from the memo.** The memo is `null` on a cold
			// start — the both-empty `get()` threw — so `this.memo?.conf ?? null` reported
			// `null` for a root whose `conf.yaml` was sitting there, and `get()` and disk
			// then disagreed about the seed after every first run. This method is already
			// an I/O verb, the file is already on disk, and the file is the only source
			// that answers both cases: a cold start (memo `null`) and a catalogue with no
			// KPIs (where `get()` would succeed and `layer.conf` would agree anyway).
			this.memo = { conf: readConf(this.confRootPath), domains: committed, kpis: this.memo?.kpis ?? [] };
			return { written: committed.map((domain) => domain.id), failed: [] };
		} finally {
			// Takes the retired catalogue with it, so the replacement needs no cleanup
			// step of its own to get wrong.
			await rm(stagingRoot, { recursive: true, force: true });
		}
	}

	/**
	 * Install the staged catalogue, replacing the live one.
	 *
	 * **The cold-start path is a single `rename`**, because the target does not
	 * exist yet. The replacement path cannot be: `rename(2)` refuses a non-empty
	 * target directory with `ENOTEMPTY` — it will not atomically swap two populated
	 * directories — so the live catalogue is moved aside first, the staged one
	 * renamed into its place, and the retired copy left inside the staging
	 * directory for the caller's `rm`.
	 *
	 * What that costs, stated rather than glossed: between the two renames there is
	 * an instant where `domains/` does not exist. What it does **not** cost is a
	 * *partial* catalogue, which is the property that matters — a reader sees the
	 * old catalogue whole, nothing at all, or the new one whole, and never a mix.
	 * The window is reachable only on regeneration, never on a first run, and it is
	 * recoverable by moving the retired directory back, which is why that is done
	 * automatically if the second rename fails.
	 */
	private async commitDomains(stagingRoot: string, root: string): Promise<void> {
		const staged = join(stagingRoot, "domains");
		const live = join(root, "domains");
		if (!existsSync(live)) {
			await rename(staged, live);
			return;
		}

		const retired = join(stagingRoot, "domains-retired");
		await rename(live, retired);
		try {
			await rename(staged, live);
		} catch (error) {
			// Put the old catalogue back. Failing here with the root holding no
			// catalogue at all would be a worse state than the one that was refused,
			// and this verb promises a replacement rather than a removal.
			await rename(retired, live).catch(() => undefined);
			throw error;
		}
	}

	/**
	 * Reproduce the complete post-commit layout in a staging directory: the
	 * root as it is now, plus the new files. A same-id `.yml` sibling is
	 * removed here so the staged layout is what the commit will actually leave
	 * behind, not a layout with two files for one id.
	 */
	private async stage(stagingRoot: string, root: string, accepted: KPIDefinition[]): Promise<void> {
		await cp(join(root, "domains"), join(stagingRoot, "domains"), { recursive: true });
		await mkdir(join(stagingRoot, "kpis"), { recursive: true });
		if (existsSync(join(root, "kpis"))) {
			await cp(join(root, "kpis"), join(stagingRoot, "kpis"), { recursive: true });
		}

		// `conf.yaml` is part of the layout being validated, not a document sitting
		// beside it. The staged replica is what `readConfig` judges *and* what the
		// memo is built from, so a replica without this file is not a faithful copy:
		// the write would still commit, and the memo would then report `conf: null`
		// for a root whose seed is sitting on disk. The two other edits — the explicit
		// reader and `withoutIds` — are only correct *because* this copy happens.
		//
		// Copied from the LIVE `confRoot`: when confRoot is the defaulted
		// `configPath` this is the pre-slice-1 copy verbatim; when it differs, the
		// copy only completes the staged replica (the :405 read goes to the live
		// confRoot regardless).
		//
		// **Conditional**, because the file is optional. Copied unconditionally, `cp`
		// throws ENOENT on every root that has never had one — which is the normal
		// cold start, and the first write of every first run — so the unconditional
		// version would make `write()` unusable on precisely the roots it exists to
		// populate. A root without the file stages without it, and reads back as
		// `conf: null`, which is the truth about it.
		const confFile = join(this.confRootPath, CONF_FILE);
		if (existsSync(confFile)) {
			await cp(confFile, join(stagingRoot, CONF_FILE));
		}

		const kpisDir = join(stagingRoot, "kpis");
		for (const kpi of accepted) {
			await writeFile(join(kpisDir, `${kpi.id}${FILE_EXTENSION}`), dumpKpi(kpi));
			await rm(join(kpisDir, `${kpi.id}${LEGACY_FILE_EXTENSION}`), { force: true });
		}
	}

	/**
	 * Move the validated staged files into the real root, reporting what landed.
	 *
	 * The staging directory is a sibling, so `rename` is a same-filesystem
	 * replacement: the file the reader sees is either the old one or the whole new
	 * one. Per id the legacy sibling goes **first**, so that a process killed
	 * between the two steps leaves the id absent — which the reader accepts —
	 * rather than two files carrying one id, which it rejects. Every step here
	 * that survives a crash is a step in the added direction.
	 *
	 * The trade is deliberate: a rename that fails after its `rm` has removed the
	 * legacy file leaves the id gone rather than half-replaced. That costs one KPI
	 * the caller still holds in memory and is told about by the throw, and it buys
	 * a layer that stays readable.
	 */
	private async commit(stagingRoot: string, root: string, accepted: KPIDefinition[]): Promise<void> {
		const kpisDir = join(root, "kpis");
		await mkdir(kpisDir, { recursive: true });

		const landed: string[] = [];
		for (const kpi of accepted) {
			try {
				await rm(join(kpisDir, `${kpi.id}${LEGACY_FILE_EXTENSION}`), { force: true });
				await rename(
					join(stagingRoot, "kpis", `${kpi.id}${FILE_EXTENSION}`),
					join(kpisDir, `${kpi.id}${FILE_EXTENSION}`),
				);
			} catch (error) {
				throw new PartialCommitError(landed, error);
			}
			landed.push(kpi.id);
		}
	}
}

function dumpKpi(kpi: KPIDefinition): string {
	return yaml.dump(kpi, YAML_DUMP_OPTIONS);
}

function dumpDomain(domain: DomainDefinition): string {
	return yaml.dump(domain, YAML_DUMP_OPTIONS);
}
