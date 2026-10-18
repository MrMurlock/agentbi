/**
 * The company-context search tool: ONE read-only record, the rag-s4 surface.
 *
 * A document search is a different responsibility from the reference-native KPI
 * surface, so this is a separate factory — not a seventh tool inside
 * `kpi-tools.ts` — and the KPI registry (`KPI_TOOL_NAMES`, `makeKpiTools`,
 * kpi-tools.test's exactly-six pins) stays byte-untouched. The record borrows
 * the surface's machinery: the `KpiTool` shape, the shared `parseToolInput`,
 * the `errors.ts` table (one new repairable row, authored THERE, not here).
 *
 * **Read-only is structural, not a promise**: the only facade call is
 * `search` — never ingest, delete, or a probe.
 *
 * **The keyed classification runs on the RAW facade rejection, before any
 * relay.** `mapToolError` rewraps a plain `OperationError` (errors.ts), so an
 * `instanceof` check after the relay is dead code; the tool calls
 * `dataLayer.search` inside its own try/catch, keys the catch to the facade's
 * exact `Unknown collection "<collection>"` message (the byte-identical
 * template both engines reject a missing collection with), and composes the
 * not-imported row in `errors.ts`. Everything else relays verbatim through the
 * same single mapper `withToolError` uses — the table's no-paraphrase rule.
 *
 * Rendering is compact text, one line per hit: `score | source | excerpt`.
 * Scores are engine-relative (memory token overlap vs chroma `1 − distance` —
 * comparable in [0,1], NOT comparable as promises), so the tool promises order
 * and a non-negative score, nothing more: `toFixed(2)`, no threshold, no
 * weak-match note — a hit whose score rounds to `0.00` is rendered as-is, and
 * the leading `0.00` is itself the weakest-evidence signal. The excerpt cap is
 * a budget, not a cutoff; it never reorders or drops anything.
 */

import { basename } from "node:path";
import { z } from "zod";
import { OperationError, type VectorSearchHit, type VectorSearchResult } from "data-integration";
import type { DataLayer } from "../../data-access";
import { COMPANY_CONTEXT_COLLECTION } from "../../company-context"; // the S3 authority; acyclic
import { type KpiTool, parseToolInput } from "./kpi-tools";
import { contextUnavailableError, mapToolError } from "./errors";

/** The excerpt's hard cap; a longer chunk truncates with `…` — budget, not a score threshold. */
const EXCERPT_CAP = 240;

/**
 * The tool-level `nResults` default, passed EXPLICITLY so both engines see the
 * identical value; the engines' own defaults (10) are never relied on.
 */
const DEFAULT_N_RESULTS = 5;

/**
 * The search tool's model-visible input: query plus an optional bounded hit
 * count. `.strict()` like its six siblings (op-schemas discipline) — converts
 * with `additionalProperties: false` instead of silently dropping a typo'd key.
 */
export const SearchContextInputSchema = z
	.object({
		query: z.string().trim().min(1).max(500),
		nResults: z.number().int().min(1).max(10).optional(),
	})
	.strict();
export type SearchContextInput = z.infer<typeof SearchContextInputSchema>;

/**
 * Build the search tool over the injected data layer — the S1/S3 collection
 * authority supplies the name; this module never restates it. One factory, one
 * tool: the whole rag-s4 surface.
 */
export function makeContextTools(dataLayer: DataLayer): { searchCompanyContext: KpiTool<string> } {
	return {
		searchCompanyContext: {
			name: "search_company_context",
			description:
				"Search the company context corpus (imported internal docs: policies, products, procedures) " +
				"and return compact scored excerpts. For background knowledge in words — numeric answers go " +
				"through the KPI tools.",
			schema: SearchContextInputSchema,
			invoke: async (raw) => {
				const input = parseToolInput(SearchContextInputSchema, raw, "search_company_context");
				let result: VectorSearchResult;
				try {
					// The RAW facade rejection is classified FIRST — mapToolError rewraps
					// a plain OperationError (errors.ts), so any check after a
					// withToolError relay is dead code. No withToolError here by design:
					// the catch below IS the relay, preserving it.
					result = await dataLayer.search(COMPANY_CONTEXT_COLLECTION, input.query, {
						nResults: input.nResults ?? DEFAULT_N_RESULTS,
					});
				} catch (error) {
					// Keyed to BOTH engines' byte-identical template: this exact facade
					// message is the not-imported state. Every other failure is relayed
					// verbatim by the same single mapper withToolError uses.
					if (
						error instanceof OperationError &&
						error.message === `Unknown collection "${COMPANY_CONTEXT_COLLECTION}"`
					) {
						throw contextUnavailableError(COMPANY_CONTEXT_COLLECTION);
					}
					throw mapToolError(error);
				}
				if (result.hits.length === 0) {
					// Reachable ONLY on an existing-but-empty collection (a failed import
					// that ensureCollection'd before its empty-chunk IngestionError): both
					// engines return ≥ 1 hit on any populated corpus, so emptiness — the
					// collection exists, zero documents — and unavailability stay two
					// states with two texts.
					return `No matches for '${input.query}' in the company-context corpus (it holds no documents).`;
				}
				return (
					// NO threshold, NO weak-match note: the leading 0.00 is the
					// weakest-evidence signal, and a cutoff would silently mutate the
					// facade's ordered result with invented engine semantics.
					result.hits.map((hit) => `${hit.score.toFixed(2)} | ${sourceOf(hit)} | ${excerptOf(hit.content)}`).join("\n")
				);
			},
		},
	};
}

/**
 * The hit's human-facing source: the basename of the stamped
 * `metadata.source` (the importer's absolute path — an absolute path is prompt
 * noise), falling back to the package's `documentId` for unstamped chunks.
 */
function sourceOf(hit: VectorSearchHit): string {
	const source = hit.metadata?.source;
	return typeof source === "string" && source.length > 0 ? basename(source) : hit.documentId;
}

/** First `EXCERPT_CAP` characters, `…` for the remainder — never the whole body. */
function excerptOf(content: string): string {
	return content.length > EXCERPT_CAP ? `${content.slice(0, EXCERPT_CAP)}…` : content;
}
