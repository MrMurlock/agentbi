/**
 * One `SubAgent` per domain: the catalogue partitioned into delegable workers.
 *
 * **The tools are the S2 KPI surface plus the rag-s4 document-search tool and
 * the plot tool, scoped by the registry rather than by filtering.** Every
 * subagent's tool records are mapped over `DOMAIN_TOOL_NAMES`: the nine KPI tools
 * unlocked across the whole layer, `list_kpis` bound to ITS domain
 * (`makeListKpis(domain.id)` — the only domain-scoped tool), `search_company_context`
 * from its own factory, and `create_plot` likewise. The toolByName map is
 * compile-checked against `DOMAIN_TOOL_NAMES` — a missing or extra name is a
 * type error, not a silent capability leak.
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
import type { RunnableConfig } from "@langchain/core/runnables";
import { z } from "zod";
import type { ConfigLoader, DomainDefinition, KPIDefinition } from "config";
import type { DataLayer } from "../data-access";
import { type KpiTool, KPI_TOOL_NAMES, makeContextTools, makeKpiTools, type MakeKpiToolsOptions, makePlotTools } from "./tools";
import type { SubAgent } from "deepagents";
import { subagentPrompt } from "./prompts-binding";

/**
 * The ELEVEN tool names a domain subagent must carry — the nine names of the
 * KPI tool surface (the four flat derivation tools `filter_reference`,
 * `aggregate_reference`, `join_reference`, `sample_reference` replaced the
 * former merged `operate_reference` union), rag-s4 adds `search_company_context`
 * to the registry constant, and rag-s6's plot slice adds the last
 * (`create_plot`, from its own factory).
 */
export const DOMAIN_TOOL_NAMES = [...KPI_TOOL_NAMES, "search_company_context", "create_plot"] as const;

/** Every name `DOMAIN_TOOL_NAMES` declares — the ONE authority the keyed registration map is checked against. */
type DomainToolName = (typeof DOMAIN_TOOL_NAMES)[number];

/**
 * Adapt one S2 tool record to a langchain tool instance for deepagents.
 * The record stays the owner: name, description and schema are copied, the
 * runtime calls the record's `invoke` (S2's parse + error table intact).
 *
 * The per-invoke session channel is wired HERE, the one place the graph's
 * config shape is named: the graph hands every tool call its own
 * `RunnableConfig`, and `configurable.thread_id` (ADR-0003's thread id) is
 * forwarded as the record's `{ sessionId }`. No config → `undefined` — the
 * operation stays unbooked, same as before the channel existed.
 *
 * The schema crosses as PLAIN JSON SCHEMA, converted once here: deepagents
 * converts tool schemas through its own (older) zod copy, and handing it our
 * zod instances trips the cross-version JSON-schema processor. A static
 * converted schema carries the same declared shape for model selection — the
 * validation stays where it has always been, in the record's `invoke`.
 */
export function asLangChainTool(record: KpiTool): unknown {
	return tool(
		async (input: unknown, config: RunnableConfig) =>
			await record.invoke(input, { sessionId: config?.configurable?.thread_id }),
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
 *
 * `plotsDir` is the plot tool's REQUIRED path (compiled, like `reportsDir`),
 * and `skills` is a plain optional pass-through (the group decision is the
 * caller's, this file never names a deepagents-relative path): every spec
 * carries it so its `SkillsMiddleware` exists at all —
 * custom subagents do NOT inherit the orchestrator's skills — and NO spec ever
 * declares its own `permissions`, which would REPLACE the inherited deny-write
 * rule instead of merging with it. Undefined keeps the field out entirely: the
 * spec shape stays the pre-skills one.
 */
export async function buildDomainSubagentSpecs(
	configLoader: ConfigLoader,
	dataLayer: DataLayer,
	model: SubAgent["model"],
	options: MakeKpiToolsOptions = {},
	/** The resolved plots dir the plot tool writes into — required, like `reportsDir` for the redactor. */
	plotsDir: string,
	/** One group of deepagents-relative skill sources; the S5 pass-through positional. */
	skills?: readonly string[],
	/**
	/**
	 * Middleware appended to EVERY domain spec (`SubAgent.middleware` — deepagents
	 * delivers spec-level middleware after the default one per subagent). The
	 * context-error shield rides this seam: top-level `createDeepAgent` middleware
	 * never reaches non-forked subagents, so the spec is the only mount that
	 * reaches `search_company_context`. Omitted keeps every spec's bag byte-identical.
	 */
	middleware?: SubAgent["middleware"],
	/**
	 * The prompts root (slice 2 of the config-folder card): passed through to
	 * every spec's `subagentPrompt` binding call's optional trailing argument.
	 * Omitted → the static tracked templates serve, byte-identical.
	 */
	promptsDir?: string,
): Promise<SubAgent[]> {
	const cfg = await configLoader.get();
	const kpisByDomain = new Map<string, KPIDefinition[]>();
	for (const kpi of cfg.kpis) {
		const list = kpisByDomain.get(kpi.domain) ?? [];
		list.push(kpi);
		kpisByDomain.set(kpi.domain, list);
	}

	const shared = makeKpiTools(configLoader, dataLayer, options);
	// The search tool's own factory, beside the KPI surface, over the SAME
	// injected layer — the S2 injection shape, mirrored.
	const sharedContext = makeContextTools(dataLayer);
	// The plot tool's own factory, beside the KPI surface, over the SAME
	// injected layer — the caller adapts `dataLayer.read` behind the getter;
	// the tool never imports the facade. `plotsDir` is a REQUIRED parameter
	// (compile-checked), so an absent dir is a construction-time type error,
	// not a deferred runtime failure.
	const sharedPlots = makePlotTools({
		plotsDir,
		getRows: async (referenceId, limit) => await dataLayer.read(referenceId, { limit }),
	});
	return cfg.domains.map((domain: DomainDefinition) => {
		const kpis = kpisByDomain.get(domain.id) ?? [];
		// The keyed record: compile-checked completeness against
		// `DOMAIN_TOOL_NAMES` — a missing key is a missing-property error, an
		// extra (or typo'd) key an excess-property error — and REGISTRY order is
		// the records order, so the pinned order IS the authority, not a second
		// list beside it. `list_kpis` is the only per-domain value.
		const toolByName = {
			get_kpi: shared.getKpi,
			describe_reference: shared.describeReference,
			read_reference: shared.readReference,
			filter_reference: shared.filterReference,
			aggregate_reference: shared.aggregateReference,
			join_reference: shared.joinReference,
			sample_reference: shared.sampleReference,
			describe_database: shared.describeDatabase,
			search_company_context: sharedContext.searchCompanyContext,
			create_plot: sharedPlots.createPlot,
			// list_kpis is bound per subagent — the ONLY value that differs between domains:
			list_kpis: shared.makeListKpis(domain.id),
		} satisfies Record<DomainToolName, KpiTool<unknown>>;
		const records = DOMAIN_TOOL_NAMES.map((name) => toolByName[name]);
		return {
			name: `domain-${domain.id}`,
			description: `${domain.name}: ${domain.description}`,
			systemPrompt: subagentPrompt(domain, kpis, promptsDir),
			tools: records.map(asLangChainTool) as SubAgent["tools"],
			model,
			// The shield rides the spec seam (deepagents appends spec middleware
			// after the default one per subagent); omitted leaves the field out.
			...(middleware ? { middleware } : {}),
			// The group arrives whole (the boolean-with-undefined wiring above
			// rests on empty arrays mounting nothing); omitted leaves the bag byte-identical.
			...(skills ? { skills } : {}),
		} satisfies SubAgent;
	});
}
