/**
 * The plot id → object-URL cache, rune-backed (module map: "Plot id → URL
 * cache + async fills"). One instance per seam; the views never touch the
 * transport, the Blob, or the extraction regex — they call `resolve` (sync
 * lookup, the value `renderMarkdown` is called with) and the state layer
 * primes itself off every incoming markdown blob.
 *
 * Responsibilities:
 * - `extractPlotIds(markdown): string[]` — the `plot:<16hex>` ids a markdown
 *   blob carries, first-appearance order, deduplicated. Bare prose tokens
 *   and `![alt](plot:<id>)` image shapes carry the SAME spelling, so one
 *   regex serves both.
 * - `fill(id): Promise<void>` — the seam's named `getPlotAsset(id)` (SVG
 *   TEXT), then Blob + `URL.createObjectURL` cache-side — never inside the
 *   seam. Errors are NOT all permanent: only the seam's `UnknownPlotError`
 *   (the 404 — an id nothing serves) is memoized as failed, so a mis-typed id
 *   stops re-fetching forever; transport failures (hiccups, 5xx, aborted
 *   fetches) leave the id fresh and retryable on the next `fill`/`prime`.
 * - `resolve(id): string | undefined` — the sync lookup over the `$state`
 *   map; rune writes on fill trigger the fill-and-upgrade re-render.
 * - `prime(markdown): void` — extraction + fire-and-forget fills, the ONE
 *   hook chat turns and report bodies call on every incoming markdown blob.
 *
 * Object URLs live for the page's lifetime (a phase-1 SPA with no re-mount
 * churn); revocation-on-unmount is deliberately not carried here.
 */

import { api } from "../api/index.js";
import { UnknownPlotError } from "../api/types.js";

export function extractPlotIds(markdown: string): string[] {
	const ids: string[] = [];
	for (const match of markdown.matchAll(/plot:([a-f0-9]{16})(?![a-f0-9])/g)) {
		const id = match[1];
		if (id !== undefined && !ids.includes(id)) {
			ids.push(id);
		}
	}
	return ids;
}

export interface PlotCache {
	/** The sync lookup the markdown pipeline resolves plot slots with. */
	resolve(id: string): string | undefined;
	/** One async fill through the seam: SVG text → Blob → object URL in the `$state` map. */
	fill(id: string): Promise<void>;
	/** Every incoming markdown blob: extract ids, kick fills (fire-and-forget). */
	prime(markdown: string): void;
}

export function createPlotCache(getPlotAsset: (id: string) => Promise<string>): PlotCache {
	const urls = $state<Record<string, string>>({});
	// Transport bookkeeping, not view state. `pending` dedupes concurrent
	// duplicates; `failed` holds ONLY definitive misses (UnknownPlotError) —
	// transport failures stay fresh, so "one fetch per id" is one fetch per
	// id per attempt window, not one fetch per zombie id.
	const pending = new Set<string>();
	const failed = new Set<string>();

	const resolve = (id: string): string | undefined => urls[id];

	const fill = async (id: string): Promise<void> => {
		if (urls[id] !== undefined || failed.has(id) || pending.has(id)) {
			return;
		}
		pending.add(id);
		try {
			const svg = await getPlotAsset(id);
			// Blob + object-URL creation stays cache-side, per the seam contract.
			urls[id] = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
		} catch (error) {
			// Definitive misses ONLY — the seam's `UnknownPlotError` (the 404: an
			// id nothing serves, e.g. a mis-typed token). Memoized so the Skeleton
			// fallback is persistent instead of re-fetching forever. Any OTHER
			// rejection (transport hiccup, 5xx, aborted fetch) is deliberately NOT
			// remembered: the id stays fresh and the next fill/prime retries.
			if (error instanceof UnknownPlotError) {
				failed.add(id);
			}
		} finally {
			pending.delete(id);
		}
	};

	const prime = (markdown: string): void => {
		for (const id of extractPlotIds(markdown)) {
			void fill(id);
		}
	};

	return { resolve, fill, prime };
}

/** The ONE instance the view/state layers compose through. */
export const plotCache: PlotCache = createPlotCache((id) => api.getPlotAsset(id));
