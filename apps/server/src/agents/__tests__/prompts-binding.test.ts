/**
 * The prompt-file mechanism, exercised offline: the tracked templates load
 * through Bun's text imports (the ambient `*.md` declaration compiles — this
 * file is in the same `tsc` program), the binding substitutes real catalogue
 * data, and no constructed prompt carries an unresolved token.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DomainDefinition, KPIDefinition } from "config";
import { describe, expect, test } from "bun:test";
import { EMPTY_KPI_DIGEST, orchestratorPrompt, subagentPrompt } from "../prompts-binding";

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

	test("the seeded report-writer file is loaded nowhere: it still holds its placeholder", () => {
		// The pre-provision is the FILE plus the conf role; its slice authors both
		// content and loading. The placeholder's survival is the observable of
		// not being loaded — the binding never replaced anything in it.
		const seeded = readFileSync(resolve(import.meta.dir, "..", "prompts", "report-writer.md"), "utf-8");
		expect(seeded).toContain("{{ placeholder }}");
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

	test("an empty domain's digest is the to-be-generated line, chosen in code", () => {
		expect(EMPTY_KPI_DIGEST).toBe("KPIs are being generated for this domain; run list_kpis to check.");

		const prompt = subagentPrompt(logistica, []);
		expect(prompt).toContain(`KPIs available: ${EMPTY_KPI_DIGEST}`);
		expect(prompt).toContain('You answer BI questions for the domain "Logística" (id: logistica).');
		// The other three placeholders were still replaced.
		expect(prompt).not.toContain("{{");
	});
});
