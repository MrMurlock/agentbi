/**
 * Metric Layer Reader and Writer
 *
 * Every case runs against a temp directory seeded from the committed fixtures,
 * never against a live config root: the corpus this suite needs must be part of
 * the package, because a corpus that some later change deletes cannot assert a
 * contract.
 */

import { afterAll, describe, expect, it } from "bun:test";
import {
	chmodSync,
	cpSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as yaml from "js-yaml";
import {
	ConfigLoader,
	type ConfDefinition,
	type DomainDefinition,
	type KPIDefinition,
	KPIDefinitionSchema,
	readConf,
} from "..";

const FIXTURES = join(import.meta.dir, "fixtures");
const KPI_FIXTURES = ["order_count", "revenue_by_month", "sales_by_channel"];
const DOMAIN_FIXTURES = ["comercial"];

/** The root's one global file, named here so a case never spells a path to it by hand. */
const CONF_YAML = "conf.yaml";

/** The id rule, restated independently of the schema so the fixtures are checked against it directly. */
const SLUG = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

const staged: string[] = [];

/**
 * A config root inside its own case directory, so that a sibling created by
 * `write` — the staging directory — is observable without scanning all of the
 * system temp directory, where an unrelated one would fail the assertion.
 */
function stageEmptyRoot(): string {
	const caseDir = mkdtempSync(join(tmpdir(), "config-layer-"));
	staged.push(caseDir);
	const root = join(caseDir, "kpis");
	mkdirSync(root);
	return root;
}

function stageFixtureRoot(): string {
	const root = stageEmptyRoot();
	cpSync(FIXTURES, root, { recursive: true });
	return root;
}

/** The cold-start shape: the domain catalogue committed, no KPI files at all. */
function stageDomainsOnlyRoot(): string {
	const root = stageEmptyRoot();
	cpSync(join(FIXTURES, "domains"), join(root, "domains"), { recursive: true });
	return root;
}

/** A root carrying the committed seed beside one committed domain, and no KPIs. */
function stageConfRoot(): string {
	const root = stageDomainsOnlyRoot();
	copyFileSync(join(FIXTURES, CONF_YAML), join(root, CONF_YAML));
	return root;
}

/** The same root with a different seed, for the cases about what the file may not say. */
function writeConf(root: string, body: string): void {
	writeFileSync(join(root, CONF_YAML), body);
}

/**
 * The required `llm:` section a seed now carries, added to every conf body a
 * case writes so the round-trip asserts on `domains` and not on the section that
 * is merely present.
 */
const VALID_LLM_YAML = `llm:
  orchestrator:
    provider: zen
    model: mimo-v2.5
  subagents:
    provider: zen
    model: mimo-v2.5
  kpiGenerator:
    provider: zen
    model: mimo-v2.5
  reportWriter:
    provider: zen
    model: mimo-v2.5
`;

/** The same section, as the value a compliant seed reads back. */
const VALID_LLM: ConfDefinition["llm"] = {
	orchestrator: { provider: "zen", model: "mimo-v2.5" },
	subagents: { provider: "zen", model: "mimo-v2.5" },
	kpiGenerator: { provider: "zen", model: "mimo-v2.5" },
	reportWriter: { provider: "zen", model: "mimo-v2.5" },
};

/** The fixture seed's value: the shape every "comes back as written" case pins. */
const VALID_CONF: ConfDefinition = { domains: { count: 6 }, llm: VALID_LLM };

/** A seed body for the given seed, always carrying a valid `llm` section. */
function seedYaml(count: number, names?: string[]): string {
	const list = names?.map((name) => `    - ${name}\n`).join("") ?? "";
	return `domains:\n  count: ${count}\n${list.length > 0 ? `  names:\n${list}` : ""}${VALID_LLM_YAML}`;
}

/** Staging directories a write left beside this root, which is where it creates them. */
function stagingSiblings(root: string): string[] {
	return readdirSync(join(root, "..")).filter((name) => name.startsWith(".kpi-staging-"));
}

/**
 * Run a read that may throw, and hand back the message as text.
 *
 * For the case that must prove **two read paths throw the same error**, not
 * merely that both throw: `expect(...).toThrow(x)` fits a lambda one at a
 * time, but comparing messages side by side needs the messages captured.
 */
function failMessage(read: () => unknown): string {
	try {
		read();
		return "<no throw>";
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
}

afterAll(() => {
	for (const caseDir of staged) {
		rmSync(caseDir, { recursive: true, force: true });
	}
});

interface RawKpi {
	id: string;
	domain: string;
	parameters?: { name: string; type: string; values?: string[] }[];
}

function readFixtureKpi(id: string): RawKpi {
	return yaml.load(readFileSync(join(FIXTURES, "kpis", `${id}.yaml`), "utf-8")) as RawKpi;
}

function kpi(id: string, overrides: Partial<KPIDefinition> = {}): KPIDefinition {
	return {
		domain: "comercial",
		name: `KPI ${id}`,
		description: "A KPI committed by a test",
		sqlQuery: "SELECT COUNT(*) AS total FROM sales_order",
		outputFormat: "value",
		visualizationType: "card",
		...overrides,
		id,
	};
}

/** A valid domain definition, so the W cases vary one field rather than a whole object. */
function domain(id: string, overrides: Partial<DomainDefinition> = {}): DomainDefinition {
	return {
		name: `Domain ${id}`,
		description: "A domain committed by a test",
		responsibility: `What ${id} is responsible for`,
		...overrides,
		id,
	};
}

describe("the committed fixtures", () => {
	it("are exactly the domain, KPI and conf files the suite claims", () => {
		expect(readdirSync(join(FIXTURES, "domains")).sort()).toEqual(DOMAIN_FIXTURES.map((id) => `${id}.yaml`));
		expect(readdirSync(join(FIXTURES, "kpis")).sort()).toEqual(KPI_FIXTURES.map((id) => `${id}.yaml`));
		// The seed sits at the root, which is the one place the suite's own scan would
		// never look — so it is asserted as a root file rather than discovered.
		expect(existsSync(join(FIXTURES, CONF_YAML))).toBe(true);
	});

	it("declare ids that are readable slugs", () => {
		for (const id of KPI_FIXTURES) {
			expect(SLUG.test(readFixtureKpi(id).id)).toBe(true);
		}
		for (const id of DOMAIN_FIXTURES) {
			const raw = yaml.load(readFileSync(join(FIXTURES, "domains", `${id}.yaml`), "utf-8")) as RawKpi;
			expect(SLUG.test(raw.id)).toBe(true);
		}
	});

	it("give every enum parameter a non-empty list of values", () => {
		for (const id of KPI_FIXTURES) {
			for (const parameter of readFixtureKpi(id).parameters ?? []) {
				if (parameter.type === "enum") {
					expect(parameter.values?.length ?? 0).toBeGreaterThan(0);
				}
			}
		}
	});

	it("exercise a required date parameter, a required enum parameter and no parameters at all", async () => {
		const { kpis } = await new ConfigLoader(FIXTURES).get();
		const byId = new Map(kpis.map((entry) => [entry.id, entry]));

		expect(byId.get("revenue_by_month")?.parameters?.map((parameter) => parameter.type)).toEqual(["date", "date"]);
		expect(byId.get("revenue_by_month")?.parameters?.every((parameter) => parameter.required)).toBe(true);

		const channel = byId.get("sales_by_channel")?.parameters?.[0];
		expect(channel?.type).toBe("enum");
		expect(channel?.required).toBe(true);
		expect(channel?.values).toEqual(["ONLINE", "STORE"]);

		// `parameters: []` is preserved as an empty list, not dropped.
		expect(byId.get("order_count")?.parameters).toEqual([]);
	});
});

describe("ConfigLoader.get", () => {
	it("reads the whole layer: every domain and every KPI", async () => {
		const config = await new ConfigLoader(FIXTURES).get();
		expect(config.domains).toHaveLength(1);
		expect(config.kpis).toHaveLength(3);
		expect(config.domains[0]?.id).toBe("comercial");
		expect(config.domains[0]?.responsibility).toContain("comercialmente");
	});

	it("scans files in deterministic sorted order", async () => {
		const config = await new ConfigLoader(FIXTURES).get();
		expect(config.kpis.map((entry) => entry.id)).toEqual(KPI_FIXTURES);
	});

	it("preserves the optional fields a KPI file carries", async () => {
		const config = await new ConfigLoader(FIXTURES).get();
		const revenue = config.kpis.find((entry) => entry.id === "revenue_by_month");
		expect(revenue?.unit).toBe("$");
		expect(revenue?.higherIsBetter).toBe(true);
		expect(revenue?.tags).toEqual(["revenue", "sales"]);
		expect(revenue?.relatedKPIs).toEqual(["order_count"]);
		expect(revenue?.provenance?.source).toBe("hand_written");

		// The whole provenance shape a discovered KPI carries, and a parameter
		// default. zod strips an unknown key rather than rejecting the file, so a
		// field this schema stops naming would leave the reader quietly reporting a
		// KPI with less in it than the file has — which is why it is pinned here.
		const byChannel = config.kpis.find((entry) => entry.id === "sales_by_channel");
		expect(byChannel?.provenance).toEqual({
			source: "discovered",
			discoveredAt: "2026-09-17T04:08:01.655Z",
			certifiedAt: "2026-09-17T04:08:01.655Z",
			sourceTables: ["sales_order"],
			confidence: 0.95,
		});
		expect(byChannel?.parameters?.[0]?.default).toBe("ONLINE");
	});

	it("rejects a KPI whose provenance has lost its required source instead of reading it as empty", () => {
		const base = kpi("by_channel", {
			parameters: [{ name: "channel", type: "enum", required: true, values: ["ONLINE"] }],
		});
		const withoutSource = KPIDefinitionSchema.safeParse({
			...base,
			provenance: { discoveredAt: "2026-09-17T04:08:01.655Z" },
		});
		expect(withoutSource.success).toBe(false);
		if (!withoutSource.success) {
			expect(withoutSource.error.issues.map((issue) => issue.path.join("."))).toContain("provenance.source");
		}
	});

	it("memoizes: the second call is the first call's result", async () => {
		const loader = new ConfigLoader(FIXTURES);
		const first = await loader.get();
		expect(await loader.get()).toBe(first);
	});

	it("reads disk once, so a change made after the first call is not picked up", async () => {
		const root = stageFixtureRoot();
		const loader = new ConfigLoader(root);
		const first = await loader.get();

		writeFileSync(join(root, "kpis", "late_arrival.yaml"), yaml.dump(kpi("late_arrival")));
		expect((await loader.get()).kpis).toHaveLength(first.kpis.length);

		// A reader that has not read yet does see it: the memo changed, not the root.
		const reread = await new ConfigLoader(root).get();
		expect(reread.kpis.map((entry) => entry.id)).toEqual(["late_arrival", ...KPI_FIXTURES]);
	});

	it("reads the same layer identically from two independent loaders", async () => {
		const first = await new ConfigLoader(FIXTURES).get();
		const second = await new ConfigLoader(FIXTURES).get();
		expect(JSON.stringify(second)).toBe(JSON.stringify(first));
	});

	it("accepts a root with domains and no KPIs, which is the cold start of a machine-only layer", async () => {
		const config = await new ConfigLoader(stageDomainsOnlyRoot()).get();
		expect(config.domains).toHaveLength(1);
		expect(config.kpis).toEqual([]);
	});

	it("throws on a root with no domains and no KPIs at all", async () => {
		await expect(new ConfigLoader(stageEmptyRoot()).get()).rejects.toThrow(/No KPI configuration found/);
	});

	it("throws on a root that does not exist, naming it", async () => {
		await expect(new ConfigLoader("/nonexistent/metric-layer").get()).rejects.toThrow(
			/Configuration root '\/nonexistent\/metric-layer' does not exist/,
		);
	});

	it("constructs against a root that does not exist, and fails on the read", async () => {
		// The app resolves its layer root before anything has created it — a fresh
		// root is the normal first run — so construction has to survive a path that
		// is not there yet. Only the empty string is refused, and refusing that in
		// the constructor is what keeps the two failures distinguishable: this is
		// about *when* the root is checked, not about whether it is valid.
		//
		// The rejection is pinned on the **outer** message. `get()` wraps every
		// cause, and the app's cold-start triage reads this one by shape to tell
		// "nothing here yet" from "here and broken" — so a change to the wrapper
		// would move the app's policy without touching the package.
		const missing = join(tmpdir(), "metric-layer-that-was-never-created");
		expect(existsSync(missing)).toBe(false);

		const loader = new ConfigLoader(missing);
		expect(loader).toBeInstanceOf(ConfigLoader);
		await expect(loader.get()).rejects.toThrow(/Failed to load KPI configuration/);
		await expect(loader.get()).rejects.toThrow(/Configuration root .* does not exist/);
	});

	it("throws on a duplicate KPI id across two files, naming both", async () => {
		const root = stageFixtureRoot();
		cpSync(join(root, "kpis", "order_count.yaml"), join(root, "kpis", "order_count_copy.yaml"));

		const loader = new ConfigLoader(root);
		await expect(loader.get()).rejects.toThrow(/Duplicate KPI id 'order_count'/);
		await expect(loader.get()).rejects.toThrow(/order_count_copy\.yaml/);
	});

	it("throws on a KPI referencing an undeclared domain, naming the file", async () => {
		const root = stageFixtureRoot();
		const file = join(root, "kpis", "order_count.yaml");
		writeFileSync(file, readFileSync(file, "utf-8").replace("domain: comercial", "domain: does_not_exist"));

		const loader = new ConfigLoader(root);
		await expect(loader.get()).rejects.toThrow(/references unknown domain 'does_not_exist'/);
		await expect(loader.get()).rejects.toThrow(/order_count\.yaml/);
	});

	it("throws on an invalid per-file value, naming the file", async () => {
		const root = stageFixtureRoot();
		const file = join(root, "kpis", "order_count.yaml");
		writeFileSync(
			file,
			readFileSync(file, "utf-8").replace("visualizationType: card", "visualizationType: pie_chart"),
		);

		const loader = new ConfigLoader(root);
		await expect(loader.get()).rejects.toThrow(/Invalid KPI file/);
		await expect(loader.get()).rejects.toThrow(/order_count\.yaml/);
	});

	it("throws on a KPI whose SQL is not structurally valid, naming the file", async () => {
		const root = stageFixtureRoot();
		writeFileSync(
			join(root, "kpis", "broken_sql.yaml"),
			[
				"id: broken_sql",
				"domain: comercial",
				"name: Broken SQL",
				"description: A KPI whose SQL is not a read-only SELECT",
				"sqlQuery: UPDATE sales_order SET total_amount = 0",
				"outputFormat: value",
				"visualizationType: card",
				"",
			].join("\n"),
		);

		const loader = new ConfigLoader(root);
		await expect(loader.get()).rejects.toThrow(/SQL validation failed/);
		await expect(loader.get()).rejects.toThrow(/broken_sql\.yaml/);
	});

	it("throws on an invalid domain file, naming the file", async () => {
		const root = stageFixtureRoot();
		writeFileSync(join(root, "domains", "comercial.yaml"), "id: comercial\nname: Comercial\n");

		await expect(new ConfigLoader(root).get()).rejects.toThrow(/Invalid domain file/);
	});
});

describe("the id and enum refinements", () => {
	it("accepts the fixture KPIs", () => {
		for (const id of KPI_FIXTURES) {
			const raw = yaml.load(readFileSync(join(FIXTURES, "kpis", `${id}.yaml`), "utf-8"));
			expect(KPIDefinitionSchema.safeParse(raw).success).toBe(true);
		}
	});

	it("rejects an id that is not a readable slug", () => {
		for (const id of ["Sales Revenue", "9lives", "trailing_", "double__underscore", "with-dash", "with space"]) {
			const result = KPIDefinitionSchema.safeParse(kpi(id));
			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.error.issues.some((issue) => issue.path[0] === "id")).toBe(true);
			}
		}
	});

	it("rejects an empty id and one longer than 64 characters, and accepts exactly 64", () => {
		expect(KPIDefinitionSchema.safeParse(kpi("")).success).toBe(false);
		expect(KPIDefinitionSchema.safeParse(kpi("a".repeat(64))).success).toBe(true);
		expect(KPIDefinitionSchema.safeParse(kpi("a".repeat(65))).success).toBe(false);
	});

	it("rejects an undeclared domain slug the same way", () => {
		const result = KPIDefinitionSchema.safeParse(kpi("revenue_by_month", { domain: "Not A Domain" }));
		expect(result.success).toBe(false);
	});

	it("rejects an enum parameter that does not declare its values", () => {
		const withoutValues = kpi("by_channel", {
			parameters: [{ name: "channel", type: "enum", required: true }],
		});
		const withEmptyValues = kpi("by_channel", {
			parameters: [{ name: "channel", type: "enum", required: true, values: [] }],
		});
		expect(KPIDefinitionSchema.safeParse(withoutValues).success).toBe(false);
		expect(KPIDefinitionSchema.safeParse(withEmptyValues).success).toBe(false);
	});

	it("accepts an enum parameter that declares its values, and a non-enum parameter that does not", () => {
		expect(
			KPIDefinitionSchema.safeParse(
				kpi("by_channel", {
					parameters: [{ name: "channel", type: "enum", required: true, values: ["ONLINE"] }],
				}),
			).success,
		).toBe(true);
		expect(
			KPIDefinitionSchema.safeParse(
				kpi("by_channel", { parameters: [{ name: "label", type: "string", required: false }] }),
			).success,
		).toBe(true);
	});
});

describe("ConfigLoader.write", () => {
	it("commits a KPI at kpis/<id>.yaml and leaves the memo equal to disk", async () => {
		const root = stageFixtureRoot();
		const loader = new ConfigLoader(root);
		expect((await loader.get()).kpis).toHaveLength(3);

		const result = await loader.write([kpi("new_kpi")]);
		expect(result).toEqual({ written: ["new_kpi"], failed: [] });

		expect(existsSync(join(root, "kpis", "new_kpi.yaml"))).toBe(true);
		const memo = await loader.get();
		expect(memo.kpis.map((entry) => entry.id)).toEqual(["new_kpi", ...KPI_FIXTURES]);

		// Disk and memo are the same thing: an independent reader sees the new KPI too.
		const reread = await new ConfigLoader(root).get();
		expect(reread.kpis.map((entry) => entry.id)).toEqual(memo.kpis.map((entry) => entry.id));
	});

	it("overwrites the file carrying an id rather than adding a second one", async () => {
		const root = stageFixtureRoot();
		const result = await new ConfigLoader(root).write([kpi("order_count", { name: "Renamed" })]);

		expect(result.written).toEqual(["order_count"]);
		expect(readdirSync(join(root, "kpis")).sort()).toEqual(KPI_FIXTURES.map((id) => `${id}.yaml`));
		const config = await new ConfigLoader(root).get();
		expect(config.kpis).toHaveLength(3);
		expect(config.kpis.find((entry) => entry.id === "order_count")?.name).toBe("Renamed");
	});

	it("takes the last definition of a repeated id, and commits deterministically", async () => {
		const root = stageFixtureRoot();
		const result = await new ConfigLoader(root).write([
			kpi("order_count", { name: "First" }),
			kpi("order_count", { name: "Second" }),
		]);

		expect(result.written).toEqual(["order_count"]);
		const config = await new ConfigLoader(root).get();
		expect(config.kpis.find((entry) => entry.id === "order_count")?.name).toBe("Second");
	});

	it("leaves one file per id when the id is also carried by a .yml sibling", async () => {
		const root = stageFixtureRoot();
		cpSync(join(root, "kpis", "order_count.yaml"), join(root, "kpis", "order_count.yml"));

		await new ConfigLoader(root).write([kpi("order_count", { name: "Renamed" })]);
		expect(readdirSync(join(root, "kpis")).sort()).toEqual(KPI_FIXTURES.map((id) => `${id}.yaml`));
		expect((await new ConfigLoader(root).get()).kpis).toHaveLength(3);
	});

	it("takes over an id that only exists as a .yml file, without ever leaving two files for one id", async () => {
		const root = stageFixtureRoot();
		// The legacy shape: a valid, readable layer where this id is carried solely by
		// the extension the package does not write. The commit removes that file
		// before the new one lands, so every intermediate state names either one id
		// or none — never two.
		renameSync(join(root, "kpis", "order_count.yaml"), join(root, "kpis", "order_count.yml"));
		expect((await new ConfigLoader(root).get()).kpis.map((entry) => entry.id)).toEqual(KPI_FIXTURES);

		const result = await new ConfigLoader(root).write([kpi("order_count", { name: "Renamed" })]);
		expect(result).toEqual({ written: ["order_count"], failed: [] });
		expect(readdirSync(join(root, "kpis")).sort()).toEqual(KPI_FIXTURES.map((id) => `${id}.yaml`));

		const reread = await new ConfigLoader(root).get();
		expect(reread.kpis.map((entry) => entry.id)).toEqual(KPI_FIXTURES);
		expect(reread.kpis.find((entry) => entry.id === "order_count")?.name).toBe("Renamed");
	});

	it("collects a rejected KPI, still commits the rest, and keeps it out of the memo", async () => {
		const root = stageFixtureRoot();
		const loader = new ConfigLoader(root);
		const result = await loader.write([
			kpi("Bad Id"),
			kpi("revenue_by_month", { sqlQuery: "SELECT COUNT( AS total FROM sales_order" }),
			kpi("new_kpi"),
		]);

		expect(result.written).toEqual(["new_kpi"]);
		expect(result.failed.map((entry) => entry.id)).toEqual(["Bad Id", "revenue_by_month"]);
		expect(result.failed[0]?.reason).toContain("snake_case slug");
		expect(result.failed[1]?.reason).toContain("Unbalanced parentheses");

		// The writing loader's own memo: the staged layer minus the failed ids, so the
		// id whose rewrite was rejected is absent from it.
		const memo = await loader.get();
		expect(memo.kpis.map((entry) => entry.id)).toEqual(["new_kpi", "order_count", "sales_by_channel"]);

		// Its pre-existing file is still on disk, and a reader that has not read yet
		// still sees it. The memo is deliberately not a mirror of that read: it
		// describes the layer this loader stands behind, and `revenue_by_month` is
		// not part of it because the write that would have replaced it did not land.
		expect(existsSync(join(root, "kpis", "revenue_by_month.yaml"))).toBe(true);
		const fresh = await new ConfigLoader(root).get();
		expect(fresh.kpis.map((entry) => entry.id)).toEqual(["new_kpi", ...KPI_FIXTURES]);
	});

	it("leaves a valid batch minus any subset still readable, which is what makes a partial commit safe", async () => {
		const candidates = [kpi("alpha"), kpi("beta"), kpi("gamma")];

		// Every subset of an accepted batch, each committed against its own copy of the
		// same root: the layout left behind has to be one the reader accepts, which is
		// what lets a commit stop part-way without bricking the layer.
		for (let mask = 1; mask < 1 << candidates.length; mask += 1) {
			const root = stageFixtureRoot();
			const batch = candidates.filter((_, index) => (mask & (1 << index)) !== 0);
			const result = await new ConfigLoader(root).write(batch);
			expect(result.failed).toEqual([]);
			// The reader's order is filename order, so the union is sorted, not appended.
			const ids = (await new ConfigLoader(root).get()).kpis.map((entry) => entry.id);
			expect(ids).toEqual([...KPI_FIXTURES, ...batch.map((entry) => entry.id)].sort());
		}
	});

	it("refuses a KPI whose domain is not declared, leaving the root untouched", async () => {
		const root = stageFixtureRoot();
		const loader = new ConfigLoader(root);

		await expect(loader.write([kpi("orphan", { domain: "does_not_exist" })])).rejects.toThrow(
			/references unknown domain 'does_not_exist'/,
		);
		expect(existsSync(join(root, "kpis", "orphan.yaml"))).toBe(false);
		expect((await loader.get()).kpis).toHaveLength(3);
	});

	it("refuses a root that declares no domains, before staging anything", async () => {
		const root = stageEmptyRoot();
		await expect(new ConfigLoader(root).write([kpi("new_kpi")])).rejects.toThrow(/declares no domains/);
	});

	it("refuses a root that does not exist", async () => {
		await expect(new ConfigLoader("/nonexistent/metric-layer").write([kpi("new_kpi")])).rejects.toThrow(
			/does not exist/,
		);
	});

	it("refuses a batch whose post-commit layout cannot be read, naming the real file and committing nothing", async () => {
		const root = stageFixtureRoot();
		// A file that declares an id the batch also writes, under a name of its own:
		// the staged layout then carries one id twice, and the reader must refuse it.
		// A directory stands in for an unreadable file so the staged read is what fails.
		mkdirSync(join(root, "kpis", "zz_unreadable.yaml"));
		const loader = new ConfigLoader(root);

		await expect(loader.write([kpi("new_kpi")])).rejects.toThrow(
			/post-commit layout staged for .* is invalid/,
		);
		// The offending file is reported at its real path, not at the staging path the
		// error was raised against, which no longer exists.
		await expect(loader.write([kpi("new_kpi")])).rejects.toThrow(
			new RegExp(`${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/kpis/zz_unreadable\\.yaml`),
		);
		expect(existsSync(join(root, "kpis", "new_kpi.yaml"))).toBe(false);
		expect(stagingSiblings(root)).toEqual([]);
	});

	it("never reaches the commit when the fault is already in the root, so no pre-existing fault can tear a commit", async () => {
		const root = stageFixtureRoot();
		// A non-empty directory where the second id's file belongs. The reader's scan
		// selects entries by name, so a directory called `blocked.yaml` is selected
		// and then refused on read — and because the staged replica is a copy of this
		// very directory, the fault is reproduced there and caught before a single
		// rename happens. That is why a mid-loop commit failure cannot be provoked
		// from a fault that exists beforehand: it would need a fault that appears
		// after staging, which is not reproducible without a hook in `commit`.
		mkdirSync(join(root, "kpis", "blocked.yaml"));
		writeFileSync(join(root, "kpis", "blocked.yaml", "occupied"), "x");
		const before = readdirSync(join(root, "kpis")).sort();
		const loader = new ConfigLoader(root);

		await expect(loader.write([kpi("aa_first"), kpi("blocked"), kpi("zz_third")])).rejects.toThrow();

		// Nothing committed, and the root is exactly as it was, fault included.
		expect(readdirSync(join(root, "kpis")).sort()).toEqual(before);
		expect(existsSync(join(root, "kpis", "aa_first.yaml"))).toBe(false);
		expect(existsSync(join(root, "kpis", "zz_third.yaml"))).toBe(false);
		expect(stagingSiblings(root)).toEqual([]);
		// A failed write leaves no memo behind: the next `get` re-reads and reports
		// the real state of the root rather than a half-written idea of it.
		await expect(loader.get()).rejects.toThrow(/Failed to parse YAML file/);
	});

	// A commit that stops part-way needs a filesystem that refuses a rename, which a
	// process running as root would not honour.
	it.skipIf(process.getuid?.() === 0)(
		"re-derives the memo from what landed when the commit itself fails",
		async () => {
			const root = stageFixtureRoot();
			const loader = new ConfigLoader(root);
			// The memo is deliberately left unread before the write, so a later `get()`
			// cannot be answered from a value the pre-write read already held.
			chmodSync(join(root, "kpis"), 0o500);
			await expect(loader.write([kpi("new_kpi")])).rejects.toThrow();
			chmodSync(join(root, "kpis"), 0o700);

			// Nothing landed, so the memo is the pre-existing layer rather than null.
			// Proving that means proving `get()` no longer falls back to a disk read: a
			// file added after the failure is visible to a fresh reader and not to this
			// loader, which is exactly what a re-derived memo and a stale one differ on.
			writeFileSync(join(root, "kpis", "zz_added_later.yaml"), yaml.dump(kpi("zz_added_later")));
			const memo = await loader.get();
			expect(memo.kpis.map((entry) => entry.id)).toEqual(KPI_FIXTURES);
			const fresh = await new ConfigLoader(root).get();
			expect(fresh.kpis.map((entry) => entry.id)).toEqual([...KPI_FIXTURES, "zz_added_later"]);
			expect(stagingSiblings(root)).toEqual([]);
		},
	);

	it("leaves no staging directory behind after a successful commit", async () => {
		const root = stageFixtureRoot();
		await new ConfigLoader(root).write([kpi("new_kpi")]);
		expect(stagingSiblings(root)).toEqual([]);
	});
});

describe("ConfigLoader.writeDomains", () => {
	it("W1: writes the catalogue, and a fresh loader reads back exactly what landed", async () => {
		const root = stageEmptyRoot();
		const loader = new ConfigLoader(root);

		// `failed` is present and empty rather than absent: the shape mirrors `write`
		// so a caller reads both the same way, and an always-empty list is a statement
		// about this verb rather than an omission.
		expect(await loader.writeDomains([domain("comercial"), domain("soporte")])).toEqual({
			written: ["comercial", "soporte"],
			failed: [],
		});

		expect((await loader.get()).domains.map((entry) => entry.id)).toEqual(["comercial", "soporte"]);
		// A second loader, so what is asserted is the committed layout and not a cache
		// this one happens to be holding.
		expect((await new ConfigLoader(root).get()).domains.map((entry) => entry.id)).toEqual([
			"comercial",
			"soporte",
		]);
		expect(readdirSync(join(root, "domains")).sort()).toEqual(["comercial.yaml", "soporte.yaml"]);
	});

	it("W2: rejects an invalid definition and writes nothing — not even the valid sibling", async () => {
		const root = stageEmptyRoot();
		await new ConfigLoader(root).writeDomains([domain("comercial")]);
		const before = readdirSync(join(root, "domains")).sort();

		await expect(
			new ConfigLoader(root).writeDomains([domain("soporte"), domain("Not A Slug")]),
		).rejects.toThrow(/Cannot write domains: 'Not A Slug' is not a valid domain definition/);

		// The whole batch is validated before any of it is staged, so the good domain
		// in the same call did not land either. This is the difference from `write`,
		// which commits what it can and reports the rest in `failed`: a catalogue is a
		// whole, and a half-written one is a state the reader would accept.
		expect(readdirSync(join(root, "domains")).sort()).toEqual(before);
		expect((await new ConfigLoader(root).get()).domains.map((entry) => entry.id)).toEqual(["comercial"]);
	});

	it("W3: the memo picks up the catalogue while conf and kpis survive", async () => {
		const root = stageConfRoot();
		await new ConfigLoader(root).write([kpi("order_count")]);
		const loader = new ConfigLoader(root);

		expect((await loader.get()).conf).toEqual(VALID_CONF);

		await loader.writeDomains([domain("comercial"), domain("soporte")]);

		const config = await loader.get();
		expect(config.domains.map((entry) => entry.id)).toEqual(["comercial", "soporte"]);
		// Both neighbours of the key this verb writes. `conf` is carried from the memo
		// it already held; `kpis` likewise, so a catalogue commit does not read as a
		// layer rewrite to anything holding the memo.
		expect(config.conf).toEqual(VALID_CONF);
		expect(config.kpis.map((entry) => entry.id)).toEqual(["order_count"]);
		// And on disk, not only in memory: the seed file was never touched.
		expect(yaml.load(readFileSync(join(root, CONF_YAML), "utf-8"))).toEqual(VALID_CONF);
	});

	it("W4: the null memo — a cold-start write seeds conf: null and kpis: []", async () => {
		const root = stageEmptyRoot();
		const loader = new ConfigLoader(root);

		// The both-empty read throws, so the memo is still null. That makes this the
		// first verb ever called on this loader, and it is the path every first run
		// takes — which is why the `?? null` and `?? []` fallbacks below are load-bearing
		// rather than defensive.
		await expect(loader.get()).rejects.toThrow(/No KPI configuration found/);

		await loader.writeDomains([domain("comercial"), domain("soporte")]);

		const config = await loader.get();
		expect(config.conf).toBeNull();
		expect(config.kpis).toEqual([]);
		expect(config.domains.map((entry) => entry.id)).toEqual(["comercial", "soporte"]);

		// A root that does not exist is the caller's to create, not this verb's:
		// inventing one here would hide a mis-resolved path behind a fresh empty layer,
		// which is indistinguishable from a deliberate cold start.
		const absent = join(root, "..", "no-such-root");
		await expect(new ConfigLoader(absent).writeDomains([domain("x")])).rejects.toThrow(
			/Cannot write domains: configuration root .* does not exist/,
		);
		expect(existsSync(absent)).toBe(false);
	});

	it("W5: replaces the catalogue — a domain the new proposal omits does not survive", async () => {
		const root = stageEmptyRoot();
		await new ConfigLoader(root).writeDomains([domain("comercial"), domain("soporte"), domain("retail")]);

		await new ConfigLoader(root).writeDomains([domain("comercial"), domain("logistica")]);

		// The merge `write` performs per id would have left `soporte` and `retail`
		// behind, accumulating orphans across regenerations — a catalogue is a whole.
		expect(readdirSync(join(root, "domains")).sort()).toEqual(["comercial.yaml", "logistica.yaml"]);
		expect((await new ConfigLoader(root).get()).domains.map((entry) => entry.id)).toEqual([
			"comercial",
			"logistica",
		]);
	});

	it("W6: the catalogue is replaced wholesale, so a partial one is unrepresentable", async () => {
		const root = stageEmptyRoot();
		const loader = new ConfigLoader(root);
		await loader.writeDomains([domain("comercial")]);

		// The witness that the directory was *replaced* rather than merged into: the
		// commit renames the staged directory in, so the inode the path resolves to
		// changes. A merge would leave the original directory in place and the inode
		// would be the same one.
		const before = statSync(join(root, "domains")).ino;
		await loader.writeDomains([domain("comercial"), domain("soporte")]);
		expect(statSync(join(root, "domains")).ino).not.toBe(before);

		// What that buys, stated as the invariant: a reader sees the old catalogue
		// whole, nothing, or the new one whole — never a mix. So the file set after a
		// replacement is exactly the proposal, with nothing carried over.
		expect(readdirSync(join(root, "domains")).sort()).toEqual(["comercial.yaml", "soporte.yaml"]);

		// The retired copy the replacement path parks inside the staging directory goes
		// away with it, so nothing is left beside the root to clean up by hand.
		expect(stagingSiblings(root)).toEqual([]);
	});

	it("W7: write() still refuses a root with no domains — the precondition is preserved", async () => {
		const root = stageEmptyRoot();

		// Preserved, and now a bug-catcher rather than a bootstrap path: Stage A runs
		// first, so a `write` reaching a root with no catalogue means the order is wrong.
		await expect(new ConfigLoader(root).write([kpi("order_count")])).rejects.toThrow(
			/declares no domains; the domain catalogue must exist first/,
		);

		// ...and the refusal is not a new one: once the catalogue exists, `write` works
		// exactly as before, which is the whole reason this is a separate verb.
		await new ConfigLoader(root).writeDomains([domain("comercial")]);
		expect((await new ConfigLoader(root).write([kpi("order_count")])).written).toEqual(["order_count"]);
	});
});

	it("C7: getConf() returns the seed without touching the memo", async () => {
		// The two constraints, both pinned. **It reads the file**, not the memo: a root
		// holding only a seed does not load, so `get()` throws and there is no memo to
		// read — which is the only situation boot needs the seed in.
		const confOnly = stageEmptyRoot();
		copyFileSync(join(FIXTURES, CONF_YAML), join(confOnly, CONF_YAML));
		const loader = new ConfigLoader(confOnly);

		await expect(loader.get()).rejects.toThrow(/No KPI configuration found/);
		expect(loader.getConf()).toEqual(VALID_CONF);

		// **And it does not touch the memo.** A memo set from a conf-only read would stop
		// meaning "the layer this loader holds", and `writeDomains`' `kpis: []` fallback
		// is sound only while a cold-start `writeDomains` follows a both-empty *throw*.
		// Observable as: the layer still does not load afterwards.
		await expect(loader.get()).rejects.toThrow(/No KPI configuration found/);

		// Absent is `null`, the same optional contract `get()` reports — including for a
		// root that does not exist at all, since this reports what is *declared* and the
		// caller is about to create one.
		expect(new ConfigLoader(stageEmptyRoot()).getConf()).toBeNull();
		expect(new ConfigLoader(join(confOnly, "..", "no-such-root")).getConf()).toBeNull();
		// Malformed is still a throw, naming the file, exactly as a `get()` would report it.
		const broken = stageConfRoot();
		writeConf(broken, "domains:\n  count: not-a-number\n" + VALID_LLM_YAML);
		expect(() => new ConfigLoader(broken).getConf()).toThrow(/Invalid conf file '.*conf\.yaml'/);
	});

	it("W8: writeDomains takes conf from disk, so a cold start's memo is not null", async () => {
		// The second of the two places `get()` and disk disagreed about `conf`, and the
		// one `getConf()` exposed: after Stage A commits on a cold start the served memo
		// reported `conf: null` for a root whose `conf.yaml` was on disk.
		const root = stageEmptyRoot();
		copyFileSync(join(FIXTURES, CONF_YAML), join(root, CONF_YAML));
		const loader = new ConfigLoader(root);

		// A cold start: the both-empty read throws, so the memo is `null` going in.
		await expect(loader.get()).rejects.toThrow(/No KPI configuration found/);

		await loader.writeDomains([domain("comercial")]);

		// The memo now carries the seed read from disk, not `null`.
		const config = await loader.get();
		expect(config.conf).toEqual(VALID_CONF);
		// ...and the file was neither read into the layer nor altered by the commit.
		expect(yaml.load(readFileSync(join(root, CONF_YAML), "utf-8"))).toEqual(VALID_CONF);
	});

	it("W8: a root with no conf.yaml still gets conf: null", async () => {
		const root = stageEmptyRoot();
		const loader = new ConfigLoader(root);
		await expect(loader.get()).rejects.toThrow(/No KPI configuration found/);

		await loader.writeDomains([domain("comercial")]);

		// The fix reads a file that is not there, so this must still be `null` and the
		// package must still write no file to stand in for it.
		expect((await loader.get()).conf).toBeNull();
		expect(existsSync(join(root, CONF_YAML))).toBe(false);
	});

describe("conf.yaml", () => {
	it("C1: the minimum shape {domains: {count}} validates and comes back as written", async () => {
		const config = await new ConfigLoader(stageConfRoot()).get();

		// Pinned on the value the file carried rather than on a default: a reader that
		// filled the count in itself would look identical here and would ignore every
		// seed an operator ever wrote.
		expect(config.conf).toEqual(VALID_CONF);
		// Carrying the seed to the generator that acts on it is the other half of this
		// label, and belongs to the slice that adds that generator.
	});

	it("C2: `names` is genuinely optional, and is read back when it is there", async () => {
		// Absent: the committed fixture omits it, and this asserts the omission is
		// valid rather than merely tolerated.
		expect((await new ConfigLoader(stageConfRoot()).get()).conf?.domains.names).toBeUndefined();

		// Present: read verbatim, in order, and not normalised.
		const root = stageConfRoot();
		writeConf(root, seedYaml(3, ["comercial", "soporte"]));
		expect((await new ConfigLoader(root).get()).conf?.domains).toEqual({
			count: 3,
			names: ["comercial", "soporte"],
		});
	});

	it("C3: a malformed conf.yaml is rejected naming the file, at read time", async () => {
		const root = stageConfRoot();
		writeConf(root, "domains:\n  count: not-a-number\n" + VALID_LLM_YAML);

		// Named, so an operator is told which of the layer's files is wrong. And thrown
		// by `get()`, which is the only place it can be thrown: nothing downstream has
		// run, so a bad seed is caught before it could direct a paid generation run.
		await expect(new ConfigLoader(root).get()).rejects.toThrow(
			/Invalid conf file '.*conf\.yaml': domains\.count/,
		);
	});

	it("C4: an absent conf.yaml means conf is null, and the layer still loads", async () => {
		const root = stageDomainsOnlyRoot();

		const config = await new ConfigLoader(root).get();
		expect(config.conf).toBeNull();
		// Absent is a normal state, so it costs the read nothing at all — the same
		// reasoning that lets a layer with domains and no KPIs load.
		expect(config.domains).toHaveLength(1);
		expect(config.kpis).toEqual([]);
		// And the package invents no file to stand in for the one that is missing:
		// writing a default would make `conf: null` unreachable and put a second
		// source of truth for the count beside the environment.
		expect(existsSync(join(root, CONF_YAML))).toBe(false);
	});

	it("C5: count is bounded at both ends, and the boundary values are accepted", async () => {
		for (const count of [0, -1, 2.5, 10]) {
			const root = stageConfRoot();
			writeConf(root, `domains:\n  count: ${count}\n${VALID_LLM_YAML}`);
			await expect(new ConfigLoader(root).get()).rejects.toThrow(/Invalid conf file/);
		}

		// The bound is a bound and not an off-by-one: 1 and 9 are inside it, and a
		// schema that rejected either would refuse a catalogue the design allows.
		for (const count of [1, 9]) {
			const root = stageConfRoot();
			writeConf(root, `domains:\n  count: ${count}\n${VALID_LLM_YAML}`);
			expect((await new ConfigLoader(root).get()).conf?.domains.count).toBe(count);
		}
	});

	it("LLM1: the required llm section — all four roles — validates and comes back", async () => {
		const root = stageConfRoot();

		expect((await new ConfigLoader(root).get()).conf?.llm).toEqual(VALID_LLM);
		// The same read through `getConf()`, whose contract is the one boot uses on
		// the boot where the layer does not load yet.
		expect(new ConfigLoader(root).getConf()?.llm).toEqual(VALID_LLM);
	});

	it("LLM2: a missing llm section is rejected, naming the section, at read time", async () => {
		const root = stageConfRoot();
		writeConf(root, "domains:\n  count: 6\n");

		// Named at read time, not when something downstream notices: a boot that
		// reached a paid generation run with no model to call would be the most
		// expensive place this file could first be wrong.
		await expect(new ConfigLoader(root).get()).rejects.toThrow(/Invalid conf file '.*conf\.yaml': llm/);
		expect(() => new ConfigLoader(root).getConf()).toThrow(/Invalid conf file '.*conf\.yaml': llm/);
	});

	it("LLM3: a partial llm section is rejected, naming the missing role", async () => {
		const root = stageConfRoot();
		const partial = VALID_LLM_YAML.replace(/  reportWriter:\n    provider: zen\n    model: mimo-v2\.5\n/, "");
		writeConf(root, `domains:\n  count: 6\n${partial}`);

		// A conf naming three roles is a typo wearing a fourth's clothes: the missing
		// role is a rejection, not a default to be filled from somewhere.
		await expect(new ConfigLoader(root).get()).rejects.toThrow(/reportWriter/);
	});

	it("LLM4: a non-zen kpiGenerator provider is rejected, naming the rule", async () => {
		const root = stageConfRoot();
		const nonZen = VALID_LLM_YAML.replace(
			/kpiGenerator:\n    provider: zen\n/,
			"kpiGenerator:\n    provider: google\n",
		);
		writeConf(root, `domains:\n  count: 6\n${nonZen}`);

		// The conf read is the one boot-level entry point that sees this file, so the
		// refine message is checked through `getConf()` — the wrap boots does on top of it.
		expect(() => new ConfigLoader(root).getConf()).toThrow(
			'llm.kpiGenerator.provider must be "zen": the generator has one transport',
		);
	});

	it("LLM5: google and ollama are valid identities for the agent roles", async () => {
		const root = stageConfRoot();
		const mixed = VALID_LLM_YAML.replace(
			/orchestrator:\n    provider: zen\n    model: mimo-v2\.5\n/,
			"orchestrator:\n    provider: google\n    model: gemini-2.5-pro\n",
		).replace(/subagents:\n    provider: zen\n    model: mimo-v2\.5\n/, "subagents:\n    provider: ollama\n    model: llama3.2\n");
		writeConf(root, `domains:\n  count: 6\n${mixed}`);

		const conf = new ConfigLoader(root).getConf();
		expect(conf?.llm.orchestrator).toEqual({ provider: "google", model: "gemini-2.5-pro" });
		expect(conf?.llm.subagents).toEqual({ provider: "ollama", model: "llama3.2" });
	});

	it("LLM7: an optional per-role maxTokens (an integer > 0) parses and comes back", async () => {
		const root = stageConfRoot();
		const bounded = VALID_LLM_YAML.replace(
			"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n",
			"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n    maxTokens: 4096\n",
		);
		writeConf(root, `domains:\n  count: 6\n${bounded}`);

		expect(new ConfigLoader(root).getConf()?.llm.orchestrator).toEqual({
			provider: "zen",
			model: "mimo-v2.5",
			maxTokens: 4096,
		});
	});

	it("maxTokens is OPTIONAL per role: a section without it is exactly today's shape", async () => {
		// Absent = the provider's own default applies, so the pre-existing shape
		// is unchanged — the committed fixture conf carries no maxTokens at all.
		expect(new ConfigLoader(FIXTURES).getConf()?.llm).toEqual(VALID_LLM);
	});

	it("LLM8: a non-positive or fractional maxTokens is rejected, naming the field", async () => {
		for (const bad of ["0", "-5", "10.5", '"4096"']) {
			const root = stageConfRoot();
			writeConf(
				root,
				`domains:\n  count: 6\n${VALID_LLM_YAML.replace(
					"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n",
					`  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n    maxTokens: ${bad}\n`,
				)}`,
			);
			await expect(new ConfigLoader(root).get()).rejects.toThrow(/llm\.orchestrator\.maxTokens/);
			expect(() => new ConfigLoader(root).getConf()).toThrow(/llm\.orchestrator\.maxTokens/);
		}
	});

	it("LLM6: an absent conf.yaml answers null, and answers nothing about the llm section", () => {
		// The optional-side side of the contract: the schema is never reached for a
		// file that does not exist, so `null` — not a throw about a missing section —
		// is what a root without the file reports. Boot's named-throw guard is the
		// caller that reads it.
		expect(new ConfigLoader(stageDomainsOnlyRoot()).getConf()).toBeNull();
	});

	it("EMB1: an optional embeddings section parses and comes back — and absence stays valid", () => {
		// Absence first: it is the default for every conf in this suite, and the
		// pin is intentional — a future schema refactor that stripped the section
		// again could not red a conf that omits it, so this fixture proves the
		// OPTIONAL half ("no section" is a valid seed) while EMB2/EMB3 prove the
		// trust boundary on one that is present-but-wrong.
		expect(new ConfigLoader(stageConfRoot()).getConf()).toEqual(VALID_CONF);

		// Present: read verbatim, and carried by name — the bag an operator wrote,
		// not one a reader normalized, defaulted or chose a provider for.
		const root = stageConfRoot();
		writeConf(
			root,
			`domains:\n  count: 6\n${VALID_LLM_YAML}embeddings:\n  provider: ollama\n  model: embeddinggemma-2\n`,
		);
		expect(new ConfigLoader(root).getConf()?.embeddings).toEqual({
			provider: "ollama",
			model: "embeddinggemma-2",
		});
	});

	it("EMB2: an unknown embeddings provider is rejected, naming the section and the allowed value", () => {
		const root = stageConfRoot();
		writeConf(
			root,
			`domains:\n  count: 6\n${VALID_LLM_YAML}embeddings:\n  provider: google\n  model: embedding-001\n`,
		);

		// Through `getConf()`, the read path a separate process reaches via the
		// exported `readConf` too: an authoring typo cannot dress up as
		// "unconfigured" and slip into the 86 MB default the chroma client would
		// serve, so it rejects naming the section it failed on and the enum it
		// wanted.
		expect(() => new ConfigLoader(root).getConf()).toThrow(/Invalid conf file '.*conf\.yaml': embeddings\.provider.*ollama/);
	});

	it("EMB3: an empty embeddings model is rejected — the section must carry an identity", () => {
		const root = stageConfRoot();
		writeConf(root, `domains:\n  count: 6\n${VALID_LLM_YAML}embeddings:\n  provider: ollama\n  model: ""\n`);

		// A provider named with no model is half a decision: the built transport
		// would be ollama-in-shape and identity-less, so it rejects at read time
		// like any other malformed seed.
		expect(() => new ConfigLoader(root).getConf()).toThrow(/Invalid conf file '.*conf\.yaml': embeddings\.model/);
	});

	it("REP1: an optional reports section parses and comes back — and absence stays valid", () => {
		// Absence first: it is the default for every conf in this suite (the
		// committed fixture omits it), so a conf without the reports key still
		// reads back valid — and the app composes the resolver's own default.
		expect(new ConfigLoader(stageConfRoot()).getConf()).toEqual(
			expect.objectContaining({ domains: { count: 6 }, llm: VALID_LLM }),
		);

		// Present: read verbatim, carried by name — the location the operator
		// wrote, not one a reader normalized or resolved against the process.
		const root = stageConfRoot();
		writeConf(
			root,
			`domains:\n  count: 6\n${VALID_LLM_YAML}reports:\n  path: /var/agentbi/reportes\n`,
		);
		expect(new ConfigLoader(root).getConf()?.reports).toEqual({ path: "/var/agentbi/reportes" });
	});

	it("REP2: a non-string reports path is rejected, naming the dotted field", () => {
		const root = stageConfRoot();
		writeConf(root, `domains:\n  count: 6\n${VALID_LLM_YAML}reports:\n  path: 42\n`);

		// A location must be a location: a number is a typo, and a path an agent
		// will really write into cannot be guessed, so it rejects naming
		// `reports.path` at read time like every other malformed section.
		expect(() => new ConfigLoader(root).getConf()).toThrow(/Invalid conf file '.*conf\.yaml': reports\.path/);
	});

	it("PLO1: an optional plots section parses and comes back — and absence stays valid", () => {
		// Absence first: the default for every conf in this suite, so a conf
		// without the plots key still reads back valid — the resolver's derived
		// default (`<base>/plots`) is the app's own composition.
		expect(new ConfigLoader(stageConfRoot()).getConf()).toEqual(
			expect.objectContaining({ domains: { count: 6 }, llm: VALID_LLM }),
		);

		// Present: read verbatim, carried by name — the location the operator
		// wrote, not one a reader normalized or resolved against the process.
		const root = stageConfRoot();
		writeConf(
			root,
			`domains:\n  count: 6\n${VALID_LLM_YAML}plots:\n  path: /srv/agentbi/graficos\n`,
		);
		expect(new ConfigLoader(root).getConf()?.plots).toEqual({ path: "/srv/agentbi/graficos" });
	});

	it("PLO2: a non-string plots path is rejected, naming the dotted field", () => {
		const root = stageConfRoot();
		writeConf(root, `domains:\n  count: 6\n${VALID_LLM_YAML}plots:\n  path: 42\n`);

		// A location must be a location: a number is a typo, so it rejects
		// naming `plots.path` at read time like every other malformed section.
		expect(() => new ConfigLoader(root).getConf()).toThrow(/Invalid conf file '.*conf\.yaml': plots\.path/);
	});

	it("RUN1: an optional run section (slowTimeoutSec) parses and comes back — and absence stays valid", () => {
		// Absence first: the default for every conf in this suite — the stall
		// window the run-visibility watchdog scans is the SERVER's composition
		// (default 300 s), never a reader-side default.
		expect(new ConfigLoader(stageConfRoot()).getConf()).toEqual(
			expect.objectContaining({ domains: { count: 6 }, llm: VALID_LLM }),
		);

		// Present: read verbatim, carried by name.
		const root = stageConfRoot();
		writeConf(root, `domains:\n  count: 6\n${VALID_LLM_YAML}run:\n  slowTimeoutSec: 120\n`);
		expect(new ConfigLoader(root).getConf()?.run).toEqual({ slowTimeoutSec: 120 });
	});

	it("RUN2: a non-positive, fractional or non-numeric slowTimeoutSec is rejected, naming the dotted field", () => {
		for (const bad of ["0", "-5", "2.5", '"300"']) {
			const root = stageConfRoot();
			writeConf(root, `domains:\n  count: 6\n${VALID_LLM_YAML}run:\n  slowTimeoutSec: ${bad}\n`);
			expect(() => new ConfigLoader(root).getConf()).toThrow(/Invalid conf file '.*conf\.yaml': run\.slowTimeoutSec/);
		}
	});

	it("R1: readConf is the same reader getConf() delegates to — accept, absent and malformed", () => {
		// Accept: the exported function reads the SAME file with the SAME result,
		// because it is one function — `getConf()` delegates to it. Assertion is on
		// equality of the two fresh reads.
		const root = stageConfRoot();
		expect(readConf(root)).toEqual(new ConfigLoader(root).getConf());

		// Absent: `null` under both spellings.
		expect(readConf(stageDomainsOnlyRoot())).toBeNull();

		// Malformed: the SAME message, byte for byte, because there is no second
		// authority for it — the aux process that reads with this export fails
		// exactly the way the serving process would.
		const broken = stageConfRoot();
		writeConf(broken, "domains:\n  count: not-a-number\n" + VALID_LLM_YAML);
		const loaderMessage = failMessage(() => new ConfigLoader(broken).getConf());
		const standaloneMessage = failMessage(() => readConf(broken));
		expect(loaderMessage).toMatch(/Invalid conf file '.*conf\.yaml': domains\.count/);
		expect(standaloneMessage).toBe(loaderMessage);
	});
});

describe("the empty-root triage", () => {
	it("C6: the seed survives a write() — stage() carries the root file into the replica", async () => {
		const root = stageConfRoot();
		const loader = new ConfigLoader(root);

		await loader.write([kpi("order_count")]);

		// The memo after a KPI write is rebuilt from the **staged replica**, not from
		// the root and not from the previous memo. So a `stage()` that did not copy
		// `conf.yaml` would produce a replica reading as a root with no seed, `conf`
		// would come back `null`, and **the write would still succeed** — the seed
		// would be dropped from the memo silently, with the file still on disk to
		// contradict it. This is the case that makes that copy load-bearing rather
		// than tidy.
		expect((await loader.get()).conf).toEqual(VALID_CONF);
		// ...and the seed was never rewritten or moved, only read.
		expect(existsSync(join(root, CONF_YAML))).toBe(true);
		expect(yaml.load(readFileSync(join(root, CONF_YAML), "utf-8"))).toEqual(VALID_CONF);
	});

	it("E2: a root holding conf.yaml and a domain, with no KPIs, loads and reports the seed", async () => {
		const root = stageConfRoot();

		// The root file is read **by name**, and this is the case that would notice if
		// it were not. The package's scan walks one directory non-recursively, and the
		// root is never one of the two it is pointed at — so a reader that searched
		// would find nothing here, report `null`, and silently ignore every seed
		// without a single failure anywhere.
		const config = await new ConfigLoader(root).get();
		expect(config.conf).toEqual(VALID_CONF);
		expect(config.domains.map((entry) => entry.id)).toEqual(["comercial"]);
		expect(config.kpis).toEqual([]);
	});

	it("E3: the both-empty predicate is unchanged — conf.yaml alone is still an empty root", async () => {
		const root = stageEmptyRoot();
		copyFileSync(join(FIXTURES, CONF_YAML), join(root, CONF_YAML));

		// The predicate counts domains and KPIs, and a seed is neither. Had `conf.yaml`
		// loosened it, a root that had never been generated would read as a valid empty
		// layer and nothing would ever ask for a catalogue — so this throw is the
		// cold-start signal, and reading it that way is the **caller's** decision, not
		// something this package makes.
		const failure = await new ConfigLoader(root).get().then(
			() => null,
			(reason: unknown) => reason,
		);
		expect(failure).toBeInstanceOf(Error);
		expect((failure as Error).message).toContain("No KPI configuration found");
		// Not confused by the file being there: it is the both-empty error, and it
		// never names the seed as the missing thing.
		expect((failure as Error).message).not.toContain(CONF_YAML);
	});
});
