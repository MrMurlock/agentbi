/**
 * Click-to-zoom picking for plot slots, DOM-free by structure: the walk
 * climbs a minimal node shape (`tagName`, `classList`, `getAttribute`,
 * `parentElement`) that real DOM Elements satisfy structurally, so the bun
 * test harness can exercise it without a document.
 *
 * Decision pinned here: a plot image wrapped in an anchor (markdown
 * `[![alt](plot:x)](https:…)` shapes) ZOOMS instead of navigating — the
 * handler calls `preventDefault()` whenever this picker returns a plot, so
 * the wrapping link's navigation loses to the modal. Only resolved plots
 * (an actual `img.plot-slot`) zoom; the cache-miss placeholder (a
 * `span.plot-slot` / `figure.plot-slot`, no image to enlarge) and unrelated
 * targets yield `null` and leave the click alone.
 */

export interface PlotImage {
	readonly src: string;
	readonly alt: string;
	/** The `data-plot-id` the render pipeline stamps on resolved plots, when present. */
	readonly plotId: string | null;
}

/** Minimal node the picker climbs; DOM Elements satisfy this shape. */
export interface PlotZoomNode {
	readonly tagName: string;
	readonly classList: { contains(name: string): boolean };
	getAttribute(name: string): string | null;
	readonly parentElement: PlotZoomNode | null;
}

/**
 * The plot img under `target`, or null. When `root` is given, `target` must
 * actually be inside it — the walk climbs until it answers, so a target
 * outside `root` yields null too. This keeps the delegated container the
 * only place a pick can start.
 */
export function pickPlotZoom(
	target: PlotZoomNode | null,
	root: PlotZoomNode | null = null,
): PlotImage | null {
	// Containment FIRST, before any img check: with a root given, a target
	// that is not inside it yields null even if a plot img sits on its own
	// ancestor chain outside the container.
	if (root !== null) {
		let contained = false;
		for (let ancestor: PlotZoomNode | null = target; ancestor !== null; ancestor = ancestor.parentElement) {
			if (ancestor === root) {
				contained = true;
				break;
			}
		}
		if (!contained) return null;
	}
	let node: PlotZoomNode | null = target;
	while (node !== null && node !== root) {
		if (node.tagName === "IMG" && node.classList.contains("plot-slot")) {
			return {
				src: node.getAttribute("src") ?? "",
				alt: node.getAttribute("alt") ?? "",
				plotId: node.getAttribute("data-plot-id"),
			};
		}
		node = node.parentElement;
	}
	// Reached: `null` = no plot (the walk hit the root, ran off the document,
	// or the target itself was null).
	return null;
}
