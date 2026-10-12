/**
 * The reports-location composition, in isolation: the conf override over the
 * resolver's derived default.
 *
 * The seams are the point — `conf` and `fallback` are parameters (the resolver
 * stays conf-blind and `main.ts` stays untestable by gate G2), and `cwd` is
 * injected so the relative case is deterministic rather than a function of
 * wherever the test runner happens to sit. Real values only: an absolute path
 * read verbatim is compared byte-for-byte, because "no normalization" is the
 * contract — a test using a plausible-looking absolute value is how an
 * accidental `normalize` gets caught.
 */

import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { ConfDefinition } from "config";
import { resolveReportsDir } from "../reports-dir";

const LLM: ConfDefinition["llm"] = {
	orchestrator: { provider: "zen", model: "m" },
	subagents: { provider: "zen", model: "m" },
	kpiGenerator: { provider: "zen", model: "m" },
	reportWriter: { provider: "zen", model: "m" },
};

describe("resolveReportsDir", () => {
	test("an absent reports section answers the fallback verbatim — no touching, no conf read", () => {
		// Both absence shapes: a root with no conf.yaml (`null`) and a conf that
		// omits the OPTIONAL section — the default is the default for both.
		expect(resolveReportsDir(null, "/fallback/reports")).toBe("/fallback/reports");
		expect(resolveReportsDir({ domains: { count: 6 }, llm: LLM }, "/fallback/reports")).toBe("/fallback/reports");
	});

	test("an absolute conf path replaces the fallback byte-identically — verbatim, never normalized", () => {
		// The shape below is deliberately imperfect: a double slash and a
		// trailing slash would both be rewritten by any `normalize`/`resolve`,
		// so this pin cannot stay green through one — exactly the point.
		const weird = "/srv/agentbi//reportes/";
		expect(resolveReportsDir({ domains: { count: 6 }, llm: LLM, reports: { path: weird } }, "/fallback/reports")).toBe(
			weird,
		);
	});

	test("a relative conf path resolves against the INJECTED cwd, not the process's", () => {
		const conf: ConfDefinition = { domains: { count: 6 }, llm: LLM, reports: { path: "informes/2025" } };
		expect(resolveReportsDir(conf, "/fallback/reports", "/op/root")).toBe(join("/op/root", "informes/2025"));
		// The injected seam is what makes this deterministic; the same call with
		// no cwd composes against the process's, the production shape.
		expect(resolveReportsDir(conf, "/fallback/reports", process.cwd())).toBe(join(process.cwd(), "informes/2025"));
	});
});
