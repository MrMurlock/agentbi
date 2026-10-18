/**
 * The `create_plot` tool, offline: a scripted `getRows` (the fixtures seam —
 * the caller's `dataLayer.read` adaptation never enters these cases) and an
 * INJECTED render, so everything but one case proves the data-cap contract,
 * the id composition, the strict schema and the plots-dir writes with NO Vega
 * work at all. The one exception is the suite's real render: a minimal bar
 * spec over 3 rows through the REAL Vega-Lite→View pipeline, asserting the file
 * is the SVG byte stream (the local-real profile's single proof).
 *
 * The converted-schema pin rides here because the schema is owned here: the
 * conversion (`z.toJSONSchema` → openapi-3.0) is what `asLangChainTool` does at
 * boot for every domain subagent at once — a loose-record quirk failing
 * conversion would fail every domain, so the boot-safety net belongs beside the
 * schema's own suites.
 */

import { existsSync, mkdirSync, readFileSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, jest, test } from "bun:test";
import { z } from "zod";
import { UnknownReferenceError } from "data-integration";
import {
	type PlotRenderer,
	type PlotRowsGetter,
	CreatePlotInputSchema,
	makePlotTools,
	compileSpecToSvg,
	plotFileName,
} from "../plot-tools";
import { ToolInputParsingError } from "../errors";

/** Fixture dirs created per case, removed in `afterEach`. */
let dir: string | undefined;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	}
});

function tempRoot(): string {
	dir = mkdtempSync(join(tmpdir(), "plot-tools-"));
	return dir;
}

/** The scripted rows: three month/value pairs — the bar chart's fixture series. */
const ROWS = [
	{ month: "ene", revenue: 100 },
	{ month: "feb", revenue: 150 },
	{ month: "mar", revenue: 120 },
];

/**
 * A scripted getter reading at most `limit` rows and at most `rowCount` (the
 * honest read: capped rows, live total). It RECORDS each call, so the cap
 * contract's read half — the exact `limit = cap + 1` the tool must ask for —
 * is pinnable without any observability in the tool itself.
 */
function scriptedRows(rowCount: number) {
	const calls: { referenceId: string; limit: number }[] = [];
	const getRows = Object.assign(
		(referenceId: string, limit: number) => {
			calls.push({ referenceId, limit });
			if (referenceId === "gone") {
				throw new UnknownReferenceError(`Unknown reference "gone"`);
			}
			return Promise.resolve({
				rows: ROWS.slice(0, Math.min(limit, rowCount)),
				rowCount,
			});
		},
		{ calls },
	);
	return getRows as typeof getRows & { calls: { referenceId: string; limit: number }[] };
}

/** The offline render: a canned SVG, recorded so cases can assert what reached the seam. */
function fakeRender(svg = "<svg>synthetic</svg>"): PlotRenderer & { calls: Record<string, unknown>[] } {
	const calls: Record<string, unknown>[] = [];
	const render = Object.assign((spec: Record<string, unknown>) => {
		calls.push(spec);
		return Promise.resolve(svg);
	}, { calls });
	return render as PlotRenderer & { calls: Record<string, unknown>[] };
}

/** `create_plot`'s input record, parsed as the tool would parse it. */
function parseSuccess(input: unknown) {
	return CreatePlotInputSchema.safeParse(input);
}

/** A valid three-row bar spec; `data` present as an object is the overwritten form. */
function barSpec(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		mark: "bar",
		encoding: { x: { field: "month", type: "nominal" }, y: { field: "revenue", type: "quantitative" } },
		...overrides,
	};
}

describe("create_plot — the happy path and the real render", () => {
	test("the real pipeline: a 3-row bar spec writes plots/<id>.svg whose bytes start with '<svg'", async () => {
		const root = tempRoot();
		const plotsDir = join(root, "plots");
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3) }).createPlot;

		const result = await tool.invoke({
			referenceId: "rev",
			spec: barSpec(),
			title: "Ingresos por mes",
		});

		// The contract row: id + path, path inside the plots dir.
		expect(result.id).toMatch(/^[a-f0-9]{16}$/);
		expect(result.path).toBe(join(plotsDir, plotFileName(result.id)));
		expect(statSync(result.path).isFile()).toBe(true);

		// Byte-level: the SVG starts at the tag and is non-trivial (axes and
		// rects — not an empty or error stub).
		const svg = readFileSync(result.path, "utf-8");
		expect(svg.startsWith("<svg")).toBe(true);
		expect(svg.length).toBeGreaterThan(300);
		expect(svg.includes("<rect")).toBe(true);

		// Same input again → the same id, the same file, unchanged content
		// (dedupe by construction over whatever render ran).
		const again = await tool.invoke({ referenceId: "rev", spec: barSpec(), title: "Ingresos por mes" });
		expect(again.id).toBe(result.id);
		expect(readFileSync(again.path, "utf-8")).toBe(svg);
	});
});

describe("create_plot — the data contract and the cap", () => {
	test("the rows are injected inline: spec.data is set when absent and OVERWRITTEN when an object", async () => {
		const root = tempRoot();
		const render = fakeRender();
		const absent = makePlotTools({ plotsDir: join(root, "a"), getRows: scriptedRows(3), render }).createPlot;
		const carried = makePlotTools({ plotsDir: join(root, "b"), getRows: scriptedRows(3), render }).createPlot;

		await absent.invoke({ referenceId: "rev", spec: barSpec() });
		await carried.invoke({ referenceId: "rev", spec: barSpec({ data: { values: [{ hack: true }] } }) });

		for (const spec of render.calls) {
			const data = spec.data as { values: unknown[] };
			// The injected rows, as values, in the getter's order.
			expect(data.values).toEqual(ROWS);
		}
	});

	test("a spec with data as a STRING (URL) or a value ARRAY is rejected", async () => {
		const root = tempRoot();
		const render = fakeRender();
		const tool = makePlotTools({ plotsDir: join(root, "c"), getRows: scriptedRows(3), render }).createPlot;

		await expect(
			tool.invoke({ referenceId: "rev", spec: barSpec({ data: "https://example.com/data.json" }) }),
		).rejects.toThrow(/must not carry its own rows or URL/);
		await expect(
			tool.invoke({ referenceId: "rev", spec: barSpec({ data: [{ month: "ene", revenue: 1 }] }) }),
		).rejects.toThrow(/must not carry its own rows or URL/);

		// Nothing reached the render seam, and nothing was written.
		expect(render.calls).toHaveLength(0);
	});

	test("the one-source walk: a nested data source at ANY depth is rejected — layer data, a datasets map, a nested url", async () => {
		const root = tempRoot();
		const render = fakeRender();
		const plotsDir = join(root, "d");
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3), render }).createPlot;

		// The reviewer's three bypasses, plus the deep-array forms the walk must
		// cover: each is a data source that is NOT the tool's injected one.
		const attempts: [spec: Record<string, unknown>, message: RegExp][] = [
			// a NAME-ref into a fabricated datasets map, buried in a layer child
			[{ ...barSpec({}), layer: [{ mark: "bar", data: { name: "data-fake" } }] }, /fuente de datos/],
			// the datasets KEY itself, at the spec's top level
			[
				{ ...barSpec({}), datasets: { "data-fake": [{ month: "ene", revenue: 999 }] } },
				/fuente de datos/,
			],
			// an inline value ARRAY as a nested layer child's data
			[
				{ ...barSpec({}), layer: [{ mark: "bar", data: [{ month: "ene", revenue: 999 }] }] },
				/fuente de datos/,
			],
			// a LOCAL file URL the render would read (layer-nested data block)
			[{ ...barSpec({}), layer: [{ mark: "line", data: { url: "/tmp/x.json" } }] }, /fuente de datos/],
			// a REMOTE url (SSRF sketch) riding a layer child directly — no data
			// wrapper needed for the walk's url row to fire
			[{ ...barSpec({}), layer: [{ url: "http://attacker.example/x.json" }] }, /'url'/],
		];

		for (const [spec, message] of attempts) {
			await expect(tool.invoke({ referenceId: "rev", spec })).rejects.toThrow(message);
		}

		// Nothing reached the render seam, and nothing was written.
		expect(render.calls).toHaveLength(0);
		expect(existsSync(plotsDir)).toBe(false);
	});
});

test("over the cap: a total rowCount above 5000 is a mapped error naming cap and remedy, and no file", async () => {
	const root = tempRoot();
	const plotsDir = join(root, "plots");
	const render = fakeRender();
	const getRows = scriptedRows(5001);
	const tool = makePlotTools({ plotsDir, getRows, render }).createPlot;

	await expect(tool.invoke({ referenceId: "rev", spec: barSpec(), title: "demasiado" })).rejects.toThrow(
		/above the plot cap of 5000[\s\S]*filter_reference[\s\S]*aggregate_reference[\s\S]*derived reference and plot that/,
	);

	// The cap contract's READ half, pinned on the getter: the tool asked for
	// exactly cap + 1 — no truncating shortcut, no accidental full read.
	expect(getRows.calls).toEqual([{ referenceId: "rev", limit: 5001 }]);
	// And the mapped-error path end-to-end: no render ran and the plots dir
	// stays absent (mkdir is a write-time act).
	expect(render.calls).toHaveLength(0);
	expect(existsSync(plotsDir)).toBe(false);
});

test("mid-size, under the cap: the FULL series reaches the render — 4000 rows in, 4000 values injected", async () => {
	const root = tempRoot();
	const render = fakeRender();
	const rows = Array.from({ length: 4000 }, (_, i) => ({ idx: i, value: i }));
	const getRows = (): Promise<{ rows: typeof rows; rowCount: number }> =>
		Promise.resolve({ rows, rowCount: rows.length });
	const tool = makePlotTools({ plotsDir: join(root, "plots"), getRows, render }).createPlot;

	const result = await tool.invoke({
		referenceId: "rev",
		spec: { mark: "line", encoding: { x: { field: "idx", type: "quantitative" }, y: { field: "value", type: "quantitative" } } },
	});

	// Nothing truncated, nothing sampled: every row the getter returned is in
	// the injected values at the render seam — the cap never fired silently.
	const reached = render.calls[0]?.data as { values: unknown[] } | undefined;
	expect(reached?.values).toHaveLength(4000);
	expect((reached?.values as unknown[])[0]).toEqual({ idx: 0, value: 0 });
	expect((reached?.values as unknown[])[3999]).toEqual({ idx: 3999, value: 3999 });
	// And the normal contract holds: the id, and the file exactly where the id says.
	expect(result.path).toBe(join(root, "plots", plotFileName(result.id)));
});

describe("create_plot — the mapped error rows", () => {
	test("an unknown reference relays the gone-reference row, verbatim, and no file", async () => {
		const root = tempRoot();
		const plotsDir = join(root, "plots");
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3), render: fakeRender() }).createPlot;

		await expect(tool.invoke({ referenceId: "gone", spec: barSpec() })).rejects.toThrow(
			/Reference 'gone' is gone\. Re-run get_kpi/,
		);
		expect(existsSync(plotsDir)).toBe(false);
	});

	test("an empty reference is its own row: nothing to plot, no file", async () => {
		const root = tempRoot();
		const tool = makePlotTools({ plotsDir: join(root, "plots"), getRows: scriptedRows(0), render: fakeRender() }).createPlot;

		await expect(tool.invoke({ referenceId: "rev", spec: barSpec() })).rejects.toThrow(/has no rows/);
	});

	test("a spec Vega would reject relays the compiler's message and no file", async () => {
		const root = tempRoot();
		const plotsDir = join(root, "plots");
		// The fake stands in for the real seam's THROW so the mapped behavior is
		// proved offline; the valid-spec case beside it proves the real pipeline.
		const broken: PlotRenderer = () => Promise.reject(new Error("Cannot read property 'field' of undefined"));
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3), render: broken }).createPlot;

		await expect(tool.invoke({ referenceId: "rev", spec: barSpec() })).rejects.toThrow(
			/Cannot read property 'field' of undefined/,
		);
		expect(existsSync(plotsDir)).toBe(false);
	});

	test("the REAL compiler is the validator: mark 'barras' genuinely throws, and no file is written", async () => {
		const root = tempRoot();
		const plotsDir = join(root, "plots");
		// The invalid enum through the REAL seam — the compiler's own rejection,
		// not a synthetic one (its message is terse and does not name the mark,
		// so the pin is on the throw and the absent file, per the relay contract).
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3) }).createPlot;

		await expect(
			tool.invoke({
				referenceId: "rev",
				spec: {
					mark: "barras",
					encoding: { x: { field: "month", type: "nominal" }, y: { field: "revenue", type: "quantitative" } },
				},
			}),
		).rejects.toThrow();
		expect(existsSync(plotsDir)).toBe(false);
	});
});

describe("create_plot — the render-prop guard", () => {
	test("a spec with NO render property is refused with a model-actionable row, not the compiler's dump", async () => {
		const root = tempRoot();
		const plotsDir = join(root, "plots");
		const render = fakeRender();
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3), render }).createPlot;

		// The production shape, verbatim: data-less handwriting with no mark.
		await expect(
			tool.invoke({
				referenceId: "rev",
				spec: { encoding: { x: { field: "month" } }, title: "T" },
			}),
		).rejects.toThrow(
			/no render property[\s\S]*top-level "mark" [\s\S]*Received top-level keys: encoding, title/,
		);

		// Nothing rendered, nothing written.
		expect(render.calls).toHaveLength(0);
		expect(existsSync(plotsDir)).toBe(false);
	});

	test("every render-prop alternative passes the guard; an empty spec is refused too", async () => {
		const root = tempRoot();
		const tool = makePlotTools({
			plotsDir: join(root, "plots"),
			getRows: scriptedRows(3),
			render: fakeRender(),
		}).createPlot;

		for (const prop of ["layer", "facet", "hconcat", "vconcat", "concat", "repeat"]) {
			const spec: Record<string, unknown> = barSpec({ [prop]: [] });
			await expect(tool.invoke({ referenceId: "rev", spec })).resolves.toBeTruthy();
		}

		await expect(tool.invoke({ referenceId: "rev", spec: {} })).rejects.toThrow(/\(none\)/);
	});

	test("the guard logs one kind=spec [tool-fail] line with a truncated preview", async () => {
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		try {
			const root = tempRoot();
			const tool = makePlotTools({
				plotsDir: join(root, "plots"),
				getRows: scriptedRows(3),
				render: fakeRender(),
			}).createPlot;

			const big = "y".repeat(1000);
			await expect(
				tool.invoke({ referenceId: "rev", spec: { encoding: { note: big } }, title: "T" }),
			).rejects.toThrow(/no render property/);

			const lines = error.mock.calls.map((call) => call[0] as string);
			const specLine = lines.find((line) => line.includes("kind=spec"));
			expect(specLine).toBeDefined();
			expect(specLine).toContain("tool=create_plot");
			expect(specLine).toMatch(/^\[tool-fail\]/);
			expect(specLine).toContain("…");
			expect(specLine?.length ?? 0).toBeLessThan(450);
		} finally {
			error.mockRestore();
		}
	});
});

describe("create_plot — schema and channel discipline", () => {
	test("the outer bag is strict: an extra key, a missing referenceId and a too-long title all fail parsing", () => {
		// Extra key drops nothing silently — S2's tripwire.
		expect(parseSuccess({ referenceId: "r", spec: barSpec(), extra: 1 }).success).toBe(false);
		// No referenceId — the plot has nothing to read.
		expect(parseSuccess({ spec: barSpec() }).success).toBe(false);
		// 121 characters — one past the cap.
		expect(parseSuccess({ referenceId: "r", spec: barSpec(), title: "t".repeat(121) }).success).toBe(false);
		// The well-formed shape passes.
		expect(parseSuccess({ referenceId: "r", spec: barSpec() }).success).toBe(true);

		// The failure surfaces as the tool-parsing row with the failing path.
		const parsed = CreatePlotInputSchema.safeParse({ spec: barSpec() });
		expect(parsed.success).toBe(false);
		if (!parsed.success) {
			const issue = new ToolInputParsingError(
				parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
				{ cause: parsed.error },
			);
			expect(issue.message).toContain("referenceId");
		}
	});

	test("channel silence: no stdout-channel console.* — success or failure (the stderr [tool-fail] line aside)", async () => {
		const root = tempRoot();
		const plotsDir = join(root, "plots");
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3), render: fakeRender() }).createPlot;

		const spies = (["log", "info", "warn"] as const).map((method: "log" | "info" | "warn") =>
			jest.spyOn(console, method).mockImplementation(() => {}),
		);
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		try {
			await tool.invoke({ referenceId: "rev", spec: barSpec() });
			await expect(tool.invoke({ referenceId: "gone", spec: barSpec() })).rejects.toThrow();
			await expect(tool.invoke({ referenceId: "rev", spec: barSpec(), extra: 1 })).rejects.toThrow();

			// The stdout channels stayed silent; stderr carried ONLY the sanctioned
			// [tool-fail] lines, never a tool's own narration.
			const total = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
			expect(total).toBe(0);
			for (const line of error.mock.calls.map((call) => call[0] as string)) {
				expect(line.startsWith("[tool-fail] ")).toBe(true);
			}
			expect(error.mock.calls.length).toBeGreaterThan(0);
		} finally {
			for (const spy of [...spies, error]) spy.mockRestore();
		}
	});
});

describe("create_plot — the filesystem contract", () => {
	test("the plots dir is created on demand, recursively, and the file lands exactly where id says", async () => {
		const root = tempRoot();
		// Two NEW depths: nothing pre-exists.
		const plotsDir = join(root, "wanted", "plots");
		const tool = makePlotTools({ plotsDir, getRows: scriptedRows(3), render: fakeRender() }).createPlot;

		const result = await tool.invoke({ referenceId: "rev", spec: barSpec() });

		expect(existsSync(join(root, "wanted", "plots"))).toBe(true);
		expect(result.path.startsWith(join(root, "wanted"))).toBe(true);
	});

	test("ids are deterministic from spec + rows even across tool instances and row orderings that matter", async () => {
		const root = tempRoot();
		const build = () => makePlotTools({ plotsDir: join(root, "plots"), getRows: scriptedRows(3), render: fakeRender() }).createPlot;
		const a = await build().invoke({ referenceId: "rev", spec: barSpec() });
		const b = await build().invoke({ referenceId: "rev", spec: barSpec() });

		expect(a.id).toBe(b.id);
		// A different title does NOT move the id — the id is derived from the
		// data-injected spec BEFORE the title joins it.
		const c = await build().invoke({ referenceId: "rev", spec: barSpec(), title: "Otro título" });
		expect(c.id).toBe(a.id);
	});
});

describe("create_plot — the construction guards", () => {
	/** A deps bag the type system would reject — the runtime hole the guards close. */
	const bare = (deps: Record<string, unknown>): Parameters<typeof makePlotTools>[0] => deps as never;

	test("a call missing a required dep throws naming it, AT CONSTRUCTION — not a raw TypeError on first invoke", () => {
		expect(() => makePlotTools(bare({}))).toThrow(/plotsDir/);
		expect(() => makePlotTools(bare({ plotsDir: "/tmp/x" }))).toThrow(/getRows/);
	});
});

describe("create_plot — the input title is live", () => {
	test("title in the input lands as the final spec's top-level title at the render seam — and a title-less call sets none", async () => {
		const root = tempRoot();
		const render = fakeRender();
		const tool = makePlotTools({ plotsDir: join(root, "plots"), getRows: scriptedRows(3), render }).createPlot;

		await tool.invoke({ referenceId: "rev", spec: barSpec(), title: "Ingresos por mes" });
		// The skill's promise: the title renders as the chart's title — pinned
		// on the spec the renderer actually received.
		const titled = render.calls[0] as Record<string, unknown> | undefined;
		expect(titled?.title).toBe("Ingresos por mes");
		expect((titled?.data as { values: unknown[] }).values).toEqual(ROWS);

		// No title in the input → no title key anywhere on the rendered spec.
		await tool.invoke({ referenceId: "rev", spec: barSpec() });
		expect("title" in (render.calls[1] as Record<string, unknown>)).toBe(false);
	});

	test("the title is a real Vega render too: the SVG carries the title text", async () => {
		const root = tempRoot();
		const tool = makePlotTools({ plotsDir: join(root, "plots"), getRows: scriptedRows(3) }).createPlot;

		const result = await tool.invoke({ referenceId: "rev", spec: barSpec(), title: "Ingresos por mes" });
		expect(readFileSync(result.path, "utf-8")).toContain("Ingresos por mes");
	});
});

describe("create_plot — the converted schema is boot-safe", () => {
	/**
	 * The exact conversion `asLangChainTool` performs at runtime construction —
	 * the conversion failing (or turning the loose record strict) would fail
	 * every domain subagent at build time.
	 */
	const converted = z.toJSONSchema(CreatePlotInputSchema, { io: "input", target: "openapi-3.0" });

	test("the conversion itself succeeds", () => {
		expect(typeof converted).toBe("object");
	});

	test("no Gemini-rejected keyword anywhere in the converted text", () => {
		const text = JSON.stringify(converted);
		for (const keyword of ["$schema", "exclusiveMinimum", "exclusiveMaximum", "unevaluatedProperties"]) {
			expect(text.includes(keyword)).toBe(false);
		}
	});

	test("spec converts as a permissive OBJECT type — the loose record survives", () => {
		const spec = (converted as { properties?: { spec?: Record<string, unknown> } }).properties?.spec;
		expect(spec).toBeDefined();
		expect(spec?.type).toBe("object");
		// Permissive, NOT strict: additionalProperties false would reject real
		// Vega-Lite specs (the exact boot-failure the card pins as never-ours);
		// the record emits a free `{}` schema, which constrains nothing.
		expect(spec?.additionalProperties === undefined || typeof spec?.additionalProperties === "object").toBe(true);
		expect(JSON.stringify(spec).includes('"additionalProperties":false')).toBe(false);
	});
});
