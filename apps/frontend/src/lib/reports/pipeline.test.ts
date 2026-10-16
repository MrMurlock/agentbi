/**
 * The slice-3 reports pipeline test, on the SAME components the card's
 * report scenario pins: a `## Gráficos`-bearing report markdown, its
 * `![Gráfico](plot:<id>)` tokens extracted + FILLED through the plot cache
 * (the seam's SVG TEXT → Blob → object URLs), and `renderMarkdown` upgrading
 * the slots — the miss state is the bounded Skeleton placeholder first, the
 * resolved `<img>` once the fills land. The fixture markdown is the REAL
 * reports fixture, so smoke and tests always exercise the same bytes.
 *
 * Harness note: bun runs this suite without the svelte compiler — the `$state`
 * stub below is installed BEFORE the rune module loads (same as the other
 * state-module suites).
 */

import { describe, expect, test } from "bun:test";
// renderMarkdown's module is plain TS (marked + DOMPurify, no runes) — it may
// load before the stub; only the rune module below must wait for it.
import { renderMarkdown } from "../markdown/render.js";
import { MOCK_REPORT_MARKDOWNS, MOCK_PLOT_IDS, MOCK_PLOT_ASSETS } from "../api/mock/fixtures.js";

(globalThis as Record<string, unknown>).$state ??= <T,>(value: T): T => value;

const { createPlotCache } = await import("../state/plot-cache.svelte.js");

const REPORT_NAME = "ejecutivo-cartera-vencimientos-semana-20260928T102411Z.md";
const REPORT_MD = MOCK_REPORT_MARKDOWNS[REPORT_NAME] ?? "";
const REPORT_PLOT_ID = "0123456789abcdef";

function settle(ms = 4): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("reports pipeline · markdown → cache fills → rendered images", () => {
	test("the reports fixture carries the `![Gráfico](plot:<id>)` shape the deliverable pins", () => {
		expect(REPORT_MD).toContain("## Gráficos");
		expect(REPORT_MD).toContain(`![Gráfico](plot:${REPORT_PLOT_ID})`);
	});

	test("before the fills land, the slots are the bounded Skeleton miss — no img, token visible", () => {
		const cache = createPlotCache(async (id) => MOCK_PLOT_ASSETS[id] ?? Promise.reject(new Error(`no ${id}`)));
		const html = renderMarkdown(REPORT_MD, cache.resolve);
		expect(html).not.toContain("<img");
		expect(html).toContain(`plot:${REPORT_PLOT_ID}`); // the raw token stays readable
		expect(html).toContain("animate-pulse"); // the Skeleton styling, stated once
		expect(html).not.toContain("<svg"); // no fake chart content
	});

	test("prime → fills land → the SAME markdown renders `<img src=\"blob:…\">` with the plot id", async () => {
		const cache = createPlotCache(async (id) => MOCK_PLOT_ASSETS[id] ?? Promise.reject(new Error(`no ${id}`)));
		cache.prime(REPORT_MD);
		await settle();
		const html = renderMarkdown(REPORT_MD, cache.resolve);
		expect(html).toContain("<img");
		expect(html).toContain('src="blob:');
		expect(html).toContain(`data-plot-id="${REPORT_PLOT_ID}"`);
		expect(html).toContain('alt="Gráfico"');
		// the report's own prose structure survives the pipeline
		expect(html).toContain("<h2>Gráficos</h2>");
	});

	test("the OTHER report fixture rides the same one cache — every fixture plot resolves after a prime", async () => {
		const cache = createPlotCache(async (id) => MOCK_PLOT_ASSETS[id] ?? Promise.reject(new Error(`no ${id}`)));
		for (const name of Object.keys(MOCK_REPORT_MARKDOWNS)) {
			cache.prime(MOCK_REPORT_MARKDOWNS[name]!);
		}
		await settle();
		for (const id of MOCK_PLOT_IDS) {
			expect(cache.resolve(id)).toStartWith("blob:");
		}
	});
});
