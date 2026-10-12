/**
 * The company-context search tool, invoked directly — no agents, no prompts, no
 * keys, no network, no infra.
 *
 * **Real engines where the claim needs one.** The Memory-vector facade ingest
 * fixture (S3's verified seam) witnesses rendering, the basename/documentId
 * sources, the excerpt budget, the score's `toFixed(2)` form with no threshold,
 * the zero-score pass-through, the empty-collection state, and the MEMORY
 * engine's own `Unknown collection` rejection mapped to the repair row (the
 * keyed equality can only match when the engine's exact template matches).
 *
 * **A fake injected `DataLayer` where the claim must not depend on any
 * engine.** The tool-side key — which raw rejection becomes the repair row and
 * which relays verbatim — is pinned against fakes throwing the exact
 * `OperationError` template and an unrecognized one. That fake is the fixtures
 * seam, not a new package export.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, jest, test } from "bun:test";
import {
	DataIntegration,
	IngestionError,
	MemoryStructuredStore,
	MemoryVectorStore,
	OperationError,
} from "data-integration";
import { COMPANY_CONTEXT_COLLECTION } from "../../../company-context";
import type { DataLayer } from "../../../data-access";
import { makeContextTools } from "../context-tools";
import { ToolInputParsingError, ToolSurfaceError } from "../errors";

/** The repair row, byte-for-byte as errors.ts composes it — the test's pinned wording. */
const REPAIR_ROW =
	"Company context is not imported. Ask the operator to run: bun run db:docs:import " +
	"(stop the server first — DuckDB is single-writer).";

const POLICY_CONTENT =
	"The company sells espresso equipment through certified regional distributors. Credit policy: " +
	"invoices are paid within thirty days, and late payments accrue interest. Warranty service is " +
	"handled by certified partners in every region.";

const CATALOG_CONTENT =
	"The product catalog lists espresso machines, grinders and roasters. Every product ships with a " +
	"two year warranty and a quick start guide.";

/** Directory fixtures created by the tests, removed in `afterEach`. */
let dir: string | undefined;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	}
});

function scaffoldCorpus(files: Record<string, string>): string {
	dir = mkdtempSync(join(tmpdir(), "context-tools-"));
	for (const [name, content] of Object.entries(files)) {
		writeFileSync(join(dir, name), content);
	}
	return dir;
}

/** The S3-verified seam: a real facade over Memory engines, factory-built like production builds it. */
function memoryHarness(): {
	data: DataIntegration;
	vector: MemoryVectorStore;
	tools: ReturnType<typeof makeContextTools>;
} {
	const vector = new MemoryVectorStore();
	const data = new DataIntegration({ engines: { vector, structured: new MemoryStructuredStore() } });
	const tools = makeContextTools(data);
	return { data, vector, tools };
}

/** Both fixture documents ingested into the shared collection, sources stamped by the importer. */
async function ingestCorpus(data: DataIntegration, corpus: string): Promise<void> {
	for (const name of ["policy.md", "catalog.md"]) {
		await data.ingestDocuments(
			{ type: "md", path: join(corpus, name) },
			{ collection: COMPANY_CONTEXT_COLLECTION },
		);
	}
}

/** Run one tool call that must fail, and yield the mapped ToolSurfaceError. */
async function failureOf(call: () => Promise<unknown>): Promise<ToolSurfaceError> {
	const reason = await call().then(
		() => null,
		(error: unknown) => error,
	);
	expect(reason).toBeInstanceOf(ToolSurfaceError);
	return reason as ToolSurfaceError;
}

/** The fake fixtures seam: a layer whose `search` is all this tool touches. Data-layer-shaped. */
function fakeLayer(search: () => Promise<unknown>): DataLayer {
	return { search } as unknown as DataLayer;
}

describe("search_company_context — the populated-corpus render (Memory engines + real facade)", () => {
	test("a matching query renders one compact line per hit: score | source basename | excerpt", async () => {
		const { data, tools } = memoryHarness();
		const corpus = scaffoldCorpus({ "policy.md": POLICY_CONTENT, "catalog.md": CATALOG_CONTENT });
		await ingestCorpus(data, corpus);

		const result = await tools.searchCompanyContext.invoke({ query: "credit policy warranty" });

		const lines = result.split("\n");
		expect(lines).toHaveLength(2);
		const policyLine = lines.find((line) => line.includes("policy.md")) as string;
		const catalogLine = lines.find((line) => line.includes("catalog.md")) as string;
		// Score first, `toFixed(2)` — order and a non-negative score, nothing comparable across engines.
		expect(policyLine).toMatch(/^(0|1)\.\d{2} \| policy\.md \| The company sells/);
		expect(catalogLine).toMatch(/^(0|1)\.\d{2} \| catalog\.md \| The product catalog/);
		// The stamped absolute path never leaks in whole — the basename IS the source column.
		expect(result).not.toContain(corpus);
	});

	test("an excerpt over the budget truncates at the cap with `…`; nothing else about the line changes", async () => {
		const { data, tools } = memoryHarness();
		// One paragraph under the 1000-char chunk size, over the 240-char excerpt cap.
		const longBody = "espresso grind dose tamp steam pour cup crema texture body clarity balance ".repeat(9);
		const corpus = scaffoldCorpus({ "long.md": longBody });
		await data.ingestDocuments(
			{ type: "md", path: join(corpus, "long.md") },
			{ collection: COMPANY_CONTEXT_COLLECTION },
		);

		const result = await tools.searchCompanyContext.invoke({ query: "espresso" });

		const line = result.split("\n").find((entry) => entry.includes("long.md")) as string;
		const [score, source, ...rest] = line.split(" | ");
		expect(score).toMatch(/^(0|1)\.\d{2}$/);
		expect(source).toBe("long.md");
		const excerpt = rest.join(" | ");
		expect(excerpt).toBe(`${longBody.slice(0, 240)}…`);
		expect(excerpt.length).toBe(241);
	});

	test("an unstamped (pathless) chunk falls back to its documentId as the source", async () => {
		const { data, tools } = memoryHarness();
		await data.ingestDocuments(
			{ type: "txt", content: "alpha beta gamma delta" },
			{ collection: COMPANY_CONTEXT_COLLECTION },
		);

		// Learn the id the actual corpus carries, then assert the tool rendered it.
		const hits = (await data.search(COMPANY_CONTEXT_COLLECTION, "alpha", { nResults: 5 })).hits;
		expect(hits).toHaveLength(1);
		const only = hits[0] as (typeof hits)[number];
		expect(only.metadata?.source).toBeUndefined();

		const result = await tools.searchCompanyContext.invoke({ query: "alpha" });
		const [score, source, ...rest] = result.split(" | ");
		expect(score).toBe("0.25"); // 1 of the document's 4 tokens, matched once — memory's token-overlap score.
		expect(source).toBe(only.documentId);
		expect(rest.join(" | ")).toBe(only.content);
	});
});

describe("nResults — the tool owns the window, the engines' defaults are never relied on", () => {
	test("unset means 5, passed explicitly to the facade; an explicit value passes through", async () => {
		const { data, tools } = memoryHarness();
		const corpus = scaffoldCorpus({ "policy.md": POLICY_CONTENT });
		const spy = jest.spyOn(data, "search");
		await data.ingestDocuments(
			{ type: "md", path: join(corpus, "policy.md") },
			{ collection: COMPANY_CONTEXT_COLLECTION },
		);

		await tools.searchCompanyContext.invoke({ query: "credit policy" });
		expect(spy.mock.lastCall?.[0]).toBe("company-context");
		expect(spy.mock.lastCall?.[2]).toEqual({ nResults: 5 });

		await tools.searchCompanyContext.invoke({ query: "credit policy", nResults: 3 });
		expect(spy.mock.lastCall?.[2]).toEqual({ nResults: 3 });
	});

	test("the schema refuses 0, 11, and 1.5 — before the facade is ever called", async () => {
		const { data, tools } = memoryHarness();
		const spy = jest.spyOn(data, "search");

		for (const nResults of [0, 11, 1.5]) {
			const refusal = await failureOf(() => tools.searchCompanyContext.invoke({ query: "q", nResults }));
			expect(refusal).toBeInstanceOf(ToolInputParsingError);
			expect(refusal.message).toContain("nResults");
		}
		expect(spy).not.toHaveBeenCalled();
	});
});

describe("input strictness — the one canonical parse", () => {
	test("a whitespace-only query is a ToolInputParsingError naming the field, never a dispatched search", async () => {
		const { data, tools } = memoryHarness();
		const spy = jest.spyOn(data, "search");

		const refusal = await failureOf(() => tools.searchCompanyContext.invoke({ query: "   \t\n" }));
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("query");
		// zod's trim runs BEFORE min(1): the trimmed emptiness is what failed.
		expect(spy).not.toHaveBeenCalled();
	});

	test("the schema is .strict(): an extra key is rejected, naming the key", async () => {
		const { tools } = memoryHarness();

		const refusal = await failureOf(() =>
			tools.searchCompanyContext.invoke({ query: "q", rowFilter: "nope" } as Record<string, unknown>),
		);
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("rowFilter");
	});

	test("a query over 500 characters is refused by the same parse", async () => {
		const { tools } = memoryHarness();

		const refusal = await failureOf(() => tools.searchCompanyContext.invoke({ query: "x".repeat(501) }));
		expect(refusal).toBeInstanceOf(ToolInputParsingError);
		expect(refusal.message).toContain("query");
	});
});

describe("the zero-score pin — weak evidence is rendered, never cut", () => {
	test("a query sharing no tokens with the corpus renders 0.00 lines as-is, with no tool-authored note", async () => {
		const { data, tools } = memoryHarness();
		const corpus = scaffoldCorpus({ "policy.md": POLICY_CONTENT, "catalog.md": CATALOG_CONTENT });
		await ingestCorpus(data, corpus);

		const result = await tools.searchCompanyContext.invoke({ query: "zzxq qqrw unheard vocabulary" });

		const lines = result.split("\n");
		expect(lines).toHaveLength(2);
		for (const line of lines) {
			// The leading 0.00 IS the weakest-evidence signal; the tool adds none of its own.
			expect(line.startsWith("0.00 |")).toBe(true);
		}
		expect(result).not.toContain("no strong match");
		expect(result).not.toContain("threshold");
	});
});

describe("the empty-collection state — reachable, and never confused with unavailability", () => {
	test("a failed import leaves the existing collection at zero docs → the calm no-matches line", async () => {
		const { data, tools } = memoryHarness();
		const corpus = scaffoldCorpus({ "empty.md": "\n\n   \n" });
		// ensureCollection ran BEFORE the extractor proved the file empty: the
		// collection exists with zero documents afterwards.
		await expect(
			data.ingestDocuments(
				{ type: "md", path: join(corpus, "empty.md") },
				{ collection: COMPANY_CONTEXT_COLLECTION },
			),
		).rejects.toBeInstanceOf(IngestionError);

		const result = await tools.searchCompanyContext.invoke({ query: "anything at all" });

		expect(result).toBe("No matches for 'anything at all' in the company-context corpus (it holds no documents).");
		// Distinct states, distinct texts: this is not the repair row.
		expect(result).not.toContain("db:docs:import");
	});
});

describe("the not-imported repair row — keyed, engine-independent where it must be", () => {
	test("(memory leg) a search before any import is the EXACT repairable row", async () => {
		const { tools } = memoryHarness();

		const refusal = await failureOf(() => tools.searchCompanyContext.invoke({ query: "foo bar" }));
		// Transitive pin: the keyed equality can only match the memory engine's
		// own message template, so this test passing means template and row agree.
		expect(refusal.message).toBe(REPAIR_ROW);
	});

	test("(fake leg, recognized) the tool-side key fires on the exact template, with no engine at all", async () => {
		const layer = fakeLayer(() => {
			throw new OperationError(`Unknown collection "${COMPANY_CONTEXT_COLLECTION}"`);
		});
		const tools = makeContextTools(layer);

		const refusal = await failureOf(() => tools.searchCompanyContext.invoke({ query: "foo bar" }));
		expect(refusal.message).toBe(REPAIR_ROW);
	});

	test("(fake leg, unrecognized) another OperationError is NOT the repair row — it relays verbatim", async () => {
		const layer = fakeLayer(() => {
			throw new OperationError("the vector engine is offline");
		});
		const tools = makeContextTools(layer);

		const refusal = await failureOf(() => tools.searchCompanyContext.invoke({ query: "foo bar" }));
		// The key cuts both ways: only the exact template is repairable text.
		expect(refusal.message).not.toBe(REPAIR_ROW);
		expect(refusal.message).toBe("the vector engine is offline");
	});

	test("(fake leg, unkeyed) an arbitrary failure relays verbatim through the same mapper", async () => {
		const layer = fakeLayer(() => {
			throw new Error("boom");
		});
		const tools = makeContextTools(layer);

		const refusal = await failureOf(() => tools.searchCompanyContext.invoke({ query: "foo bar" }));
		expect(refusal).toBeInstanceOf(ToolSurfaceError);
		expect(refusal.message).toBe("boom");
	});
});

describe("read-only is structural — a search books nothing", () => {
	test("only the facade's search is touched, and repeated calls return identical text", async () => {
		const { data, tools } = memoryHarness();
		const corpus = scaffoldCorpus({ "policy.md": POLICY_CONTENT });
		await data.ingestDocuments(
			{ type: "md", path: join(corpus, "policy.md") },
			{ collection: COMPANY_CONTEXT_COLLECTION },
		);
		const search = jest.spyOn(data, "search");
		const ingest = jest.spyOn(data, "ingestDocuments");

		const first = await tools.searchCompanyContext.invoke({ query: "credit policy" });
		const second = await tools.searchCompanyContext.invoke({ query: "credit policy" });

		expect(first).toBe(second);
		expect(search.mock.calls).toHaveLength(2);
		expect(ingest).not.toHaveBeenCalled();
	});
});
