/**
 * One `SubAgent` per domain: the catalogue partitioned into delegable workers.
 *
 * **The tools are the S2 surface, scoped by the factory rather than by filtering.**
 * Each subagent receives the literal six-element array: `list_kpis` bound to ITS
 * domain (`makeListKpis(domain.id)` — the only domain-scoped tool in the
 * surface), plus the five shared tools unlocked across the whole layer. The
 * literal is compile-checked, so a seventh (or a missing) tool is a type error,
 * not a silent capability leak.
 *
 * **The name is the routing key.** `domain-<id>` is what the `task` tool's
 * model selects by, and it is also the form the orchestrator prompt's domain
 * table shows — the model's directory and the backend's registry are the same
 * list by construction.
 *
 * The model is the conf's `subagents` role, handed in by the caller — the
 * orchestrator and subagents MAY need different models, and that decision is
 * the caller's, not this file's.
 *
 * deepagents consumes langchain tool instances, not the S2 local records, so
 * each record is adapted here (`@langchain/core/tools` `tool()`): same name,
 * same description, same zod schema — the schema is what carries S2's
 * validation over the graph boundary unchanged.
 */

import { tool } from "@langchain/core/tools";
import { z } from "zod";
import type { ConfigLoader, DomainDefinition, KPIDefinition } from "config";
import type { DataLayer } from "../data-access";
import { type KpiTool, KPI_TOOL_NAMES, makeKpiTools, type MakeKpiToolsOptions } from "./tools";
import type { SubAgent } from "deepagents";
import { subagentPrompt } from "./prompts-binding";

/** The six tool NAMES a domain subagent must carry — `kpi-tools` is the ONE authority for the list. */
export const DOMAIN_TOOL_NAMES = KPI_TOOL_NAMES;

/**
 * Adapt one S2 tool record to a langchain tool instance for deepagents.
 * The record stays the owner: name, description and schema are copied, the
 * runtime calls the record's `invoke` (S2's parse + error table intact).
 *
 * The schema crosses as PLAIN JSON SCHEMA, converted once here: deepagents
 * converts tool schemas through its own (older) zod copy, and handing it our
 * zod instances trips the cross-version JSON-schema processor. A static
 * converted schema carries the same declared shape for model selection — the
 * validation stays where it has always been, in the record's `invoke`.
 */
export function asLangChainTool(record: KpiTool): unknown {
	return tool(
		async (input: unknown) => await record.invoke(input),
		{
			name: record.name,
			description: record.description,
			schema: z.toJSONSchema(record.schema, { io: "input", target: "openapi-3.0" }),
			// Field-level parse detail travels with the tool error, so the S2
			// canonical repairable rows stay visible to the model across the
			// graph boundary instead of flattening to a bare failure string.
			verboseParsingErrors: true,
		} as unknown as Parameters<typeof tool>[1],
	);
}

/**
 * Build one SubAgent per domain, from the loader's live memo.
 *
 * The tools share ONE `makeKpiTools` surface (one data layer, one loader — the
 * S2 invariants), and the `allowNativeSql` seam is governed here exactly as it
 * is at construction: `false` (default) is absence, not refusal.
 */
export async function buildDomainSubagentSpecs(
	configLoader: ConfigLoader,
	dataLayer: DataLayer,
	model: SubAgent["model"],
	options: MakeKpiToolsOptions = {},
): Promise<SubAgent[]> {
	const cfg = await configLoader.get();
	const kpisByDomain = new Map<string, KPIDefinition[]>();
	for (const kpi of cfg.kpis) {
		const list = kpisByDomain.get(kpi.domain) ?? [];
		list.push(kpi);
		kpisByDomain.set(kpi.domain, list);
	}

	const shared = makeKpiTools(configLoader, dataLayer, options);
	return cfg.domains.map((domain: DomainDefinition) => {
		const kpis = kpisByDomain.get(domain.id) ?? [];
		// The literal six: compile-checked length. `makeListKpis` is bound per
		// subagent — the ONLY tool in the array that differs between domains.
		const records = [
			shared.makeListKpis(domain.id),
			shared.getKpi,
			shared.describeReference,
			shared.readReference,
			shared.operateReference,
			shared.describeDatabase,
		];
		return {
			name: `domain-${domain.id}`,
			description: `${domain.name}: ${domain.description}`,
			systemPrompt: subagentPrompt(domain, kpis),
			tools: records.map(asLangChainTool) as SubAgent["tools"],
			model,
		} satisfies SubAgent;
	});
}
