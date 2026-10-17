/**
 * The slice-2 pipeline tests: the `plot:` markdown pipeline and the pinned
 * HTML-safety posture, exactly what the card's unit-test list names —
 *
 * - the load-bearing guarantee asserted on its OWN mechanism: `<script>` (raw
 *   HTML, block or inline) never survives `renderMarkdown` via the marked
 *   instance's `renderer.html` override — DOM-FREE, byte-deterministic (the
 *   bun harness has no window, so `DOMPurify.isSupported` is false and the
 *   ride-along sanitize correctly never runs: the override IS the guarantee);
 * - the link override's DOM-free parity (fold-in 1): only `https:` and
 *   relative hrefs become anchors; every other scheme renders the label
 *   inert, asserted on the `link` override's own mechanism;
 * - token→URL rendering through `resolve` for BOTH shapes — the bare
 *   `plot:<id>` prose token AND the `![alt](plot:<id>)` image token;
 * - the T5 codespan tolerance: a code span whose ENTIRE content is exactly
 *   one token rides the plot pipeline (the historical backtick-wrapped
 *   threads); any other span — surrounding text, multiple tokens, or no
 *   token — stays literal inert `<code>`;
 * - the cache-miss fallback stated once: the raw `plot:<id>` token stays
 *   visible as plain text inside a bounded Skeleton-styled placeholder —
 *   no `<img>` rendered at all, no broken-image icon, no fake chart;
 * - non-tokens do not ride the pipeline: headings/tables/strong prose pass,
 *   17-hex or uppercase tokens stay plain text.
 */

import { describe, expect, test } from "bun:test";
import { renderMarkdown } from "./render.js";

const PLOT_ID = "9f8e7d6c5b4a3210";
const PLOT_TOKEN = `plot:${PLOT_ID}`;

/** The id carried by the VERBATIM historical thread the T5 tolerance pins (cb578d2c's tail). */
const HISTORICAL_ID = "7ea77967abb8cca0";

/** A resolver like the plot cache's: the hit url for the fixture ids, undefined otherwise. */
function resolve(id: string): string | undefined {
	if (id === PLOT_ID) return "blob:https://agentbi.test/51c2a58f-4c9e-4a71-ae6d-904b64b6b4b5";
	if (id === HISTORICAL_ID) return "blob:https://agentbi.test/historical-tail-plot";
	return undefined;
}

describe("renderMarkdown · the link renderer override (DOM-free href parity, fold-in 1)", () => {
	test("javascript:/data:/http:/mailto: markdown links render the label inert — no anchor, no href, ever", () => {
		for (const href of [
			"javascript:alert(1)",
			"JavaScript:void(0)",
			"data:text/html,<b>x</b>",
			"http://ingles.test/x",
			"mailto:peligro@test.ar",
		]) {
			const out = renderMarkdown(`mirá [la cosa](${href})`, resolve);
			expect(out).not.toContain("<a");
			expect(out.toLowerCase()).not.toContain("javascript:");
			expect(out).toContain("la cosa"); // the label survives, as inert plain text
			expect(out).not.toContain(`href=`);
		}
	});

	test("a protocol-relative //host is inert too: the browser would resolve its scheme from the page", () => {
		const out = renderMarkdown("[afuera]//host.test/x) y ya", resolve);
		expect(out).not.toContain("<a");

		const proper = renderMarkdown("[afuera](//host.test/x)", resolve);
		expect(proper).not.toContain("<a");
		expect(proper).toContain("afuera");
	});

	test("https: and genuinely relative hrefs survive as anchors", () => {
		const out = renderMarkdown(
			"[segura](https://agentbi.test/informes) y [relativa](/informes/caja.md) y [ancla](#graficos)",
			resolve,
		);
		expect(out).toContain('<a href="https://agentbi.test/informes"');
		expect(out).toContain('<a href="/informes/caja.md"');
		expect(out).toContain('<a href="#graficos"');
		// The three labels all rode their anchors.
		expect(out).toContain("segura</a>");
		expect(out).toContain("ancla</a>");
	});

	test("a report's web link (agent-output-01 T2) renders a real root-relative anchor — in-app navigation", () => {
		// The shape `write_report` composes and the redactor relays:
		// `[«título»](/reports/<name>)`, the name including `.md`. safeHref
		// lets root-relative paths through, so the answer's report reference
		// is a navigable `<a>` (client route /reports/[name]), not inert text.
		const NAME = "ejecutivo-ventas-20250101T000000Z.md";
		const out = renderMarkdown(`Respuesta: [Reporte Ejecutivo Ventas](/reports/${NAME})`, resolve);
		expect(out).toContain(`<a href="/reports/${NAME}"`);
		expect(out).toContain("Reporte Ejecutivo Ventas</a>");
		// Not swallowed by the plot pipeline or the HTML override: one anchor, escaped label.
		expect(out).not.toContain("plot:");
	});

	test("the md-link inertness composes with the existing raw-HTML case: scheme payloads cannot leak through either shape", () => {
		const out = renderMarkdown(
			'[texto](javascript:alert(2)) y <a href="javascript:void(0)">crudo</a>',
			resolve,
		);
		expect(out).not.toContain("<a"); // md link inert,
		expect(out).not.toContain("javascript:"); // raw html override empty — no scheme string survives either
		expect(out).toContain("texto");
	});
});

describe("renderMarkdown · the load-bearing HTML guarantee (renderer.html override)", () => {
	test("a raw <script> block renders inert: no tag, no body, at all", () => {
		const out = renderMarkdown("<script>alert(1)</script>", resolve);
		expect(out).not.toContain("<script");
		expect(out).not.toContain("<SCRIPT");
		expect(out.toLowerCase()).not.toContain("alert(1)");
	});

	test("an inline <script> inside prose loses its tags — the payload degrades to inert text", () => {
		const out = renderMarkdown(`Honest prose ${PLOT_TOKEN} and <script>alert(1)</script> tail.`, resolve);
		expect(out.toLowerCase()).not.toContain("<script");
		// No raw tag ever survives, so nothing carries or executes the payload —
		// the text between tags remains as plain, inert text.
		expect(out.toLowerCase()).not.toMatch(/<[^>]*alert\(1\)/);
		// The rest of the paragraph survives around the inert tags.
		expect(out).toContain("Honest prose");
		expect(out).toContain("tail.");
	});

	test("other raw-HTML payloads are inert too: iframe, img onerror, event-handler prose", () => {
		const out = renderMarkdown(
			'<iframe src="https://evil.test"></iframe>\n\n<img src=x onerror="alert(1)">\n\ntext <a href="javascript:void(0)">link</a>',
			resolve,
		);
		expect(out).not.toContain("<iframe");
		expect(out).not.toContain("<img");
		expect(out).not.toContain("onerror");
		expect(out).not.toContain("javascript:");
	});

	test("prose markdown still renders: headings, tables, emphasis, code spans", () => {
		const out = renderMarkdown(
			"# Título\n\n**negrita** y *itálica* y `código`.\n\n| a | b |\n|---|---|\n| 1 | 2 |",
			resolve,
		);
		expect(out).toContain("<h1>");
		expect(out).toContain("<strong>");
		expect(out).toContain("<em>");
		expect(out).toContain("<code>");
		expect(out).toContain("<table");
		expect(out).toContain("<td>");
	});

	test("blocked HTML does not corrupt the surrounding structure", () => {
		const out = renderMarkdown("# Antes\n\n<div>era html</div>\n\n## Después", resolve);
		expect(out).toContain("<h1>Antes</h1>");
		expect(out).toContain("<h2>Después</h2>");
		expect(out).not.toContain("<div>");
	});
});

describe("renderMarkdown · the plot token pipeline", () => {
	test("image shape hit — `![alt](plot:<id>)` renders an img with the RESOLVED url", () => {
		const out = renderMarkdown(`Gráfico: ![Ventas por región](${PLOT_TOKEN})`, resolve);
		expect(out).toContain(`<img`);
		expect(out).toContain(
			'src="blob:https://agentbi.test/51c2a58f-4c9e-4a71-ae6d-904b64b6b4b5"',
		);
		expect(out).toContain('alt="Ventas por región"');
		expect(out).toContain(`data-plot-id="${PLOT_ID}"`);
	});

	test("image shape MISS — the raw token stays visible inside a bounded Skeleton-styled box, never an img", () => {
		const UNKNOWN = "0123456789abcdef";
		const out = renderMarkdown(`Gráfico: ![Ventas](plot:${UNKNOWN})`, () => undefined);
		expect(out).not.toContain("<img");
		expect(out).toContain(`plot:${UNKNOWN}`); // the token stays readable
		expect(out).toContain("data-plot-id"); // the bounded placeholder box
		expect(out).toContain("animate-pulse"); // the Skeleton styling, stated once here
		// No fake chart content rides the miss.
		expect(out).not.toContain("<svg");
	});

	test("bare prose token hit — renders the chart inline too", () => {
		const out = renderMarkdown(`El comparativo por región: ${PLOT_TOKEN}.`, resolve);
		expect(out).toContain("<img");
		expect(out).toContain(
			'src="blob:https://agentbi.test/51c2a58f-4c9e-4a71-ae6d-904b64b6b4b5"',
		);
		expect(out).toContain(`data-plot-id="${PLOT_ID}"`);
	});

	test("bare prose token MISS — the inline Skeleton chip keeps the raw token visible", () => {
		const UNKNOWN = "1234567890abcdef";
		const out = renderMarkdown(`El comparativo: plot:${UNKNOWN}.`, () => undefined);
		expect(out).not.toContain("<img");
		expect(out).toContain(`plot:${UNKNOWN}`);
		expect(out).toContain("animate-pulse");
	});

	test("both shapes ride the SAME resolve — one cache, one pipeline", () => {
		let calls = 0;
		const counting = (id: string): string | undefined => {
			calls += 1;
			return resolve(id);
		};
		renderMarkdown(`![a](${PLOT_TOKEN}) y ${PLOT_TOKEN}`, counting);
		expect(calls).toBe(2);
	});

	test("17-hex and uppercase sequences are NOT plot tokens — they stay plain text", () => {
		const out = renderMarkdown(
			"un plot:9f8e7d6c5b4a32101 y otro plot:9F8E7D6C5B4A3210 aquí",
			resolve,
		);
		expect(out).toContain("plot:9f8e7d6c5b4a32101");
		expect(out).toContain("plot:9F8E7D6C5B4A3210");
		expect(out).not.toContain("<img");
	});

	test("T5 tolerance — the VERBATIM historical tail (backtick-wrapped token) renders the plot slot, not <code>", () => {
		const out = renderMarkdown(
			"- **Valor de Inventario por Bodega/Tienda** — `plot:" + HISTORICAL_ID + "`",
			resolve,
		);
		expect(out).toContain("<img");
		expect(out).toContain('src="blob:https://agentbi.test/historical-tail-plot"');
		expect(out).toContain(`data-plot-id="${HISTORICAL_ID}"`);
		expect(out).not.toContain("<code>");
	});

	test("T5 tolerance — a code span holding ONLY one miss id renders the Skeleton chip, not code", () => {
		const UNKNOWN = "fedcba0987654321";
		const out = renderMarkdown("`plot:" + UNKNOWN + "`", () => undefined);
		expect(out).not.toContain("<img");
		expect(out).not.toContain("<code>");
		expect(out).toContain(`plot:${UNKNOWN}`); // the token stays readable
		expect(out).toContain("data-plot-id");
		expect(out).toContain("animate-pulse"); // the Skeleton styling
	});

	test("codespan with surrounding text INSIDE the span stays literal code — no trimming leniency, no partial matches", () => {
		const out = renderMarkdown("usa `" + PLOT_TOKEN + " y más` literalmente", resolve);
		expect(out).toContain("<code>");
		expect(out).not.toContain("<img");
	});

	test("a code span holding MORE than one plot token stays literal code (no search inside spans)", () => {
		const out = renderMarkdown("`plot:9f8e7d6c5b4a3210 plot:0123456789abcdef`", resolve);
		expect(out).toContain("<code>");
		expect(out).not.toContain("<img");
	});

	test("token-prefixed content stays code too — `ls plot:<id>` is honest literal text", () => {
		const out = renderMarkdown("`ls plot:9f8e7d6c5b4a3210`", resolve);
		expect(out).toContain("<code>");
		expect(out).not.toContain("<img");
	});

	test("plain code spans with no token are untouched", () => {
		const out = renderMarkdown("`código` y `foo`", resolve);
		expect(out).toContain("<code>código</code>");
		expect(out).toContain("<code>foo</code>");
		expect(out).not.toContain("<img");
	});

	test("synchronicity discipline: the result is a string built with no await and stable across calls", () => {
		const one = renderMarkdown(`x ${PLOT_TOKEN}`, resolve);
		const two = renderMarkdown(`x ${PLOT_TOKEN}`, resolve);
		expect(one).toBe(two);
	});
});
