/**
 * The prompt templates' binding: tracked files above, construction-time
 * substitution in code.
 *
 * The templates are the single source of the prompts' shape — this file adds
 * data, never wording. Substitution is `replaceAll` on the lowerCamel mustache
 * tokens (`{{ domainTable }}` …), invisible to YAML and to any tooling, so a
 * template that gains a placeholder is a template change plus one line here and
 * never a hardcoded string re-buried in TS.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DomainDefinition, KPIDefinition } from "config";
import orchestratorTemplate from "./prompts/orchestrator.md" with { type: "text" };
import subagentTemplate from "./prompts/subagent.md" with { type: "text" };
import reportWriterTemplate from "./prompts/report-writer.md" with { type: "text" };

/**
 * The per-call, UNCACHED mounted read — slice 2 of the config-folder card.
 *
 * A `promptsDir` argument means "mount the templates from HERE": the file is
 * read from the injected path (never derived from `import.meta` — G1's ban —
 * and never module state, the global-reset ban), ON EVERY CALL, so
 * static-vs-mounted is provable per call and a half-mounted tree fails loudly
 * at the read (a silent per-template fallback would mask a mount that lost one
 * file). Absent argument → the static import serves: the in-repo tracked
 * templates stay the always-available fallback, which is what keeps a fresh
 * clone with no `PROMPTS_PATH` on the current shape.
 */
function mountOtherwise(promptsDir: string | undefined, file: string, fallback: string): string {
	if (promptsDir === undefined) {
		return fallback;
	}
	return readFileSync(join(promptsDir, file), "utf-8");
}

/**
 * The orchestrator's prompt: the template plus the real domain table, one row
 * per domain, in the catalogue's deterministic order. The row's `- domain-<id>`
 * form matches the `SubAgent.name` the task tool selects by, so the model's
 * table IS the routing directory.
 */
export function orchestratorPrompt(domains: DomainDefinition[], promptsDir?: string): string {
	const table = domains
		.map((d) => `- domain-${d.id} — ${d.name}: ${d.description} (owns: ${d.responsibility})`)
		.join("\n");
	return mountOtherwise(
		promptsDir,
		"orchestrator.md",
		orchestratorTemplate,
	).replaceAll("{{ domainTable }}", table);
}

/** The digest line an empty-domain subagent gets: its catalogue is not generated yet. */
export const EMPTY_KPI_DIGEST = "KPIs are being generated for this domain; run list_kpis to check.";

/** One digest entry: id — name, the shape `list_kpis` echoes back. */
export function kpiDigest(kpis: KPIDefinition[]): string {
	return kpis.length === 0
		? EMPTY_KPI_DIGEST
		: kpis.map((k) => `${k.id} — ${k.name}`).join("; ");
}

/**
 * One subagent's prompt: the template plus the domain's real identity and its
 * KPI digest (or the empty-domain line when the catalogue has none yet).
 */
export function subagentPrompt(domain: DomainDefinition, kpis: KPIDefinition[], promptsDir?: string): string {
	return mountOtherwise(promptsDir, "subagent.md", subagentTemplate)
		.replaceAll("{{ domainName }}", domain.name)
		.replaceAll("{{ domainId }}", domain.id)
		.replaceAll("{{ domainResponsibility }}", domain.responsibility)
		.replaceAll("{{ kpiDigest }}", kpiDigest(kpis));
}

/**
 * The redactor's prompt: the authored template, bound as-is.
 *
 * There is deliberately NO placeholder, because nothing here is
 * per-construction: the analyses arrive inside the orchestrator's task
 * description, and the class procedures live in the `/reporting/` skills,
 * whose names the redactor's SkillsMiddleware block already lists — a
 * domain-style digest would duplicate data the task carries. The
 * load/substitution machinery stays the seam: a token that ever earns a value
 * adds one `replaceAll` line here, nothing else.
 */
export function reportWriterPrompt(promptsDir?: string): string {
	return mountOtherwise(promptsDir, "report-writer.md", reportWriterTemplate);
}
