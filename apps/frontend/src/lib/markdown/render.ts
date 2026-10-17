/**
 * Markdown → safe HTML, SYNCHRONOUS and DOM-free. Chat prose and report bodies
 * render through here and nowhere else — a view never `{@html rawMd}`s a raw
 * markdown blob.
 *
 * The LOAD-BEARING guarantee is the marked instance's `renderer.html`
 * override: raw HTML — block tags and inline tags — renders inert (empty
 * output), so `<script>`, `<iframe>` and friends never survive
 * `renderMarkdown` in ANY environment (DOM or not, SSR or client — the
 * renderer does no DOM work). The unit test in `render.test.ts` asserts
 * exactly this mechanism. DOMPurify is client-side defense-in-depth ONLY: it
 * is consulted just when `DOMPurify.isSupported` (it has no usable default
 * instance without a browser window — the bun test harness rides this branch)
 * and must never be the sole guarantee.
 *
 * The plot pipeline rides the same instance, three pinned shapes:
 *
 * - `![alt](plot:<id>)` — image-shape, handled by the `image` renderer override;
 * - a bare `plot:<id>` in prose — handled by a custom inline `plotToken`
 *   extension tokenizer marking marks consumes directly;
 * - a code span whose ENTIRE content is exactly one `plot:<id>` token — the
 *   historical answers' backtick-wrapped spelling, taught by the orchestrator
 *   prompt's own example (agent-output-01 T5; old threads read back through
 *   the pipeline forever) — handled by a narrow `codespan` renderer override
 *   over the same token path. RENDERER SEMANTICS CHANGE, stated here: a code
 *   span that is nothing but a plot token is not code by intent — it renders
 *   the plot slot (miss → the Skeleton chip). The rule is deliberately
 *   narrow, DOM-free: `token.text` matching the anchored whole-span regex,
 *   the whole span, no trimming; every OTHER code span — surrounding text
 *   inside the backticks, multiple tokens, or no token — returns `false`
 *   and rides marked's default escaping. "Code spans are safe by
 *   construction" therefore still holds: the override can only ever emit the
 *   same escaped `renderPlotToken` output the bare-token path emits, never
 *   the span's raw content.
 *
 * The `link` renderer override holds hrefs to the same DOM-free guarantee
 * parity as `renderer.html` (fold-in 1, pinned in the card): only `https:` and
 * genuinely relative hrefs survive into anchors; any other scheme —
 * `javascript:`, `data:`, `http:`, `mailto:` … — renders the link's label as
 * inert plain text, no `<a>` at all. Like the html override this is asserted
 * without a DOM; DOMPurify's URI filter remains client-side defense-in-depth,
 * never the guarantee.
 *
 * `resolve` is a plain lookup over the pre-populated id→URL cache the state
 * layer owns (`lib/state/plot-cache.svelte.ts`); the function is synchronous
 * by design — no transport, no await. A cache miss leaves the raw
 * `plot:<id>` token visible inside a bounded Skeleton-styled placeholder,
 * transient while the fill lands; the fill-triggered re-render upgrades it in
 * place (rune writes in the cache). Mis-typed or unknown ids are the only
 * persistent misses.
 */

import DOMPurify from "dompurify";
import { Marked, type Tokens } from "marked";

/** A resolved-plot lookup: the object URL for `plot:<id>`, or undefined while it is uncached. */
export type PlotResolver = (id: string) => string | undefined;

/**
 * `plot:<16 hex>` — exactly the token the orchestrator's answers are pinned to
 * spell. [pointer · apps/server/src/agents/prompts/orchestrator.md:10 and
 * docs/stories/plot-tool-svg.md:29-36 — copies, never imports] The trailing
 * lookahead keeps 17+ hex char sequences from matching a 16-char id.
 */
const PLOT_TOKEN = /^plot:([a-f0-9]{16})(?![a-f0-9])/;

/** The bare-token search, for the extension tokenizer's next-position hook. */
const PLOT_TOKEN_ANYWHERE = /plot:[a-f0-9]{16}(?![a-f0-9])/;

/**
 * The codespan tolerance's whole-span match: the ENTIRE code span must be
 * exactly one token — anchored at both ends, no trimming leniency, no other
 * text. Anything else defers to marked's default code rendering.
 */
const PLOT_TOKEN_EXACT = /^plot:([a-f0-9]{16})$/;

/**
 * DOMPurify's default allowed-URI scheme list, extended with `blob:` — the
 * object-URL scheme the plot cache creates CACHE-SIDE. Without the
 * extension the default regex would strip `blob:` srcs and every resolved
 * chart would render broken. Everything else the default guarantees stays:
 * `javascript:` and other dangerous hrefs still do not survive.
 */
const SANITIZE_ALLOWED_URI =
	/^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

/**
 * The href policy (fold-in 1): `https:` absolute or genuinely relative —
 * scheme-free paths, fragments, queries — survive. Everything else is inert:
 * any OTHER scheme (`javascript:`, `data:`, `http:`, `vbscript:`, …) and the
 * protocol-relative `//host` form (a browser resolves its scheme from the
 * page, so it is not a stated origin). The test asserts the override WITHOUT
 * a DOM: an inert link is the escaped label as plain text, no `<a>`.
 */
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function safeHref(href: string): boolean {
	if (href.startsWith("https:")) return true;
	if (OTHER_SCHEME.test(href)) return false;
	return !href.startsWith("//");
}

/** Hit: the resolved object URL rendered as a plain img — inline SVG straight from the plot artifact. */
function renderPlotImage(id: string, alt: string, url: string): string {
	return (
		`<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" data-plot-id="${id}" loading="lazy" ` +
		`class="plot-slot my-3 h-auto max-w-full rounded-xl border border-border bg-background" />`
	);
}

/**
 * Miss (transient by design, stated once): the RAW `plot:<id>` token stays
 * visible as plain text inside a bounded Skeleton-styled placeholder box —
 * no broken-image icon, no fake chart. `block` decides the bare-token
 * (prose) chip from the image-shape figure box.
 */
function renderPlotMiss(id: string, alt: string, block: boolean): string {
	if (!block) {
		return (
			`<span data-plot-id="${id}" class="plot-slot inline-flex animate-pulse items-center rounded-md border border-dashed border-border bg-primary/10 px-2 py-0.5 font-mono text-xs text-muted-foreground">plot:${id}</span>`
		);
	}
	return (
		`<figure data-plot-id="${id}" class="plot-slot my-3 flex max-h-40 h-36 w-56 max-w-full animate-pulse flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border border-dashed border-border bg-primary/10 p-4">` +
		`<code class="font-mono text-xs text-muted-foreground">plot:${id}</code>` +
		`<figcaption class="text-[10px] text-muted-foreground/70">${escapeHtml(alt)}</figcaption>` +
		`</figure>`
	);
}

function renderPlotToken(id: string, alt: string, resolve: PlotResolver, block: boolean): string {
	const url = resolve(id);
	return url === undefined ? renderPlotMiss(id, alt, block) : renderPlotImage(id, alt, url);
}

/**
 * Render one markdown blob to safe HTML through ONE marked instance per call,
 * configured at construction (renderer overrides + the plotToken extension) —
 * the instance-`use()` configuration marked's own docs call for, applied once
 * per instance. A per-call instance keeps `resolve` a plain closure instead of
 * module state.
 */
export function renderMarkdown(markdown: string, resolve: PlotResolver): string {
	const instance = new Marked({
		gfm: true,
		renderer: {
			// THE load-bearing guarantee: raw HTML — block and inline — renders
			// empty. `renderer.html` covers both token shapes in marked's parser.
			html: () => "",
			// href parity with the html override (fold-in 1): non-https,
			// non-relative hrefs — javascript:, data:, http:, mailto:, //host —
			// render the label inert (escaped plain text, no anchor). MARKED
			// LINKS ONLY: a raw-HTML `<a>` never gets here (the html override
			// already rendered it empty).
			link: (token: Tokens.Link) => {
				if (safeHref(token.href)) return false;
				return escapeHtml(token.text);
			},
			// `![alt](plot:<id>)`: the image renderer takes it; anything else
			// falls back to marked's default image renderer (return false).
			image: (token: Tokens.Image) => {
				const match = /^plot:([a-f0-9]{16})(?![a-f0-9])$/.exec(token.href);
				if (match === null) return false;
				return renderPlotToken(match[1] ?? "", token.text, resolve, true);
			},
			// The T5 tolerance (see the header note): a code span whose entire
			// content is exactly one plot token renders the plot slot — the
			// historical backtick-wrapped spelling of old threads — through the
			// SAME renderPlotToken path the bare-token extension uses. Any other
			// span returns false: marked's default renders it as inert code.
			codespan: (token: Tokens.Codespan) => {
				const match = PLOT_TOKEN_EXACT.exec(token.text);
				if (match === null) return false;
				return renderPlotToken(match[1] ?? "", "Gráfico", resolve, false);
			},
		},
		extensions: [
			{
				name: "plotToken",
				level: "inline",
				// Next-position hook: cut plain text where a bare token begins —
				// the extension tokenizer then matches at that exact position.
				start: (src: string): number => {
					const match = PLOT_TOKEN_ANYWHERE.exec(src);
					return match === null ? -1 : (match.index ?? -1);
				},
				// A bare `plot:<id>` STARTing the current position is THE token;
				// image-shape hrefs never surface here (marked's image tokenizer
				// consumes them whole).
				tokenizer: (src: string) => {
					const match = PLOT_TOKEN.exec(src);
					if (match === null) return undefined;
					return { type: "plotToken", raw: match[0], id: match[1] ?? "" };
				},
				renderer: (token) =>
					renderPlotToken(token.id ?? "", "Gráfico", resolve, false),
			},
		],
	});

	const html = instance.parse(markdown, { async: false });
	// DOMPurify is client-side defense-in-depth only: without a DOM (bun test
	// harness, non-browser runtimes) the default instance is not supported, so
	// the renderer override IS the guarantee — the sandboxed call runs only
	// when a browser DOM backs it.
	if (DOMPurify.isSupported) {
		return DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP: SANITIZE_ALLOWED_URI });
	}
	return html;
}
