/**
 * Import composition hook tests.
 *
 * The import result must be independent of generation: any generation failure is
 * logged and reported, never propagated. These run against the generator's own
 * result type, so the hook's contract is pinned to the shape a caller actually
 * receives rather than to a parallel one.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import type { DataIntegration, DataReference } from "data-integration";
import type { ConfigLoader } from "config";
import type { GenerateKPIsResult, LLMClient } from "kpi-generator";
import { importOperationalDataWithGeneration } from "../import-composition";

function fakeReference(id: string): DataReference {
	return {
		id,
		kind: "base",
		schema: [],
		rowCount: 0,
		createdAt: "2026-09-16T00:00:00.000Z",
	};
}

const data = {} as unknown as DataIntegration;
const configLoader = {} as unknown as ConfigLoader;
const llm = {} as unknown as LLMClient;

/**
 * A stand-in for the derived database, in a temp directory.
 *
 * Without this the suite reached the *real* `apps/server/data/bi.db` through
 * `defaultDataFile()` and wrote a real `generation-marker.json` beside it — a test
 * writing to the developer's working data. Every call that reaches the trigger must
 * pass one of these.
 */
const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true });
});
function tempDataFile(): string {
	const dir = mkdtempSync(join(tmpdir(), "composition-"));
	dirs.push(dir);
	const file = join(dir, "bi.db");
	writeFileSync(file, "same bytes");
	return file;
}

function okResult(overrides: Partial<GenerateKPIsResult> = {}): GenerateKPIsResult {
	return {
		ran: true,
		written: ["revenue_by_channel"],
		skipped: [],
		llmCalls: 1,
		llmAttempts: 1,
		summary: "Generated across 1 domain(s): 1 accepted, 1 written; 0 skipped (none)",
		...overrides,
	};
}

describe("importOperationalDataWithGeneration", () => {
	test("AC-d: a throwing generation hook does not fail the import", async () => {
		const result = await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			dataFile: tempDataFile(),
			importData: async () => ({ orders: fakeReference("orders") }),
			generate: async () => {
				throw new Error("llm exploded");
			},
		});

		expect(Object.keys(result.tables)).toEqual(["orders"]);
		expect(result.generation?.written).toEqual([]);
		expect(result.generation?.summary).toContain("llm exploded");
		// A failed run is not a free run: the hook may have reached the provider, so
		// attempts is 1 even though no call completed. Counted, not merely present.
		expect(result.generation?.llmAttempts).toBe(1);
		expect(result.generation?.llmCalls).toBe(0);
	});

	test("AC-d: a run that wrote nothing does not fail the import", async () => {
		const result = await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			dataFile: tempDataFile(),
			importData: async () => ({ orders: fakeReference("orders") }),
			generate: async () =>
				okResult({
					written: [],
					skipped: [{ kind: "complex", id: "hard_one", reason: "dropped as complex after 3 attempts", attempts: 3 }],
				}),
		});

		expect(result.tables.orders).toBeDefined();
		expect(result.generation?.skipped).toHaveLength(1);
		expect(result.generation?.skipped[0]?.kind).toBe("complex");
	});

	test("returns the generation result on success", async () => {
		const result = await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			dataFile: tempDataFile(),
			importData: async () => ({ orders: fakeReference("orders") }),
			generate: async () => okResult(),
		});

		expect(result.generation?.ran).toBe(true);
		expect(result.generation?.written).toEqual(["revenue_by_channel"]);
	});

	test("a deliberate no-op is not reported as a failure", async () => {
		const result = await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			dataFile: tempDataFile(),
			importData: async () => ({ orders: fakeReference("orders") }),
			generate: async () =>
				okResult({ ran: false, written: [], llmCalls: 0, summary: "Generation skipped: 6 KPI(s) already configured" }),
		});

		expect(result.generation?.ran).toBe(false);
		expect(result.generation?.llmCalls).toBe(0);
	});

	test("skipGeneration runs the import only", async () => {
		let generated = false;
		const result = await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			dataFile: tempDataFile(),
			skipGeneration: true,
			importData: async () => ({ orders: fakeReference("orders") }),
			generate: async () => {
				generated = true;
				return okResult();
			},
		});

		expect(result.generation).toBeNull();
		expect(generated).toBe(false);
		expect(result.tables.orders).toBeDefined();
	});

	test("passes the caller's loader through, and never its own", async () => {
		let seen: { loader: unknown; hasForceOption: boolean } | undefined;
		await importOperationalDataWithGeneration({
			configLoader,
			llm,
			data,
			dataFile: tempDataFile(),
			force: true,
			importData: async () => ({ orders: fakeReference("orders") }),
			generate: async (options) => {
				seen = { loader: options.configLoader, hasForceOption: "force" in options };
				return okResult();
			},
		});

		expect(seen?.loader).toBe(configLoader);
		// `force` is consumed here, by the trigger, and deliberately does not reach the
		// generator: that package has no `force` option any more, because it has no
		// trigger. One skip path, owned in one place.
		expect(seen?.hasForceOption).toBe(false);
	});
});
