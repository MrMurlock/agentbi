/**
 * The package's dependency boundary.
 *
 * The card asserts that `kpi-generator` imports no `node:fs` and no `js-yaml`,
 * and calls that assertion verified by a test. It was not: slice 4 shipped the
 * constraint as a claim. The reason it matters is ownership, not tidiness — the
 * filesystem and the YAML layout belong to `config`, and a generator that
 * reached past it would be a second writer of the metric layer's on-disk form
 * that no single `write()` call owns.
 *
 * Read from the source rather than from `package.json`, because a declared
 * dependency and an actual import are different claims, and it is the import
 * that would breach the boundary.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

/** Production modules only: a test may of course read the filesystem. */
const SOURCE_DIR = join(import.meta.dir, "..");

/** What the generator is allowed to reach for. */
const ALLOWED_BARE_IMPORTS = new Set(["config", "data-integration", "@langchain/openai"]);

function productionFiles(): string[] {
	return readdirSync(SOURCE_DIR).filter((name) => name.endsWith(".ts"));
}

function bareImportsIn(file: string): string[] {
	const source = readFileSync(join(SOURCE_DIR, file), "utf-8");
	const patterns = [
		// `import … from "x"`, including multi-line clauses.
		/^\s*(?:import|export)[\s\S]*?from\s+"([^"]+)"/gm,
		// Side-effect imports.
		/^\s*import\s+"([^"]+)"/gm,
		// Dynamic imports. The LLM adapter is loaded this way, so a regex that reads
		// only the static forms would have declared the boundary clean while missing
		// the one dependency that is genuinely outside the workspace.
		/(?:await\s+)?import\(\s*"([^"]+)"/g,
	];
	const specifiers: string[] = [];
	for (const pattern of patterns) {
		for (const match of source.matchAll(pattern)) {
			const specifier = match[1];
			if (specifier !== undefined && !specifier.startsWith(".")) {
				specifiers.push(specifier);
			}
		}
	}
	return specifiers;
}

describe("the kpi-generator dependency boundary", () => {
	test("has production modules to check", () => {
		expect(productionFiles().length).toBeGreaterThanOrEqual(7);
	});

	test("imports nothing outside the three allowed packages", () => {
		const seen = new Set<string>();
		for (const file of productionFiles()) {
			for (const specifier of bareImportsIn(file)) {
				seen.add(specifier);
			}
		}
		// Both directions matter: a new import outside the set is a breach, and so is
		// a drop, which would mean a constraint is enforced against code that no
		// longer needs it. A tautological comparison would pass on the breach.
		expect([...seen].sort()).toEqual(["@langchain/openai", "config", "data-integration"]);
	});

	test("reaches for neither the filesystem nor the YAML serialiser", () => {
		for (const file of productionFiles()) {
			const source = readFileSync(join(SOURCE_DIR, file), "utf-8");
			expect({ file, importsFs: /"node:fs/.test(source) }).toEqual({ file, importsFs: false });
			expect({ file, importsYaml: /"js-yaml"/.test(source) }).toEqual({ file, importsYaml: false });
		}
	});

	test("writes the metric layer only through config, never around it", () => {
		// The one allowed way to touch the layer: `ConfigLoader.write` for a KPI and
		// `ConfigLoader.writeDomains` for a catalogue. Asserted on the call rather
		// than the import, because importing `config` and then writing files itself
		// would satisfy the boundary above. **Both** writers, since Stage A is a second
		// place a layer file could be written and the catalogue is the one this
		// package most wants to keep its hands off.
		const generate = readFileSync(join(SOURCE_DIR, "generate.ts"), "utf-8");
		expect(generate).toContain("configLoader.write(");
		const domains = readFileSync(join(SOURCE_DIR, "domains.ts"), "utf-8");
		expect(domains).toContain("configLoader.writeDomains(");
		// And neither reaches around it.
		for (const file of ["generate.ts", "domains.ts"]) {
			const source = readFileSync(join(SOURCE_DIR, file), "utf-8");
			expect({ file, writesFiles: /writeFileSync|appendFileSync|createWriteStream/.test(source) }).toEqual({
				file,
				writesFiles: false,
			});
		}
	});
});
