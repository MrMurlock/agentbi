/**
 * The server's structural gates.
 *
 * Several invariants the card states are not behavioural — "one `ConfigLoader`
 * per process", "no test reaches the entry point", "the app owns no global reset
 * for its instances" — and a claim nobody can run is a comment. These cases are
 * the runnable form: they read the tree with `node:fs` and fail loudly, so the
 * claim and the code cannot drift apart without a red suite.
 *
 * They live in `src/__tests__/` and not under `src/services/__tests__/` because
 * they describe the whole of `src/`, and `src/services/` is deleted by the card's
 * last slice — a gate suite filed inside the code it gates would go with it.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, test } from "bun:test";

/** `apps/server`, two levels above `src/__tests__`. */
const APP_ROOT = resolve(import.meta.dir, "..", "..");
/** Everything G1 and G3 speak about. */
const SRC_ROOT = join(APP_ROOT, "src");
/** The entry point no test may reach, and whose `import.meta.main` guard goes away. */
const MAIN_ENTRY = join(SRC_ROOT, "main.ts");

/**
 * Directories holding code this app did not author. A walk that included them
 * would make a gate report on files nobody here wrote — the Prisma client is
 * generated into the source tree, and `node_modules` is a dependency. Excluding
 * `generated` is what keeps G1 a statement about the app's own runtime paths
 * rather than about Prisma's.
 */
const FOREIGN_DIRS = new Set(["node_modules", "generated", ".turbo", "data", "dist", "out", "coverage"]);

/** Extensions a gate can find a symbol in. Deliberately no `.md`: a document may name a deleted thing. */
const CODE_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"];

/**
 * The global service reset the app must never get back — G4's subject.
 *
 * Assembled rather than written out, because a gate that greps for an identifier
 * is itself a file containing that identifier: spelled in full it would fail on
 * its own source, and the two available fixes are both bad — excluding this file
 * from its own scan carves an exception and lets a real reset in through it, and
 * deleting the mention leaves the gate unexplained. The name still appears in the
 * test's own label, so the runner's output is unaffected.
 */
const GLOBAL_SERVICE_RESET = ["reset", "Services", "ForTests"].join("");

function walk(root: string, keep: (file: string) => boolean): string[] {
	const found: string[] = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const full = join(root, entry.name);
		if (entry.isDirectory()) {
			if (!FOREIGN_DIRS.has(entry.name)) {
				found.push(...walk(full, keep));
			}
		} else if (keep(full)) {
			found.push(full);
		}
	}
	return found.sort();
}

function hasCodeExtension(file: string): boolean {
	return CODE_EXTENSIONS.some((extension) => file.endsWith(extension));
}

/** `path` as a stable, repo-relative POSIX string, so a failure names a file rather than a machine. */
function rel(file: string): string {
	return relative(APP_ROOT, file).split(sep).join("/");
}

function isTestFile(file: string): boolean {
	return relative(SRC_ROOT, file).split(sep).includes("__tests__");
}

/**
 * Blank out every comment, **preserving line structure** so reported line numbers
 * still point at the right place.
 *
 * Needed because G3 asks for **call sites** and a line inside a block comment is not
 * one. `boot.ts` quotes the card's own boot order in its header, and that listing
 * contains the token — so a gate that counted mentions would report two loaders for
 * this repository where there is one, and would have been *wrong* rather than strict.
 *
 * G1 is deliberately **not** filtered this way: it bans the accessor as *text*,
 * because the fragility it guards is a path that depends on this file's location and
 * naming it in production prose invites the spelling back.
 */
function stripComments(source: string): string {
	let out = "";
	let inBlock = false;
	let inLine = false;
	let inString: '"' | "'" | "`" | null = null;
	for (let i = 0; i < source.length; i += 1) {
		const char = source[i] as string;
		const next = source[i + 1] ?? "";
		if (inBlock) {
			if (char === "*" && next === "/") {
				inBlock = false;
				out += "  ";
				i += 1;
			} else {
				// A newline is kept so every following line keeps its number.
				out += char === "\n" ? "\n" : " ";
			}
			continue;
		}
		if (inLine) {
			if (char === "\n") {
				inLine = false;
				out += char;
			} else {
				out += " ";
			}
			continue;
		}
		if (inString !== null) {
			out += char;
			if (char === inString && source[i - 1] !== "\\") inString = null;
			continue;
		}
		if (char === "/" && next === "*") {
			inBlock = true;
			out += "  ";
			i += 1;
			continue;
		}
		if (char === "/" && next === "/") {
			inLine = true;
			out += "  ";
			i += 1;
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			inString = char;
		}
		out += char;
	}
	return out;
}

/**
 * One entry per **occurrence**, not per matching line.
 *
 * That distinction is the whole difference between a sound gate and a reassuring
 * one. `const r = ok ? registry.publish(a) : registry.publish(b);` is **two** call
 * sites on one line; a per-line test reports one, and G3 then passes on a tree that
 * has two. Counting occurrences is what makes the count a count.
 */
function sitesOutsideTests(pattern: RegExp, options: { codeOnly?: boolean; skipLine?: RegExp } = {}): string[] {
	const sites: string[] = [];
	// Global, so `matchAll` yields every occurrence rather than stopping at the first.
	const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
	for (const file of walk(SRC_ROOT, hasCodeExtension)) {
		if (isTestFile(file)) continue;
		const source = readFileSync(file, "utf-8");
		(options.codeOnly === true ? stripComments(source) : source)
			.split("\n")
			.forEach((line, index) => {
				// A whole-line exclusion, used for **declarations**: a line that is a
				// method signature is not a call, and a signature never carries two.
				if (options.skipLine?.test(line) === true) return;
				const hits = line.match(global)?.length ?? 0;
				for (let occurrence = 0; occurrence < hits; occurrence += 1) {
					sites.push(`${rel(file)}:${index + 1}`);
				}
			});
	}
	return sites;
}

/**
 * A statement that only names types is erased before the module runs, so an edge
 * through it cannot import the entry point. Following it would report a hazard
 * that cannot fire — and at the last slice, where `import type { … } from
 * "../boot"` is exactly the kind of line a test wants, it would report one that
 * does not exist. `import { type X }` is *not* type-only and is still followed.
 */
const TYPE_ONLY_STATEMENT = /^\s*(?:import|export)\s+type\b/;

/** The same three forms `surface.test.ts` reads, for the same reason. */
const IMPORT_PATTERNS = [
	// `import … from "x"`, including a multi-line clause, and `export … from "x"`.
	/^\s*(?:import|export)[\s\S]*?from\s+"([^"]+)"/gm,
	// Side-effect imports.
	/^\s*import\s+"([^"]+)"/gm,
	// Dynamic imports: loaded at runtime, so the static forms alone would miss a real edge.
	/(?:await\s+)?import\(\s*"([^"]+)"/g,
];

function runtimeSpecifiersIn(file: string): string[] {
	const source = readFileSync(file, "utf-8");
	const specifiers: string[] = [];
	for (const pattern of IMPORT_PATTERNS) {
		for (const match of source.matchAll(pattern)) {
			const specifier = match[1];
			if (specifier !== undefined && !TYPE_ONLY_STATEMENT.test(match[0])) {
				specifiers.push(specifier);
			}
		}
	}
	return specifiers;
}

/**
 * A relative specifier resolved to a file, or null when it names something
 * outside the app: a bare specifier is a package, and no workspace package can
 * reach `src/main.ts` from here. `main.ts` is reachable only through a
 * relative edge, which is why this returns null rather than searching wider.
 */
function resolveRelative(fromFile: string, specifier: string): string | null {
	if (!specifier.startsWith(".")) return null;
	const base = resolve(dirname(fromFile), specifier);
	for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

/**
 * The shortest import chain from any root to `target`, breadth-first so a breach
 * names the edge that made it. `edges` is reported whether or not the target was
 * found, because "followed no edges at all" is the failure a green gate must not
 * be able to hide behind.
 */
function firstChainTo(roots: string[], target: string): { chain: string[] | null; edges: number } {
	const queue: string[][] = roots.map((root) => [root]);
	const seen = new Set(roots);
	let edges = 0;
	while (queue.length > 0) {
		const chain = queue.shift();
		if (chain === undefined) break;
		const file = chain[chain.length - 1] as string;
		for (const specifier of runtimeSpecifiersIn(file)) {
			const next = resolveRelative(file, specifier);
			if (next === null || seen.has(next)) continue;
			edges += 1;
			if (next === target) return { chain: [...chain, next], edges };
			seen.add(next);
			queue.push([...chain, next]);
		}
	}
	return { chain: null, edges };
}

function describeChain(chain: string[]): string {
	return chain.map(rel).join(" -> ");
}

/** G1's subject: every accessor of `import.meta`, since the fragility is the cwd-relative path itself. */
const IMPORT_META_SITE = /import\.meta\./;
/** G3's two subjects — the loader's construction and the registry's one publication. */
const CONFIG_LOADER_SITE = /new\s+ConfigLoader\b/;
/**
 * A `publish` **call site**, not a declaration of one.
 *
 * The card asks for "one `publish` call site", and both halves of that matter.
 *
 * The **pattern** matches every `publish(`; the **line exclusion** is what tells a
 * declaration from a call. A declaration here is a method signature — `publish(services:
 * Services): void` — which *starts the line* and is closed by `)` and then `:`. A call
 * never does: it is preceded by an expression, and its `)` is followed by `;`, `,`,
 * `)` or the end of the statement.
 *
 * An earlier version discriminated with a lookahead on `)\s*:` **inside the pattern**,
 * and that was wrong twice. It rejected a call in the first arm of a ternary — whose
 * `)` is followed by ` : ` — and, combined with counting lines rather than
 * occurrences, it reported the ternary's two call sites as **one**. The gate stayed
 * green on a tree that had two.
 */
const PUBLISH_SITE = /\bpublish\s*\(/;
/** A line that only *declares* `publish` — anchored, so a call is never excluded. */
const PUBLISH_DECLARATION = /^\s*(?:(?:public|private|protected)\s+)?(?:async\s+)?publish\s*\([^)]*\)\s*:/;

describe("the server's structural gates", () => {
	/**
	 * G1: no `import.meta.` in `src/` outside `__tests__` — `import.meta.url`,
	 * `.main` and `.env` alike, because the fragility is the cwd-relative path
	 * and not any one accessor of it.
	 *
	 * **Green as of the slice that deleted the boot pipeline's predecessor.** It
	 * was written pending and measured rather than red: the resolver took two of
	 * the four sites (`config-path.ts` went with it, and `import-ops-data.ts` now
	 * takes its paths from the resolver), leaving `main.ts`'s `import.meta.main`
	 * guard and the (now-deleted) marker module's `import.meta.url`. Both died with
	 * the mechanism they served — the guard because `boot` is now called at module top
	 * level, the marker module because the fingerprint it recorded is gone.
	 *
	 * It is no longer skipped, so **a failure here is a real regression**: an
	 * `import.meta.` in production code is a path that depends on the process's cwd
	 * or on this file's own location.
	 */
	test("G1: no import.meta. outside __tests__", () => {
		expect(sitesOutsideTests(IMPORT_META_SITE)).toEqual([]);
	});

	/**
	 * G2: no test file transitively imports `src/main.ts`. The hazard is the
	 * module's *evaluation*, not its text: today `main.ts` guards itself with
	 * `import.meta.main`, but the guard is what the last slice deletes, and an
	 * import chain is exactly what would then run the whole boot — real DuckDB,
	 * a real ChromaDB heartbeat, and this repository's only automated tripwire
	 * turned infra-dependent.
	 */
	test("G2: no test file transitively imports src/main.ts", () => {
		const testFiles = walk(SRC_ROOT, (file) => file.endsWith(".ts") && isTestFile(file));
		expect(existsSync(MAIN_ENTRY)).toBe(true);
		// The walk below answers "nothing imports the entry point", which a walker
		// that found no suites and followed no edges would also answer. Both numbers
		// are asserted so the gate cannot go green by failing to look.
		expect(testFiles.length).toBeGreaterThan(0);

		const { chain, edges } = firstChainTo(testFiles, MAIN_ENTRY);
		expect(chain === null ? "no test reaches the entry point" : describeChain(chain)).toBe(
			"no test reaches the entry point",
		);
		expect(edges).toBeGreaterThan(0);
	});

	/**
	 * G3: exactly one `new ConfigLoader` and one `publish` call site outside
	 * `__tests__`, so "one `ConfigLoader` per process" rests on two call sites
	 * instead of on a convention. Nothing in a test file can construct one: the
	 * suites substitute their own instances.
	 *
	 * **Green as of the slice that landed `boot`.** It was pending and measured
	 * while it was written: the tree had **2** `new ConfigLoader` sites and **0**
	 * `publish` call sites, because the registry's interface and its factory
	 * *declare* `publish` and nothing called it until `boot` did. Both counts are
	 * now one, and the second loader went when the import CLI stopped owning one.
	 */
	test("G3: one new ConfigLoader and one publish call site", () => {
		expect({
			configLoader: sitesOutsideTests(CONFIG_LOADER_SITE, { codeOnly: true }),
			publish: sitesOutsideTests(PUBLISH_SITE, {
				codeOnly: true,
				skipLine: PUBLISH_DECLARATION,
			}),
		}).toEqual({ configLoader: [expect.any(String)], publish: [expect.any(String)] });
	});

	test("G3's own counter sees every occurrence, not one per line", () => {
		// The soundness of the gate above, asserted on the gate itself. Without this the
		// only witness that a ternary's two call sites are counted is a human reading the
		// pattern, and the previous version of it was wrong in exactly that way.
		const counted = (line: string, skip?: RegExp) => {
			const global = /\bpublish\s*\(/g;
			return (skip?.test(line) === true ? 0 : (line.match(global)?.length ?? 0));
		};

		// Two call sites, one line, and both are real.
		expect(counted("const r = ok ? registry.publish(a) : registry.publish(b);")).toBe(2);
		// A declaration is not a call — and the exclusion is anchored, so it cannot
		// swallow a call that happens to end in `): `.
		expect(counted("\t\tpublish(services: Services): void {", PUBLISH_DECLARATION)).toBe(0);
		expect(counted("\t\tregistry.publish({ dataLayer, configLoader });")).toBe(1);
		// A nested call is still one call site at the outer level.
		expect(counted("\t\tpublish(makeInstances(a));\n")).toBe(1);
	});

	/**
	 * G4: the global service reset (named in `GLOBAL_SERVICE_RESET`) does not
	 * exist anywhere. Isolation comes from a registry the caller supplies —
	 * `boot(deps, registry = servicesModule)` — so a test-supplied registry needs
	 * no reset, and a global reset is the escape hatch that would let a test reach
	 * for the production instance. Its absence is what makes the real registry
	 * safe to publish into, which is the case that closes the last gap in the
	 * "enforced, by tests" claim.
	 */
	test(`G4: ${GLOBAL_SERVICE_RESET} does not exist anywhere`, () => {
		const scanned = walk(APP_ROOT, hasCodeExtension);
		// Same anti-vacuity guard: an empty file list would satisfy the search below.
		expect(scanned.length).toBeGreaterThan(0);

		const banned = new RegExp(`\\b${GLOBAL_SERVICE_RESET}\\b`);
		const offenders: string[] = [];
		for (const file of scanned) {
			readFileSync(file, "utf-8")
				.split("\n")
				.forEach((line, index) => {
					if (banned.test(line)) offenders.push(`${rel(file)}:${index + 1}`);
				});
		}
		expect(offenders).toEqual([]);
	});
});
