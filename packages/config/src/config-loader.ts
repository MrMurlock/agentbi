/**
 * Metric Layer Layout Reader and Writer
 *
 * Owns both verbs of the multi-file metric layer:
 *
 *   <configPath>/domains/<domain-id>.yaml
 *   <configPath>/kpis/<kpi-id>.yaml
 *
 * `get()` reads that layout, validating every file and cross-checking the two
 * directories against each other. `write()` commits KPIs into it, last-wins by
 * id, and only after the complete post-commit layout has been validated on a
 * staged replica of the root.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as yaml from "js-yaml";
import type { z } from "zod";
import {
	type Config,
	type DomainDefinition,
	DomainDefinitionSchema,
	type KPIDefinition,
	KPIDefinitionSchema,
} from "./kpi.schema";
import { SQLValidator } from "./sql-validator";

/** Outcome of one `write` call. `failed` non-empty means the commit was partial. */
export type WriteResult = {
	/** Ids committed, in commit order */
	written: string[];
	/** Ids left out, and why each one was left out */
	failed: { id: string; reason: string }[];
};

/** The extension this package writes, and the one legacy files may still carry. */
const FILE_EXTENSION = ".yaml";
const LEGACY_FILE_EXTENSION = ".yml";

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

/** The staged layer, less the ids that must not be in the memo. */
function withoutIds(config: Config, excluded: ReadonlySet<string>): Config {
	return { domains: config.domains, kpis: config.kpis.filter((kpi) => !excluded.has(kpi.id)) };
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
 * A root with no domains *and* no KPIs is a misconfiguration and throws: the
 * metric layer cannot be read, and the caller has to know that. A root with
 * domains and no KPIs is the normal cold start of a machine-only layer, so it
 * loads as an empty KPI list.
 */
function readConfig(root: string): Config {
	if (!existsSync(root)) {
		throw new Error(`Configuration root '${root}' does not exist`);
	}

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

	return { domains, kpis: entries.map((entry) => entry.value) };
}

/**
 * One metric layer root.
 *
 * Construct it with the config path the caller owns: there is no default and no
 * lookup, because a package that guesses which layer it is reading is a package
 * that can read the wrong one without saying so.
 *
 * **One instance per process.** `get()` memoizes, so a second instance is a
 * second memo — divergence with no error to notice it by.
 */
export class ConfigLoader {
	private readonly configPath: string;
	private memo: Config | null = null;

	constructor(configPath: string) {
		if (configPath.length === 0) {
			throw new Error("A metric layer root is required");
		}
		this.configPath = configPath;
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
			this.memo = readConfig(this.configPath);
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
				staged = readConfig(stagingRoot);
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
