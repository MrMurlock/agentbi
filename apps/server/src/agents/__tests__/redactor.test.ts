/**
 * The redactor, offline end-to-end: its SPEC (the fields the card pins,
 * including the anti-coalescing identity pin), its one adapted tool's
 * converted schema, and the two scripted runtime behaviors the prompt's
 * two-armed contract predicts — the WITH-analyses two-stage run (domain task →
 * redactor task → aggregate → file written, the WEB link in the answer) and
 * the EMPTY-handoff refusal (zero `write_report` calls, limitation declared).
 *
 * The console spy wraps BOTH scripted runs: real-tool channel silence is not
 * held by repl.test.ts (that suite runs a FAKE runtime), so this is the pin
 * that proves the write path never touches stdout/stderr.
 *
 * The harness seams are the card's: explicit `reportWriter` responder and
 * temp `reportsDir` overrides here; the 12 pre-existing call sites in
 * agent-runtime + skills-wiring stay untouched on their defaults below.
 *
 * The scripted redactor follows the T2 contract (agent-output-01): the tool
 * result is the structured pair `{path, web}` stringified by ToolNode, and
 * the answer carries the `web` value — the root-relative `/reports/<name>`
 * link — never the filesystem path.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, jest, test } from "bun:test";
import type { BaseMessage } from "@langchain/core/messages";
import { type ScriptedTurn, agentRtHarness, ScriptedChatModel } from "./scripted";
import { REDATOR_SKILL_SOURCES, buildRedactorSpec } from "../redactor";

const TRACKED_SKILLS = join(import.meta.dir, "..", "skills");

/**
 * The two-stage orchestrator script shared by the runtime cases below (module
 * scope — three describes script it with different subagent/redactor responses).
 */
function twoStage(finalText: string): (messages: BaseMessage[]) => ScriptedTurn {
	return (messages) => {
		const last = messages[messages.length - 1];
		if (last?.getType() !== "tool") {
			return {
				toolCalls: [
					{ name: "task", args: { description: "analiza ventas", subagent_type: "domain-comercial" }, id: "c-dom" },
				],
			};
		}
		const toolResults = messages.filter((message) => message.getType() === "tool").length;
		if (toolResults === 1) {
			// First tool result = the domain analysis: hand it to the redactor.
			const reply = typeof last?.content === "string" ? last.content : "(sin respuesta)";
			return {
				toolCalls: [
					{
						name: "task",
						args: {
							description: `Redacta el reporte ejecutivo de octubre. Clase: ejecutivo. Análisis: ${reply}`,
							subagent_type: "redactor",
						},
						id: "c-red",
					},
				],
			};
		}
		// Second tool result = the redactor's confirmation or its refusal: relay it.
		return { text: `${finalText}|${typeof last?.content === "string" ? last.content : ""}` };
	};
}

/**
 * The tool-result turn's answer script, per the T2 contract: the redactor
 * reads the structured pair ToolNode stringified and answers with the `web`
 * value as the markdown link — the shape the report-writer prompt now
 * governs, never the filesystem path.
 */
function reportLinkReply(toolContent: unknown): string {
	const result = JSON.parse(typeof toolContent === "string" ? toolContent : "{}") as { web?: string };
	return `Reporte listo: [Reporte Ejecutivo Octubre](${result.web ?? ""})`;
}

afterEach(() => {
	jest.restoreAllMocks();
});

describe("the redactor spec", () => {
	test("carries the pinned fields: name, ES description, ONE tool, the /reporting/ group, NO permissions", () => {
		const model = new ScriptedChatModel({ role: "reportWriter", respond: (): ScriptedTurn => "r" });
		const spec = buildRedactorSpec({ model, reportsDir: tmpdir(), plotsDir: tmpdir() });

		expect(spec.name).toBe("redactor");
		// The task tool's auto-enumeration shows the orchestrator this Spanish
		// description; it says what the redactor does, not what a domain owns.
		expect(spec.description).toContain("Redactor de reportes");
		// The bound authored prompt: identity + mapped skill paths + tool name.
		expect(spec.systemPrompt).toContain("análisis y evaluaciones ya producidos");
		expect(spec.systemPrompt).toContain("/reporting/reporte-ejecutivo/");
		expect(spec.systemPrompt).not.toContain("{{");
		// Tools: exactly [write_report], the single adapted record.
		const names = (spec.tools ?? []).map((tool: { name?: string }) => String(tool.name));
		expect(names).toEqual(["write_report"]);
		// The skills group the runtime owns.
		expect(REDATOR_SKILL_SOURCES).toEqual(["/reporting/"]);
		expect(spec.skills).toEqual(["/reporting/"]);
		// The S5-pinned FULL-REPLACEMENT hazard: any declared array would DROP
		// the inherited deny-write rules; the redactor declares none.
		expect("permissions" in spec).toBe(false);
	});

	test("the ANTI-COALESCING pin: spec.model IS the injected reportWriter instance", () => {
		// deepagents coalesces an omitted subagent model to its default
		// (`model: agentParams.model ?? defaultModel`) — a forgotten seam would
		// fail SILENTLY and run the redactor on the ORCHESTRATOR's model. The
		// `toBe` on the instance is the guard that cannot be satisfied that way.
		const model = new ScriptedChatModel({ role: "reportWriter", respond: (): ScriptedTurn => "r" });
		const spec = buildRedactorSpec({ model, reportsDir: tmpdir(), plotsDir: tmpdir() });
		expect(spec.model).toBe(model);
	});

	test("the redactor's ONE adapted tool converts with the strict shape and no Gemini-rejected keyword", () => {
		const model = new ScriptedChatModel({ role: "reportWriter", respond: (): ScriptedTurn => "r" });
		const spec = buildRedactorSpec({ model, reportsDir: tmpdir(), plotsDir: tmpdir() });
		// The spec was built from makeReportTools(reportsDir, { plotsDir }): the
		// tool holds a real zod schema through the adapter's z.toJSONSchema conversion.
		const tool = (spec.tools ?? [])[0] as unknown as { schema?: unknown };
		const converted = tool.schema as { additionalProperties?: boolean };
		expect(converted.additionalProperties).toBe(false);
		const text = JSON.stringify(converted);
		for (const keyword of ["$schema", "exclusiveMinimum", "exclusiveMaximum", "unevaluatedProperties"]) {
			expect(text.includes(keyword)).toBe(false);
		}
		// The plots field crosses the conversion too: the 16-hex pattern and the
		// 4-id cap survive as plain JSON Schema keywords; the uniqueness refine
		// is parse-side only and simply does not appear.
		expect(text).toContain('"plots"');
		expect(text).toContain("^[a-f0-9]{16}$");
		expect(text).toContain('"maxItems":4');
	});

	test("the spec is built with the runtime's OWN tool factory over the injected dir", () => {
		// The redactor owns its tool bag: no caller hands a record in, so the
		// one-write_surface pin (`tools: [write_report]`) and the directory are
		// reconciled inside the builder. Witness the tool name again.
		const model = new ScriptedChatModel({ role: "reportWriter", respond: (): ScriptedTurn => "r" });
		const spec = buildRedactorSpec({ model, reportsDir: tmpdir(), plotsDir: tmpdir() });
		const names = (spec.tools ?? []).map((tool: { name?: string }) => String(tool.name));
		expect(names).toEqual(["write_report"]);
	});
});

describe("the redactor runtime — the two-armed scripted behavior", () => {
	test("the two-stage run: domain task → redactor task → verbatim file → the web link in the answer", async () => {
		const h = await agentRtHarness({
			orchestrator: twoStage("REPORTE LISTO"),
			subagents: (): ScriptedTurn => "ANALISIS: ingresos de octubre al alza (+12%).",
			reportWriter: (messages) => {
				const last = messages[messages.length - 1];
				if (last?.getType() !== "tool") {
					return {
						toolCalls: [
							{
								name: "write_report",
								args: {
									title: "Reporte Ejecutivo Octubre",
									reportClass: "ejecutivo",
									content: "# Reporte Ejecutivo — Octubre\n- ingresos: +12% (ANALISIS).",
								},
								id: "c-write",
							},
						],
					};
				}
				return { text: reportLinkReply(last.content) };
			},
		});

		// The console spy wraps the WHOLE scripted run: the write happens through
		// node:fs, never a channel — zero log/warn/error across the whole graph.
		const log = jest.spyOn(console, "log").mockImplementation(() => {});
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const error = jest.spyOn(console, "error").mockImplementation(() => {});

		const answer = await h.runtime.ask("redacta el reporte ejecutivo de octubre", "t-redactor");

		expect(log).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();

		// The redactor's turn ran on ITS own role slot, through the EXPLICIT
		// responder — the delegated-turn pin that mirrors the instance pin.
		expect(h.reportWriter.calls).toHaveLength(2); // the task turn + the tool-result turn
		expect(h.reportWriter.calls.every((call) => call.role === "reportWriter")).toBe(true);
		// And the forwarded task description CARRIED the domain's analysis: the
		// redactor's first (human) turn is the orchestrator's composed hand-off.
		expect(h.reportWriter.calls[0]?.lastType).toBe("human");
		expect(h.reportWriter.calls[0]?.lastContent).toContain("ANALISIS:");

		// The file: ONE .md inside the DEFAULTED temp reports dir, bytes verbatim.
		const files = readdirSync(h.reportsDir).filter((name) => name.endsWith(".md"));
		expect(files).toHaveLength(1);
		const writtenName = files[0] as string;
		const written = readFileSync(join(h.reportsDir, writtenName), "utf-8");
		expect(written).toContain("# Reporte Ejecutivo — Octubre");

		// T2 (agent-output-01): the answer carries the WEB link the tool composed
		// (`/reports/<name>`, the allocated name) — and the filesystem path does
		// NOT leak into the user-facing text.
		expect(answer).toContain(`](/reports/${writtenName})`);
		expect(answer).toContain("/reports/");
		const expectedFilesystemPath = join(h.reportsDir, writtenName);
		expect(answer).not.toContain(expectedFilesystemPath);
	});

	test("the empty hand-off: NO write_report call, and the reply declares the limitation", async () => {
		const h = await agentRtHarness({
			orchestrator: twoStage("NO HUBO ANALISIS"),
			subagents: (): ScriptedTurn => "", // an unusable, empty domain answer
			reportWriter: (): ScriptedTurn => "No puedo redactar el reporte: la tarea no trae análisis utilizables.",
		});

		const log = jest.spyOn(console, "log").mockImplementation(() => {});
		const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		const error = jest.spyOn(console, "error").mockImplementation(() => {});

		const answer = await h.runtime.ask("redacta el reporte ejecutivo de octubre", "t-refusal");

		// The refusal arm of the contract: zero writes (the dir stays empty —
		// which also proves the mkdir never ran), the limitation in the answer,
		// the channels still silent.
		expect(readdirSync(h.reportsDir).filter((name) => name.endsWith(".md"))).toEqual([]);
		expect(answer).toContain("análisis utilizables");
		expect(log).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	});
});

describe("the redactor's skills — the wired disclosure (tracked tree, read-only)", () => {
	test("the wired redactor carries the three reporting skills its SkillsMiddleware block lists", async () => {
		expect(existsSync(TRACKED_SKILLS)).toBe(true);
		const h = await agentRtHarness({
			orchestrator: twoStage("REPORTE"),
			subagents: (): ScriptedTurn => "ANALISIS: base.",
			reportWriter: (messages) => {
				const last = messages[messages.length - 1];
				if (last?.getType() !== "tool") {
					return {
						toolCalls: [{ name: "write_report", args: { title: "t", reportClass: "ejecutivo", content: "x" }, id: "w" }],
					};
				}
				return { text: reportLinkReply(last.content) };
			},
			skills: TRACKED_SKILLS,
		});

		await h.runtime.ask("redacta", "t-skills-for-redactor");

		// The redactor's system message lists the group source and the three
		// real shipped skill paths its prompt maps the classes to. The block
		// label derives from the group source itself (`reporting`), as the S5
		// `/analysis/` pin observed.
		const redSystem =
			h.reportWriter.calls[0]?.messages.find((message) => message.type === "system")?.content ?? "";
		expect(redSystem).toContain("## Skills System");
		expect(redSystem).toContain("**Reporting Skills**: `/reporting/`");
		expect(redSystem).toContain("/reporting/reporte-ejecutivo/SKILL.md");
		expect(redSystem).toContain("/reporting/reporte-anomalias/SKILL.md");
		expect(redSystem).toContain("/reporting/reporte-bajo-demanda/SKILL.md");
	});
});
