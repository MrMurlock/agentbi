/**
 * The conf mechanism's SECOND argument: conf seated in a separate root.
 *
 * Every other suite constructs `new ConfigLoader(path)` — the defaulted param —
 * so a conf-geometry mistake would read green everywhere else and surface only
 * in production, which is precisely the failure class this file exists to make
 * a TEST failure. Each case seats `conf.yaml` ONLY in the confRoot (the layer
 * root holds none), so every assertion below is red-detecting: an implementation
 * that reads conf from the layer root reports `null` where this file asserts the
 * confRoot's content.
 *
 * All four internal conf read sites are exercised: `getConf`, `get().conf`,
 * `writeDomains`' memo refresh (`conf` lands in the memo from disk, not from the
 * pre-commit memo), and `write`'s staged read (`readConfig(stagingRoot, …)`.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigLoader, type DomainDefinition, type KPIDefinition } from "..";

const CONF_CONTENT =
	"domains:\n  count: 6\nllm:\n" +
	"  orchestrator:\n    provider: zen\n    model: seeded-orchestrator\n" +
	"  subagents:\n    provider: zen\n    model: seeded-subagents\n" +
	"  kpiGenerator:\n    provider: zen\n    model: seeded-generator\n" +
	"  reportWriter:\n    provider: zen\n    model: seeded-report-writer\n";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0) {
		rmSync(dirs.pop() as string, { recursive: true, force: true });
	}
});

function tempDir(): string {
	dirs.push(mkdtempSync(join(tmpdir(), "conf-root-")));
	return dirs[dirs.length - 1] as string;
}

const DOMAIN: DomainDefinition = {
	id: "comercial",
	name: "Comercial",
	description: "Comportamiento comercial",
	responsibility: "¿Cómo va el negocio?",
};

/** A KPI the schema accepts against the catalogue above. */
const KPI: KPIDefinition = {
	id: "revenue_total",
	domain: "comercial",
	name: "Revenue",
	description: "Suma de importes",
	sqlQuery: "SELECT SUM(amount) AS revenue FROM orders",
	outputFormat: "value",
	visualizationType: "card",
};

/** A loaded layer root — a catalogue, no KPIs, and deliberately NO conf.yaml. */
function layerRoot(): string {
	const root = join(tempDir(), "kpis");
	mkdirSync(join(root, "domains"), { recursive: true });
	writeFileSync(join(root, "domains", "comercial.yaml"), yamlOf(DOMAIN));
	return root;
}

function yamlOf(domain: DomainDefinition): string {
	return `id: ${domain.id}\nname: ${domain.name}\ndescription: ${domain.description}\nresponsibility: ${domain.responsibility}\n`;
}

/** The loader under test, built once per case: layer on `layerRoot`, conf on `confRoot`. */
function twoRootLoader(layer: string, confRoot: string): ConfigLoader {
	return new ConfigLoader(layer, confRoot);
}

function seatConf(layout: string): void {
	mkdirSync(layout, { recursive: true });
	writeFileSync(join(layout, "conf.yaml"), CONF_CONTENT);
}

describe("ConfigLoader — conf seated in a separate confRoot", () => {
	test("getConf() reads the confRoot, not the layer root", async () => {
		const layer = layerRoot();
		const confRoot = tempDir();
		seatConf(confRoot);
		const conf = twoRootLoader(layer, confRoot).getConf();
		// The one assertion an old-geometry implementation fails: conf is NOT at
		// the layer root, so a read there returns null, never this content.
		expect(conf?.domains.count).toBe(6);
		expect(conf?.llm.kpiGenerator.model).toBe("seeded-generator");
	});

	test("get() reads the layer from configPath and the seed from confRoot", async () => {
		const layer = layerRoot();
		const confRoot = tempDir();
		seatConf(confRoot);
		// `existsSync(join(layer, "conf.yaml"))` is false by construction (the
		// layer builder never authors it) — that absence is what makes the assert
		// below red-detecting for a read from the wrong root.
		const config = await twoRootLoader(layer, confRoot).get();
		expect(config.domains).toHaveLength(1);
		expect(config.kpis).toHaveLength(0);
		expect(config.conf?.domains.count).toBe(6);
		expect(config.conf?.llm.orchestrator.model).toBe("seeded-orchestrator");
	});

	test("writeDomains() memo refresh reads conf from the confRoot", async () => {
		const layer = layerRoot();
		const confRoot = tempDir();
		seatConf(confRoot);
		// The read-back goes through the SAME loader: after `writeDomains`, `get()`
		// is served from the memo the method rebuilt — so the conf in it is the
		// :514 refresh's OWN product, and the assertion is red-if-mis-threaded
		// (a refresh reading `this.configPath` would memo `conf: null` against a
		// layer conf root that deliberately holds no conf.yaml). The
		// config-loader suite's defaulted-proc-path cases cover the C6 shape;
		// this file's job is the confRoot seam alone.
		const loader = twoRootLoader(layer, confRoot);
		await loader.writeDomains([DOMAIN]);
		const config = await loader.get();
		expect(config.domains).toHaveLength(1);
		expect(config.conf?.llm.subagents.model).toBe("seeded-subagents");
	});

	test("write() staged conf is read from the live confRoot, and the memo carries it", async () => {
		const layer = layerRoot();
		const confRoot = tempDir();
		seatConf(confRoot);
		const loader = twoRootLoader(layer, confRoot);
		const result = await loader.write([KPI]);

		expect(result.written).toEqual(["revenue_total"]);
		expect(result.failed).toEqual([]);
		// Read-back through the SAME loader: served from the memo `write` built —
		// the conf in it names the confRoot's seed. The staged-write path itself
		// is covered at the boot level (boot.test B14); this file's job is the
		// confRoot seam: with confRoot ≠ configPath the :405 staged read goes to
		// the live confRoot, and a mis-thread that read the layer root gets
		// `conf: null` where the layer root deliberately holds no conf.yaml.
		const config = await loader.get();
		expect(config.kpis).toHaveLength(1);
		expect(config.conf?.llm.reportWriter.model).toBe("seeded-report-writer");
		// The conf root is untouched by the write, and still reads the same.
		expect(existsSync(join(confRoot, "conf.yaml"))).toBe(true);
		const confAfter = loader.getConf();
		expect(confAfter?.llm.kpiGenerator.model).toBe("seeded-generator");
	});
});
