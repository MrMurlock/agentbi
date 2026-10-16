/**
 * The slice-3 parser tests, pinned exactly as the card states them (grammar
 * cases from the Constraints section): hyphenated class, `-2`/`-10`
 * collision suffixes, unknown class → null, non-conforming → null — plus a
 * closed loop with the mock fixtures, so the list can never regress into
 * accidentally raw-name rows.
 */

import { describe, expect, test } from "bun:test";
import { REPORT_CLASSES, parseReportName } from "./parse-name.js";
import { MOCK_REPORT_NAMES } from "../api/mock/fixtures.js";

describe("parseReportName · conforming names, the pinned grammar", () => {
	test("class / slug / stamp bisect cleanly on a plain executive name", () => {
		expect(parseReportName("ejecutivo-cartera-vencimientos-semana-20260928T102411Z.md")).toEqual({
			reportClass: "ejecutivo",
			title: "Cartera Vencimientos Semana",
			stamp: "20260928T102411Z",
		});
	});

	test("the hyphenated class `bajo-demanda` wins the longest-first match", () => {
		const parsed = parseReportName("bajo-demanda-categoria-licor-mezcal-por-region-20260925T182054Z.md");
		expect(parsed?.reportClass).toBe("bajo-demanda");
		expect(parsed?.title).toBe("Categoria Licor Mezcal Por Region");
		expect(parsed?.stamp).toBe("20260925T182054Z");

		// a class word inside the slug never re-bisects: prefix decides
		const inverted = parseReportName("ejecutivo-bajo-demanda-20260925T182054Z.md");
		expect(inverted).toEqual({ reportClass: "ejecutivo", title: "Bajo Demanda", stamp: "20260925T182054Z" });
	});

	test("the `-2` collision suffix parses off the tail, never into the title", () => {
		expect(parseReportName("ejecutivo-caja-dia-20260918T083031Z-2.md")).toEqual({
			reportClass: "ejecutivo",
			title: "Caja Dia",
			stamp: "20260918T083031Z",
		});
	});

	test("the unbounded multi-digit suffix parses too: `-3`, `-10`", () => {
		expect(parseReportName("anomalias-inventario-tiendas-metropolitana-20260920T033156Z-3.md")).toEqual({
			reportClass: "anomalias",
			title: "Inventario Tiendas Metropolitana",
			stamp: "20260920T033156Z",
		});
		expect(parseReportName("ejecutivo-cartera-20260928T102411Z-10.md")).toEqual({
			reportClass: "ejecutivo",
			title: "Cartera",
			stamp: "20260928T102411Z",
		});
	});

	test("a bare number slug is still a valid slug, and a slug that itself ends -N stays slug content", () => {
		expect(parseReportName("ejecutivo-2-20260928T102411Z.md")?.title).toBe("2");
		expect(parseReportName("ejecutivo-caja-dia-20260928T102411Z.md")?.stamp).toBe("20260928T102411Z");
	});
});

describe("parseReportName · no silent mis-bisect → null", () => {
	test("unknown class → null (with and without a suffix)", () => {
		expect(parseReportName("semanal-ventas-20260928T102411Z.md")).toBeNull();
		expect(parseReportName("semanal-ventas-20260928T102411Z-2.md")).toBeNull();
	});

	test("missing stamp tail → null", () => {
		expect(parseReportName("ejecutivo-ventas.md")).toBeNull();
	});

	test("malformed stamp → null (short date, lowercase t/z, stray text after the tail)", () => {
		expect(parseReportName("ejecutivo-ventas-20260928.md")).toBeNull();
		expect(parseReportName("ejecutivo-ventas-20260928t102411z.md")).toBeNull();
		expect(parseReportName("ejecutivo-ventas-20260928T102411Z-sin-linea")).toBeNull();
	});

	test("no slug residue → null", () => {
		expect(parseReportName("ejecutivo-20260928T102411Z.md")).toBeNull();
	});

	test("suffix `-1` and `-0` are not collision suffixes → null", () => {
		expect(parseReportName("ejecutivo-ventas-20260928T102411Z-1.md")).toBeNull();
		expect(parseReportName("ejecutivo-ventas-20260928T102411Z-0.md")).toBeNull();
	});

	test("non-markdown extension → null", () => {
		expect(parseReportName("ejecutivo-ventas-20260928T102411Z.txt")).toBeNull();
	});

	test("an uppercase slug is not conforming → null", () => {
		expect(parseReportName("ejecutivo-Ventas-20260928T102411Z.md")).toBeNull();
	});

	test("a slug over the 64-cap is not conforming → null", () => {
		const tooLong = `ejecutivo-${"a".repeat(65)}-20260928T102411Z.md`;
		const capped = `ejecutivo-${"a".repeat(64)}-20260928T102411Z.md`;
		expect(parseReportName(tooLong)).toBeNull();
		expect(parseReportName(capped)).toEqual({
			reportClass: "ejecutivo",
			title: "A" + "a".repeat(63),
			stamp: "20260928T102411Z",
		});
	});
});

describe("parseReportName · the mock fixtures agree with the pinned grammar", () => {
	test("every fixture name parses, so the list never shows accidental raw names", () => {
		expect(MOCK_REPORT_NAMES.length).toBe(4);
		for (const name of MOCK_REPORT_NAMES) {
			const parsed = parseReportName(name);
			expect(parsed).not.toBeNull();
			expect(REPORT_CLASSES).toContain(parsed!.reportClass);
		}
	});

	test("the two collision fixtures keep their suffixes OUT of the humanized titles", () => {
		expect(parseReportName("ejecutivo-caja-dia-20260918T083031Z-2.md")?.title).toBe("Caja Dia");
		expect(parseReportName("anomalias-inventario-tiendas-metropolitana-20260920T033156Z-3.md")?.title).toBe(
			"Inventario Tiendas Metropolitana",
		);
	});
});
