/**
 * The slice-2 state-module tests for the plot cache — miss fallback, fill and
 * upgrade (the Module Map's verified-through line for this module), plus the
 * slice-5 error-policy fold-in: ONLY the seam's `UnknownPlotError` (the
 * 404 — an id nothing serves) is memoized as a permanent miss; transport
 * failures stay retryable on the next `fill`/`prime`.

 * IMPORTANT harness note: bun runs this suite WITHOUT the svelte compiler, so
 * the `.svelte.ts` module's `$state` rune resolves to a plain value holder via
 * the stub below — installed BEFORE the rune module loads. All reactive
 * behavior compiles in only under vite; here we pin the LOGIC.
 */

import { describe, expect, test } from "bun:test";
import { UnknownPlotError } from "../api/types.js";

(globalThis as Record<string, unknown>).$state ??= <T,>(value: T): T => value;

const { createPlotCache, extractPlotIds } = await import("./plot-cache.svelte.js");

describe("extractPlotIds · both pinned shapes, one regex", () => {
	test("a bare prose token and an image-shape token extract identically", () => {
		const md = "prosa plot:9f8e7d6c5b4a3210 y ![alt](plot:0123456789abcdef)";
		expect(extractPlotIds(md)).toEqual(["9f8e7d6c5b4a3210", "0123456789abcdef"]);
	});

	test("deduplicated, first-appearance order kept", () => {
		const md = "![a](plot:9f8e7d6c5b4a3210) luego plot:abcdef0123456789 y de nuevo plot:9f8e7d6c5b4a3210";
		expect(extractPlotIds(md)).toEqual(["9f8e7d6c5b4a3210", "abcdef0123456789"]);
	});

	test("17-hex and uppercase sequences are not ids; no tokens → empty", () => {
		expect(extractPlotIds("plot:9f8e7d6c5b4a32101 plot:9F8E7D6C5B4A3210 sin tokens")).toEqual([]);
		expect(extractPlotIds("texto común sin gráficos")).toEqual([]);
	});
});

describe("plot cache · resolve-over-miss + fill-and-upgrade", () => {
	test("miss: resolve is undefined before any fill, prime kicks both fills", async () => {
		const served: string[] = [];
		const cache = createPlotCache(async (id) => {
			served.push(id);
			return `<svg id="${id}"/>`;
		});
		expect(cache.resolve("9f8e7d6c5b4a3210")).toBeUndefined();
		cache.prime("![a](plot:9f8e7d6c5b4a3210) y plot:0123456789abcdef");

		// the prime fired both fills asynchronously; they settle on their own
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(served.sort()).toEqual(["0123456789abcdef", "9f8e7d6c5b4a3210"]);
		expect(cache.resolve("9f8e7d6c5b4a3210")).toStartWith("blob:");
	});

	test("fill: the seam's SVG TEXT becomes an object URL in the cache; resolve upgrades", async () => {
		const cache = createPlotCache(async (id) => `<svg id="${id}"/>`);
		await cache.fill("9f8e7d6c5b4a3210");
		const url = cache.resolve("9f8e7d6c5b4a3210");
		expect(url).toStartWith("blob:");
	});

	test("duplicates: fill twice fetches once and keeps the SAME url", async () => {
		let calls = 0;
		const cache = createPlotCache(async () => {
			calls += 1;
			return "<svg/>";
		});
		const [first, second] = await Promise.all([
			cache.fill("9f8e7d6c5b4a3210"),
			cache.fill("9f8e7d6c5b4a3210"),
		]);
		expect(first).toBeUndefined();
		expect(second).toBeUndefined();
		expect(calls).toBe(1);
		expect(cache.resolve("9f8e7d6c5b4a3210")).toStartWith("blob:");
	});

	test("definitive miss (the seam's UnknownPlotError): memoized — resolve stays undefined and nothing retries", async () => {
		let calls = 0;
		const cache = createPlotCache(async () => {
			calls += 1;
			throw new UnknownPlotError("9f8e7d6c5b4a3210");
		});
		cache.prime("plot:9f8e7d6c5b4a3210");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toBe(1);
		expect(cache.resolve("9f8e7d6c5b4a3210")).toBeUndefined();

		// A later markdown blob retries nothing: an id nothing serves cannot
		// start being served — the ONLY persistent case by design.
		cache.prime("otro blob, mismo id plot:9f8e7d6c5b4a3210");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toBe(1);
	});

	test("transport failure: NOT memoized — the next fill retries and succeeds", async () => {
		let calls = 0;
		let failing = true;
		const cache = createPlotCache(async () => {
			calls += 1;
			if (failing) throw new Error("network hiccup");
			return "<svg/>";
		});

		// First prime: the seam rejects with a transport-shaped error — the id
		// must NOT be remembered as failed.
		cache.prime("plot:9f8e7d6c5b4a3210");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toBe(1);
		expect(cache.resolve("9f8e7d6c5b4a3210")).toBeUndefined();

		// The hiccup clears; a later prime RETRIES and the fill lands.
		failing = false;
		cache.prime("otro blob, mismo id plot:9f8e7d6c5b4a3210");
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toBe(2);
		expect(cache.resolve("9f8e7d6c5b4a3210")).toStartWith("blob:");
	});

	test("transport failure: prime keeps NOT retrying while pending, and a direct fill retries too", async () => {
		let calls = 0;
		const cache = createPlotCache(async () => {
			calls += 1;
			throw new Error("5xx");
		});
		const first = cache.fill("9f8e7d6c5b4a3210");
		await first;
		// Failure deduped while pending (the gate above), fresh afterwards:
		expect(calls).toBe(1);
		expect(cache.resolve("9f8e7d6c5b4a3210")).toBeUndefined();
		// A direct fill is a fresh attempt, allowed again — retryable forever
		// until the transport heals or a definitive miss answers.
		await cache.fill("9f8e7d6c5b4a3210");
		expect(calls).toBe(2);
	});
});

describe("plot cache · the object-URL semantics the seam contract pins", () => {
	test("the created object URL wraps an image/svg+xml Blob carrying the seam's SVG text", async () => {
		const SVG = "<svg xmlns='http://www.w3.org/2000/svg'><rect/></svg>";
		const cache = createPlotCache(async () => SVG);
		await cache.fill("9f8e7d6c5b4a3210");
		const url = cache.resolve("9f8e7d6c5b4a3210");
		expect(url).toStartWith("blob:");
		// Read the SAME blob the object URL wraps — bun fetches blob: urls.
		const blob = await fetch(url!).then((response) => response.blob());
		expect(blob.type).toBe("image/svg+xml");
		expect(await blob.text()).toBe(SVG);
	});
});
