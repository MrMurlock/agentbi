/**
 * The `write_report` tool, invoked directly — no agents, no models, no keys.
 * A real temp reports dir with REAL fs writes through the REAL tool, and the
 * clock injected, so both the filename and the collision behavior are fully
 * deterministic.
 *
 * The security shape here is composition, not rejection: no input can carry a
 * path, so there is no traversal surface to test a rejection of — the pins
 * sit ON the composition (every hostile title resolves to one flat file
 * inside the injected dir), and the composition's own containment assert is
 * the guard a composition regression must trip.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, jest, test } from "bun:test";
import { z } from "zod";
import { makeReportTools, ReportInputSchema } from "../report-tools";
import { ToolInputParsingError, ToolSurfaceError } from "../errors";

/** The injected clock: one fixed UTC instant, so the composed name is a literal. */
const FIXED_STAMP = "20251007T134512Z";
const fixedNow = (): Date => new Date(Date.UTC(2025, 9, 7, 13, 45, 12));

let dir: string | undefined;

afterEach(() => {
	jest.restoreAllMocks();
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	}
});

/** A fresh temp reports dir that does NOT exist yet — the on-demand case is the default. */
function freshDir(): string {
	const parent = mkdtempSync(join(tmpdir(), "report-tools-"));
	dir = parent;
	return join(parent, "reports");
}

/** The error one write left behind, or null when it resolved. */
async function outcome(
	reportsDir: string,
	payload: { title: string; reportClass: "ejecutivo" | "anomalias" | "bajo-demanda"; content: string },
	now: () => Date = fixedNow,
): Promise<{ path: string } | { error: Error }> {
	const tools = makeReportTools(reportsDir, { now });
	try {
		return { path: await tools.writeReport.invoke(payload) };
	} catch (error) {
		return { error: error as Error };
	}
}

/** Narrow an outcome to its written path — for cases scripted to succeed; a mis-scripted case fails the test. */
function pathOf(result: { path: string } | { error: Error }): string {
	if ("path" in result) return result.path;
	throw new Error(`expected a write, got an error: ${result.error.message}`);
}

/** Narrow an outcome to its error — for cases scripted to fail; a mis-scripted case fails the test. */
function errorOf(result: { path: string } | { error: Error }): Error {
	if ("error" in result) return result.error;
	throw new Error(`expected an error, got a write: ${result.path}`);
}

describe("write_report — the input schema (.strict())", () => {
	const VALID = { title: "T", reportClass: "ejecutivo" as const, content: "hola" };

	test("the converted schema carries the strict shape and the class enum — what the model sees", () => {
		const converted = z.toJSONSchema(ReportInputSchema, { io: "input", target: "openapi-3.0" });
		// Strictness crosses the boundary as additionalProperties:false — the
		// silent-key-drop tripwire (S2), pinned on the very shape the adapter hands over.
		expect(converted).toHaveProperty("additionalProperties", false);
		const text = JSON.stringify(converted);
		expect(text).toContain('"reportClass"');
		expect(text).toContain("ejecutivo");
		expect(text).toContain("bajo-demanda");
		// No Gemini-rejected keyword survives the conversion either (S2/S4 precedent).
		for (const keyword of ["$schema", "exclusiveMinimum", "exclusiveMaximum", "unevaluatedProperties"]) {
			expect(text.includes(keyword)).toBe(false);
		}
	});

	test("every malformed input fails as ToolInputParsingError naming the field", async () => {
		const reportsDir = freshDir();

		const payloads: unknown[] = [
			{ ...VALID, extra: 1 }, // extra key → rejected, never dropped silently
			{ ...VALID, reportClass: "semanal" }, // unknown class
			{ ...VALID, content: "   \n\t  " }, // whitespace-only content
			{ ...VALID, content: "" }, // empty content
			{ ...VALID, title: "   " }, // whitespace-only title
			{ ...VALID, title: 42 }, // non-string title
			{ ...VALID, title: undefined }, // missing key
		];
		for (const payload of payloads) {
			expect(errorOf(await outcome(reportsDir, payload as never))).toBeInstanceOf(ToolInputParsingError);
		}
		// And the three whose wording matters most — the field is IN the message.
		const extra = errorOf(await outcome(reportsDir, { ...VALID, extra: 1 } as never));
		expect(extra.message).toContain("extra");
		const empty = errorOf(await outcome(reportsDir, { ...VALID, content: "  " }));
		expect(empty.message).toContain("content");
		const nothing = errorOf(await outcome(reportsDir, { ...VALID, title: "" }));
		expect(nothing.message).toContain("title");
	});
});

describe("write_report — the composed filename", () => {
	test("the name is `{class}-{slug}-{UTC}.md`, from the injected clock, exactly", async () => {
		const reportsDir = freshDir();
		const path = pathOf(
			await outcome(reportsDir, {
				title: "Análisis de Ventas Q4!!!",
				reportClass: "ejecutivo",
				content: "x",
			}),
		);

		expect(path).toBe(join(reportsDir, `ejecutivo-analisis-de-ventas-q4-${FIXED_STAMP}.md`));
		// Absolute (the returned path IS the answer), real, and inside the dir.
		expect(resolve(path)).toBe(path);
		expect(existsSync(path)).toBe(true);
		expect(dirname(path)).toBe(resolve(reportsDir));
	});

	test("hostile titles resolve to ONE flat file inside the reports dir — no traversal by construction", async () => {
		const reportsDir = freshDir();
		for (const title of ["../../.env", "/etc/passwd", "..\\windows", "。、日本語"]) {
			const path = pathOf(await outcome(reportsDir, { title, reportClass: "ejecutivo", content: "x" }));
			// One flat file, by the fallback slug, strictly inside the root — no
			// `..` survives the composition, so no parent could ever be named.
			expect(inside(path, reportsDir)).toBe(true);
			expect(path.includes("..")).toBe(false);
			expect(basename(path)).toMatch(new RegExp(`^ejecutivo-.+-${FIXED_STAMP}\\.md$`));
		}
	});

	test("the slug is NFD-diacritic-stripped: accents vanish, separators flatten", async () => {
		const reportsDir = freshDir();
		const path = pathOf(await outcome(reportsDir, { title: "ÁÉÍÓÚ ü ñ", reportClass: "anomalias", content: "x" }));
		// á→a, ü→u, ñ→n; the space runs collapse to one `-`, ends trimmed.
		expect(basename(path)).toBe(`anomalias-aeiou-u-n-${FIXED_STAMP}.md`);
	});

	test("a 120-char title fills the 64-slug cap; a 200-char one is rejected; non-ascii falls back to `reporte`", async () => {
		const reportsDir = freshDir();

		// The 64 cap is on the SLUG, and the schema's own 120 ceiling is what a
		// long title meets first: a 120-char title composes a ≤64 slug.
		const long = pathOf(await outcome(reportsDir, { title: "a".repeat(120), reportClass: "bajo-demanda", content: "x" }));
		expect(basename(long)).toBe(`bajo-demanda-${"a".repeat(64)}-${FIXED_STAMP}.md`);

		// A 200-char string fails the input schema outright — nothing is written.
		const tooLong = errorOf(
			await outcome(reportsDir, { title: "a".repeat(200), reportClass: "ejecutivo", content: "x" }),
		);
		expect(tooLong).toBeInstanceOf(ToolInputParsingError);

		// And a title whose every character strips away falls back cleanly.
		const fallback = pathOf(await outcome(reportsDir, { title: "全角カタカナ", reportClass: "ejecutivo", content: "x" }));
		expect(basename(fallback)).toBe(`ejecutivo-reporte-${FIXED_STAMP}.md`);
	});

	test("the only file this tool can produce is `.md`", async () => {
		const reportsDir = freshDir();
		const path = pathOf(await outcome(reportsDir, { title: "t", reportClass: "ejecutivo", content: "x" }));
		expect(path.endsWith(".md")).toBe(true);
	});
});

describe("write_report — the write policy", () => {
	test("the content lands VERBATIM — byte for byte, no rewrite", async () => {
		const reportsDir = freshDir();
		const content = "  texto\ncon-espacios\r\ny---tildes: ¡ok!\n";
		const path = pathOf(await outcome(reportsDir, { title: "t", reportClass: "ejecutivo", content }));
		expect(readFileSync(path, "utf-8")).toBe(content);
	});

	test("a same-instant collision never overwrites — the slug gains `-2` before the extension", async () => {
		// Timestamped names make this reachable only under deliberate repetition:
		// the injected clock is what makes it reachable deterministically HERE.
		const reportsDir = freshDir();
		const first = pathOf(await outcome(reportsDir, { title: "t", reportClass: "ejecutivo", content: "uno" }));
		const second = pathOf(await outcome(reportsDir, { title: "t", reportClass: "ejecutivo", content: "dos" }));

		expect(second).toBe(first.replace(/\.md$/, "-2.md"));
		expect(readFileSync(first, "utf-8")).toBe("uno");
		expect(readFileSync(second, "utf-8")).toBe("dos");
	});

	test("the dir is created on demand by the write — the resolver touched nothing", async () => {
		const reportsDir = freshDir();
		expect(existsSync(reportsDir)).toBe(false);
		await outcome(reportsDir, { title: "t", reportClass: "ejecutivo", content: "x" });
		expect(existsSync(reportsDir)).toBe(true);
	});

	test("a blocked dir (a FILE occupying the path) relays the fs message verbatim through the table", async () => {
		const parent = mkdtempSync(join(tmpdir(), "report-tools-blocked-"));
		dir = parent;
		const blocked = join(parent, "occupied");
		writeFileSync(blocked, "not a dir", "utf-8");

		const error = errorOf(await outcome(blocked, { title: "t", reportClass: "ejecutivo", content: "x" }));
		// No paraphrase, no new error row: the relay names what the fs said.
		expect(error).toBeInstanceOf(ToolSurfaceError);
		expect(error.message).toMatch(/ENOTDIR|not a directory|EEXIST/i);
	});
});

describe("write_report — channel silence", () => {
	test("the tool writes through node:fs, never a console channel — the spy records zero calls", async () => {
		const log = jest.spyOn(console, "log").mockImplementation(() => {});
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const error = jest.spyOn(console, "error").mockImplementation(() => {});
		const reportsDir = freshDir();

		await outcome(reportsDir, { title: "t", reportClass: "ejecutivo", content: "x" });
		// And on the mapped-error path too — silence there as well.
		const blocked = join(reportsDir, "..", "occupied2");
		writeFileSync(blocked, "not a dir", "utf-8");
		await outcome(blocked, { title: "t", reportClass: "ejecutivo", content: "x" });

		expect(log).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	});
});

/** The file's all-important neighbour check: true only when inside `dir`, strictly. */
function inside(path: string, reportsDir: string): boolean {
	return dirname(resolve(path)) === resolve(reportsDir);
}
