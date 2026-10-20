/**
 * The prompt-file mechanism, exercised offline: the tracked templates load
 * through Bun's text imports (the ambient `*.md` declaration compiles — this
 * file is in the same `tsc` program), the binding substitutes real catalogue
 * data, and no constructed prompt carries an unresolved token.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { DomainDefinition, KPIDefinition } from "config";
import { afterAll, describe, expect, test } from "bun:test";
import { EMPTY_KPI_DIGEST, orchestratorPrompt, reportWriterPrompt, subagentPrompt } from "../prompts-binding";

/** A domain definition, the smallest valid shape. */
function domain(id: string, name: string, responsibility: string): DomainDefinition {
	return { id, name, description: `Dominio ${name} sobre los datos operativos`, responsibility };
}

/** A KPI definition, the smallest valid shape. */
function kpi(id: string): KPIDefinition {
	return {
		id,
		domain: "comercial",
		name: `${id} KPI`,
		description: "Committed-fixture-style KPI",
		sqlQuery: "SELECT COUNT(*) AS n FROM orders",
		outputFormat: "value",
		visualizationType: "card",
	};
}

const comercial = domain("comercial", "Comercial", "¿Cómo se está comportando el negocio comercialmente?");
const finanzas = domain("finanzas", "Finanzas", "¿Estamos comprando eficientemente?");
const logistica = domain("logistica", "Logística", "¿Qué tan bien estamos procesando las órdenes?");

describe("the tracked prompt files", () => {
	test("all four files exist at their location inside src/agents (tracked; nothing ignored)", () => {
		const prompts = resolve(import.meta.dir, "..", "prompts");
		for (const name of ["orchestrator.md", "subagent.md", "report-writer.md", "prompts.d.ts"]) {
			expect(existsSync(join(prompts, name))).toBe(true);
		}
	});

	test("the constructed report-writer prompt is the AUTHORED template, bound and token-free", () => {
		// S6 authored the seeded stub. The binding is a no-placeholder one BY
		// DESIGN: the analyses arrive per-task, and the class procedures live in
		// the `/reporting/` skills the spec names — nothing is per-construction.
		const prompt = reportWriterPrompt();

		// The identity line and the tool the redactor owns.
		expect(prompt).toContain("análisis y evaluaciones ya producidos");
		expect(prompt).toContain("write_report");
		// A REAL shipped path, not a plausible-sounding one: a pin on a literal
		// wrong path (like `/reporting/ejecutivo/`) would be indistinguishably green.
		expect(prompt).toContain("/reporting/reporte-ejecutivo/");
		// The two-armed contract: the write once it can, the refusal when it cannot.
		expect(prompt).toContain("EXACTAMENTE una vez");
		expect(prompt).toContain("NO llames a write_report");
		// Token-free by design, not accidentally.
		expect(prompt).not.toContain("{{");
	});

	test("the constructed orchestrator prompt carries the real domain table and no unresolved token", () => {
		const prompt = orchestratorPrompt([comercial, finanzas, logistica]);

		// The table the prompt shows the model is the real catalogue, one row per
		// domain, and the row's form matches the subagents' task-routing names.
		expect(prompt).toContain(
			"- domain-comercial — Comercial: Dominio Comercial sobre los datos operativos " +
				"(owns: ¿Cómo se está comportando el negocio comercialmente?)",
		);
		expect(prompt).toContain(
			"- domain-logistica — Logística: Dominio Logística sobre los datos operativos " +
				"(owns: ¿Qué tan bien estamos procesando las órdenes?)",
		);
		expect(prompt).toContain("Make ONE task call per relevant domain subagent");
		// The token is gone; the substituted table IS the prompt now.
		expect(prompt).not.toContain("{{");
	});

	test("the constructed subagent prompt replaces all four placeholders with the domain's real identity", () => {
		const kpis = [kpi("revenue_by_month"), kpi("sales_by_channel")];

		const prompt = subagentPrompt(comercial, kpis);
		expect(prompt).toContain('You answer BI questions for the domain "Comercial" (id: comercial).');
		expect(prompt).toContain(`Responsibility: ${comercial.responsibility}`);
		expect(prompt).toContain(
			"KPIs available: revenue_by_month — revenue_by_month KPI; sales_by_channel — sales_by_channel KPI",
		);
		expect(prompt).toContain("Never invent SQL");
		// All four placeholders replaced; nothing unresolved remains.
		expect(prompt).not.toContain("{{");
	});

	/**
	 * T5 (agent-output-01): the plot token is taught PLAIN TEXT — backtick-wrapped
	 * tokens render as `<code>`, not charts, so NO template may teach the wrapping
	 * habit. Both sentences pinned exactly; the backticked spelling banned in both.
	 */
	test("the plot-token spelling rule teaches plain text — neither template backticks the token or its example", () => {
		const orchestrator = orchestratorPrompt([comercial, finanzas, logistica]);
		expect(orchestrator).toContain(
			"reference it as plot:<id> right after its title (plain text; never inside backticks, quotes, or code",
		);
		// The example rides the em-dash prose form, not wrapped text of any kind.
		expect(orchestrator).toContain("Tendencia de ingresos mensuales — plot:9835f209a402504b");

		const subagent = subagentPrompt(comercial, []);
		expect(subagent).toContain(
			"reference it as plot:<id>, written as plain text right after the title — never inside backticks, quotes, or code",
		);

		// No template wraps any plot spelling in backticks — nothing teaches the habit.
		expect(orchestrator).not.toContain("`plot:");
		expect(subagent).not.toContain("`plot:");
	});

	/**
	 * T2 (agent-output-01): the report WORDING cites the tool's `web` value,
	 * emitted as a markdown link — the absolute-path phrasing is the behavior
	 * T2 removed, so neither template may teach it again.
	 */
	test("the report delivery wording cites the tool's web link — no template teaches a filesystem path", () => {
		const reportWriter = reportWriterPrompt();
		// The redactor confirms the report and emits the TOOL-COMPOSED web value.
		expect(reportWriter).toContain(
			'valor `web` que la herramienta devolvió como enlace markdown — `[«título»](/reports/<nombre>)`',
		);
		expect(reportWriter).toContain("NUNCA una ruta del sistema de archivos");
		// The removed contract's phrasing is banned at the prompt level.
		expect(reportWriter).not.toContain("su ruta absoluta");

		const orchestrator = orchestratorPrompt([comercial, finanzas, logistica]);
		// The orchestrator relays the report's web link verbatim, not a .md path.
		expect(orchestrator).toContain("a short summary plus the report's web link verbatim");
		expect(orchestrator).not.toContain("the .md path");
	});

	/**
	 * T6 (agent-output-01): the reports directory is DISCOVERABLE — one line per
	 * affected prompt, and nothing else in prose names it. The orchestrator's
	 * sentence is the card's verbatim pin; the redactor's line directs it to
	 * read prior reports before composing. Both say reads only — the deny-write
	 * is the runtime's rule, not prose.
	 */
	test("the prompts name the reports directory: the orchestrator's read-only pointer and the redactor's prior-reports line", () => {
		const orchestrator = orchestratorPrompt([comercial, finanzas, logistica]);
		// The card's exact sentence, as a numbered rule beside the delegation rules.
		expect(orchestrator).toContain(
			"Delivered reports live at `/reports/<name>.md` — read them with read_file when useful; READ-ONLY — `write_report` is the delivery path",
		);

		const reportWriter = reportWriterPrompt();
		expect(reportWriter).toContain("/reports/");
		expect(reportWriter).toContain("read_file");
		expect(reportWriter).toContain("reportes anteriores parecidos en");
		expect(reportWriter).toContain("ANTES de componer");
	});

	/**
	 * T3 (agent-output-01): the declarative visualizationType is a SUGGESTION —
	 * rule 4's "let it drive" clause is the behavior the plotting-skill rework
	 * removed, so the subagent prompt must not teach it again.
	 */
	test("the subagent guidance treats visualizationType as a suggestion — the drive-it clause is gone", () => {
		const subagent = subagentPrompt(comercial, []);
		expect(subagent).toContain(
			"treat the declared type as a SUGGESTION, not an order: pick the mark the reference's shape and the question call for",
		);
		expect(subagent).toContain("override it when the shape says otherwise");
		expect(subagent).not.toContain("let it drive the chart type");
	});

	test("an empty domain's digest is the to-be-generated line, chosen in code", () => {
		expect(EMPTY_KPI_DIGEST).toBe("KPIs are being generated for this domain; run list_kpis to check.");

		const prompt = subagentPrompt(logistica, []);
		expect(prompt).toContain(`KPIs available: ${EMPTY_KPI_DIGEST}`);
		expect(prompt).toContain('You answer BI questions for the domain "Logística" (id: logistica).');
		// The other three placeholders were still replaced.
		expect(prompt).not.toContain("{{");
	});
});

describe("the mounted prompts override (slice 2)", () => {
	/**
	 * The mount: a temp dir holding the THREE templates under a sentinel
	 * wording. The binding is per-call and uncached, so mounted-vs-static is
	 * provable in ONE file — and a mid-test rewrite proves no caching step
	 * ever acquired the choice.
	 */
	const tracked = mkdtempSync(join(tmpdir(), "prompts-mount-"));
	const dirs: string[] = [tracked];
	writeFileSync(
		join(tracked, "orchestrator.md"),
		"ORQUESTADOR MONTADO %TEMPLATE_FILE%: tabla es {{ domainTable }}\n",
	);
	writeFileSync(
		join(tracked, "subagent.md"),
		"SUBAGENTE MONTADO: {{ domainName }} ({{ domainId }}); disponibles: {{ kpiDigest }}\n",
	);
	writeFileSync(join(tracked, "report-writer.md"), "REDACTOR MONTADO\n");

	afterAll(() => {
		for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
	});

	test("the mount serves its own wording — and substitution (data, never wording) still applies", () => {
		expect(orchestratorPrompt([comercial, finanzas, logistica], tracked)).toContain("ORQUESTADOR MONTADO");
		expect(orchestratorPrompt([comercial, finanzas, logistica], tracked)).toContain(
			"- domain-comercial — Comercial: Dominio Comercial sobre los datos operativos (owns: ¿Cómo se está comportando el negocio comercialmente?)",
		);
		expect(orchestratorPrompt([comercial, finanzas, logistica], tracked)).not.toContain("{{ domainTable }}");

		const mountedSubagent = subagentPrompt(comercial, [kpi("revenue_total")], tracked);
		expect(mountedSubagent).toContain("SUBAGENTE MONTADO");
		expect(mountedSubagent).toContain(`disponibles: revenue_total — revenue_total KPI`);
		expect(mountedSubagent).not.toContain("{{");

		expect(reportWriterPrompt(tracked)).toBe("REDACTOR MONTADO\n");
		// The static templates serve at no other call — the mount is the wording
		// source now, and no static marker leaks through it.
		expect(reportWriterPrompt(tracked)).not.toContain("análisis y evaluaciones");
	});

	test("the read is per-call and uncached: rewriting the mounted file changes the NEXT call", () => {
		expect(reportWriterPrompt(tracked)).toContain("REDACTOR MONTADO");
		writeFileSync(join(tracked, "report-writer.md"), "REDACTOR REMONTADO\n");
		expect(reportWriterPrompt(tracked)).toContain("REDACTOR REMONTADO");
		expect(reportWriterPrompt(tracked)).not.toContain("REDACTOR MONTADO");
	});

	test("a per-call read takes the injected path — never import.meta, and absent serves the fallback", () => {
		// The fallback: no argument → the static tracked templates, byte for byte
		// (restore-fixed in-repo trees; the same markers the pin above asserts).
		expect(reportWriterPrompt()).toContain("análisis y evaluaciones ya producidos");
		expect(subagentPrompt(comercial, [])).toContain('You answer BI questions for the domain "Comercial"');
		expect(orchestratorPrompt([comercial, finanzas, logistica])).not.toContain("ORQUESTADOR MONTADO");
	});
});
