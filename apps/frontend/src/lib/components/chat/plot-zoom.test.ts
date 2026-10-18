/**
 * The plot-zoom picker tests: the delegated target-picking only — the walk
 * over the minimal `PlotZoomNode` shape (no document, no DOM snapshot) —
 *
 * - the resolved plot img itself: src + alt + data-plot-id carried out;
 * - a plot img nested inside an anchor: the pick still returns the img
 *   (zoom wins over navigating the wrapping link — the handler
 *   preventDefaults on any non-null pick);
 * - the cache-miss placeholder: a `span.plot-slot` is NOT an img — no zoom.
 *   The miss figure (`figure.plot-slot`) rides the same rule; only resolved
 *   plots have an image to enlarge;
 * - an img WITHOUT the plot-slot class: not a plot slot, no zoom;
 * - an unrelated target (prose paragraph): null;
 * - the root boundary: a target outside the container walks to it and
 *   yields null — delegation stays local to the container.
 */

import { describe, expect, test } from "bun:test";
import { pickPlotZoom, type PlotZoomNode } from "./plot-zoom.js";

function node(
	tagName: string,
	classes: string[] = [],
	attrs: Record<string, string> = {},
	parent: PlotZoomNode | null = null,
): PlotZoomNode {
	return {
		tagName,
		classList: { contains: (name) => classes.includes(name) },
		getAttribute: (name) => attrs[name] ?? null,
		parentElement: parent,
	};
}

describe("pickPlotZoom · the delegated plot-zoom target picker", () => {
	test("the plot img itself picks src, alt and the data-plot-id", () => {
		const img = node("IMG", ["plot-slot"], {
			src: "blob:https://agentbi.test/plot-url",
			alt: "Gráfico",
			"data-plot-id": "9f8e7d6c5b4a3210",
		});
		expect(pickPlotZoom(img, null)).toEqual({
			src: "blob:https://agentbi.test/plot-url",
			alt: "Gráfico",
			plotId: "9f8e7d6c5b4a3210",
		});
	});

	test("a plot img inside an anchor still picks the img — zoom over navigation", () => {
		// Parent-first build, DOM-shaped: the anchor is the img's parent, and
		// the walk checks the img itself before climbing — so the wrapping
		// link never gets a chance to navigate over the zoom.
		const anchor = node("A", [], { href: "https://ejemplo.test/plot" });
		const img = node("IMG", ["plot-slot"], { src: "blob:x", alt: "plot", "data-plot-id": "a".repeat(16) }, anchor);
		expect(img.parentElement).toBe(anchor);
		expect(pickPlotZoom(img, null)).toEqual({
			src: "blob:x",
			alt: "plot",
			plotId: "aaaaaaaaaaaaaaaa",
		});
	});

	test("the cache-miss placeholder (span.plot-slot) does not zoom — no image to enlarge", () => {
		const chip = node("SPAN", ["plot-slot"], { "data-plot-id": "9f8e7d6c5b4a3210" });
		expect(pickPlotZoom(chip, null)).toBeNull();
	});

	test("an img without the plot-slot class is not a plot slot", () => {
		const img = node("IMG", [], { src: "https://ejemplo.test/x.png", alt: "" });
		expect(pickPlotZoom(img, null)).toBeNull();
	});

	test("an unrelated target (prose) picks nothing", () => {
		const para = node("P", [], {});
		expect(pickPlotZoom(para, null)).toBeNull();
	});

	test("the walk stops at the container root — clicks outside pick nothing, clicks inside still pick", () => {
		const root = node("DIV", ["prose"], {});
		const img = node("IMG", ["plot-slot"], { src: "blob:inside", alt: "" }, root);
		expect(img.parentElement).toBe(root);
		expect(pickPlotZoom(img, root)).toEqual({ src: "blob:inside", alt: "", plotId: null });
		const outside = node("IMG", ["plot-slot"], { src: "blob:outside", alt: "" });
		expect(pickPlotZoom(outside, root)).toBeNull();
	});
});
