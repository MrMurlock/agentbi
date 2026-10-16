/**
 * The frontend's structural gate (curve adapted from the server's precedent,
 * `apps/server/src/__tests__/gates.test.ts`): one invariant the card states is
 * not behavioural — "only `src/lib/api` references its mock modules; everything
 * else composes through the seam's exported `api` instance" — and a claim
 * nobody runs is a comment. This suite reads the tree with `node:fs` and fails
 * loudly, so the phase-2 swap discipline ("no view or state module changes —
 * only the modules behind `AgentBIApi`") cannot drift into an aspirational
 * note: a direct `lib/api/mock/*` import anywhere else is a red suite, not a
 * code-review comment.
 *
 * It lives in `src/__tests__/` because it describes all of `src/lib` and its
 * views — a gate filed inside the code it gates would be easier to miss.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, test } from "bun:test";

/** `apps/frontend`, two levels above `src/__tests__`. */
const APP_ROOT = resolve(import.meta.dir, "..", "..");
/** Everything the gate speaks about. */
const SRC_ROOT = join(APP_ROOT, "src");
/** The seam: the ONLY directory that may say `mock` in an import path. */
const SEAM_ROOT = join(SRC_ROOT, "lib", "api");

/** Extensions a gate can find an import in. Deliberately no `.md`/.html: documents may name a thing. */
const CODE_EXTENSIONS = [".ts", ".js", ".svelte", ".mjs", ".cjs"];

/** Directories holding code this app did not author or did not ship. */
const FOREIGN_DIRS = new Set(["node_modules", ".svelte-kit", ".turbo", "build", "dist", "out", "coverage"]);

function walk(root: string): string[] {
	const all: string[] = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const full = join(root, entry.name);
		if (entry.isDirectory()) {
			if (!FOREIGN_DIRS.has(entry.name)) all.push(...walk(full));
		} else if (CODE_EXTENSIONS.some((extension) => full.endsWith(extension))) {
			all.push(full);
		}
	}
	return all.sort();
}

function isSeamFile(file: string): boolean {
	return !relative(SEAM_ROOT, file).startsWith("..");
}

function isTestFile(file: string): boolean {
	return file.endsWith(".test.ts") || file.endsWith(".test.js");
}

/** `path` as a stable, app-relative POSIX string, so a failure names a file rather than a machine. */
function rel(file: string): string {
	return relative(APP_ROOT, file).split(sep).join("/");
}

/**
 * Blank out comments, preserving line structure so reported line numbers still
 * point at the right place. GATE-1 bans the mock path as CODE, and production
 * prose legitimately explains the seam (e.g. naming where the binding lives) —
 * a dot in a doc comment is not an import edge; counting it would gag anyone
 * who documents the discipline the gate exists to enforce.
 */
function stripComments(source: string): string {
	let out = "";
	let inBlock = false;
	let inLine = false;
	let inString: '"' | "'" | "`" | null = null;
	for (let i = 0; i < source.length; i += 1) {
		const char = source[i];
		const next = source[i + 1] ?? "";
		if (inBlock) {
			if (char === "*" && next === "/") {
				inBlock = false;
				out += "  ";
				i += 1;
			} else {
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
		if (char === '"' || char === "'" || char === "`") inString = char;
		out += char;
	}
	return out;
}

/** The banned path shape: a mock-module import from outside the seam must spell `api/mock/` somewhere in it. */
const MOCK_PATH_IN_IMPORT = /api\/mock\//g;

/**
 * One ENTRY per OCCURRENCE, not per matching line (the server gate's soundness
 * rule): a two-violation line must not hide behind one. Returns `file:line`
 * site strings for every occurrence of the banned path in non-comment code.
 */
function mockPathSitesIn(source: string): string[] {
	const sites: string[] = [];
	stripComments(source)
		.split("\n")
		.forEach((line, index) => {
			const hits = line.match(MOCK_PATH_IN_IMPORT)?.length ?? 0;
			for (let occurrence = 0; occurrence < hits; occurrence += 1) {
				sites.push(`${index + 1}`);
			}
		});
	return sites;
}

/** The scanned file set, cached once per run — the gate AND its soundness case read the same list. */
const SCANNED_FILES = walk(SRC_ROOT).filter((file) => !isSeamFile(file) && !isTestFile(file));

describe("the frontend's structural gates", () => {
	/**
	 * GATE-1: no production file outside `src/lib/api` references a mock module
	 * path. The only legitimate spelling inside the seam itself is the binding
	 * (`src/lib/api/index.ts` importing `./mock/mock-api.js`) — excluded with the
	 * rest of the seam, not carved out specially, so any NEW file inside
	 * `src/lib/api` stays free to compose the mock. Everything else — views,
	 * state, markdown, hooks, routes, tests excepted — composes through the
	 * exported `api` instance from `lib/api`, exactly what the phase-2 swap
	 * replaces in one module.
	 */
	test("GATE-1: no mock-module path outside src/lib/api, outside tests", () => {
		// Anti-vacuity: a walker that found (almost) no files, or that excluded the
		// seam's own binding, would satisfy an empty search without saying anything.
		expect(SCANNED_FILES.length).toBeGreaterThan(0);
		expect(SCANNED_FILES.some((file) => file === join(SEAM_ROOT, "index.ts"))).toBe(false);

		const offenders: string[] = [];
		for (const file of SCANNED_FILES) {
			for (const line of mockPathSitesIn(readFileSync(file, "utf-8"))) {
				offenders.push(`${rel(file)}:${line}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	/**
	 * GATE-1's own counter sees every occurrence, not one per line — the same
	 * soundness pattern the server gate asserts on itself. Without this the only
	 * witness that the scanner counts two violations on one line is a human
	 * reading the pattern.
	 */
	test("GATE-1's counter: a seeded violation is detected (and a legit seam import is not)", () => {
		// One violation, one site; two on one line, two sites.
		expect(mockPathSitesIn(`import x from "../api/mock/fixtures.js";`)).toEqual(["1"]);
		expect(mockPathSitesIn(`import f from "#lib/api/mock/fixtures.js"; import r from "#lib/api/mock/run-scripts.js";`)).toEqual([
			"1",
			"1",
		]);
		// The allowed spellings the tree actually uses stay silent: the binding,
		// and relative imports INSIDE the mock module itself.
		expect(mockPathSitesIn(`import { api } from "../api/index.js";`)).toEqual([]);
		expect(mockPathSitesIn(`import { MOCK_PLOT_IDS } from "./fixtures.js";`)).toEqual([]);
		// Comments are stripped, so prose that names the seam's mock layout is
		// documentation, not a violation.
		expect(mockPathSitesIn(`// binding lives in src/lib/api (mock subdir); see index.ts`)).toEqual([]);
	});
});
