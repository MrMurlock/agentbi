/**
 * The redactor: the runtime's first WRITER, born outside the domain registry
 * (`domain-subagents.ts` is one SubAgent per domain and stays exactly that;
 * the redactor is not a domain, so it carries no `DOMAIN_TOOL_NAMES`
 * membership and eleven-tool registry never hears of it).
 *
 * **The spec is one composition bag** — name, Spanish description, the BOUND
 * report-writer prompt, the single adapted tool, the skills group, and the
 * conf-declared `reportWriter` model injected by the caller. The group
 * convention stays in the agent layer, exactly like `DOMAIN_SKILL_SOURCES`
 * beside it: main never names a deepagents-relative path.
 *
 * **`tools` is `write_report` ONLY.** The redactor is a composer, not an
 * analyst: the analyses arrive inside the orchestrator's task description,
 * the class procedures live in the `/reporting/` skills, and re-verifying
 * numbers is the domain subagents' job, soaked before the delegation. One
 * tool is one converted-schema surface, one delegation shape, one suite of
 * pins.
 *
 * **NO `permissions` key — deliberately, the S5-pinned hazard.** Subagent
 * permissions are a FULL REPLACEment of the inherited rule set, so declaring
 * any array would drop the deny-write rule the parent carries (and with it
 * the skills tree's read-only guarantee). The redactor's file access is
 * skills-READ through the shared backend; its write is the app-owned
 * `write_report` tool — not an fs write the rules have to speak about.
 */

import type { SubAgent } from "deepagents";
import { asLangChainTool } from "./domain-subagents";
import { type KpiTool, makeReportTools, type ReportWriteResult } from "./tools";
import { reportWriterPrompt } from "./prompts-binding";

/** The deepagents-relative skill group the report procedures live under — runtime-owned, like `/analysis/`. */
export const REDATOR_SKILL_SOURCES = ["/reporting/"] as const;

/** What `buildRedactorSpec` needs: the conf role's model, and the directories its tool + binding touch. */
export interface RedactorSpecDeps {
	/** The conf's `llm.reportWriter` model, built by the caller. */
	model: SubAgent["model"];
	/** The resolved reports directory the tool delivers into (resolver default, conf override already applied). */
	reportsDir: string;
	/** The resolved plots directory the tool validates `plots` ids against (beside reportsDir, same authority). */
	plotsDir: string;
	/** The prompts root (slice 2): the report binding reads the mounted template when set, the static one otherwise. */
	promptsDir?: string;
}

/**
 * Build the redactor's `SubAgent` spec. The tool record is built here from the
 * injected directory — the redactor owns its own tool bag, nobody else hands
 * it one — and adapted across the langchain boundary exactly like the KPI
 * surface (`asLangChainTool`, the same conversion, the same schema discipline).
 *
 * The `model` is set to the INJECTED instance verbatim: deepagents coalesces
 * an absent or default-ish model to its own default, so the identity pin
 * (`spec.model toBe the injected instance`) is the anti-coalescing guard.
 */
export function buildRedactorSpec({ model, reportsDir, plotsDir, promptsDir }: RedactorSpecDeps): SubAgent {
	const writeReport: KpiTool<ReportWriteResult> = makeReportTools(reportsDir, { plotsDir }).writeReport;
	return {
		name: "redactor",
		description:
			"Redactor de reportes: recibe análisis y evaluaciones ya producidos y escribe el reporte en Markdown " +
			"(clases ejecutivo / anomalias / bajo-demanda) como archivo .md, devolviendo la referencia web del reporte " +
			"(/reports/<nombre>) para el enlace en la respuesta.",
		systemPrompt: reportWriterPrompt(promptsDir),
		tools: [asLangChainTool(writeReport)] as SubAgent["tools"],
		skills: [...REDATOR_SKILL_SOURCES],
		model,
		// ⚠ NO `permissions` here: any declared array REPLACES the inherited
		// deny-write rule set (the S5 hazard). Its absence IS the decision.
	} satisfies SubAgent;
}
