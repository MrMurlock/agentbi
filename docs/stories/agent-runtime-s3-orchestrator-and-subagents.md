# Agent runtime S3 — the orchestrator, per-domain subagents, and git-tracked prompt files

- Status: Done (1d32acf)
- Classification: **architectural.** deepagents' `createDeepAgent` orchestrator + one `SubAgent` per
  domain, built ONCE at startup; prompts leave hardcoded strings and become **git-tracked template
  files** loaded via Bun text imports. Simplified by user directive (shape v7): `ask()` returns the
  plain final answer via plain `agent.invoke()` — no progress/provenance machinery. Series
  **S1→S4** — depends on S1 (conf roles, chat-model factory) and S2 (the six tools).
  **AGENTS.md / docs cross-updates are owned by S4.**

## Outcome

`apps/server/src/agents/agent-runtime.ts` exposes `createAgentRuntime(deps)` — constructed once at
startup (config is memoized, domains are predefined; per-request construction would graph-compile per
request and break checkpointer thread continuity) — whose `ask(prompt, threadId?) → Promise<string>`
delegates via deepagents' built-in `task` tool to one subagent per domain and returns the orchestrator's
aggregated final answer. One `SubAgent` per domain carries the six S2 KPI tools plus the
`search_company_context` document-search tool (the search tool is deliberately OUTSIDE the KPI
registry contract; rag-s4). Orchestrator and subagents
may use DIFFERENT models (conf's `llm.orchestrator` / `llm.subagents` roles; `SubAgent.model` is
spec-native). Prompts render from **tracked** `.md` template files, with domain/KPI interpolation in
code — no hardcoded prompt strings.

## Scenarios

- Given the committed catalogue and conf roles, when `ask("…", threadId)` runs offline against the
  scripted model, then the orchestrator makes one `task` call per relevant domain and `ask()` resolves
  to the scripted final answer — the whole returned contract.
- Given the prompt templates, when subagent specs are built, then each constructed system prompt carries
  the real domain values and the domain's KPI digest, and NO unresolved `{{` placeholder remains.
- Given two `ask`s with the same threadId (MemorySaver, offline), when the second runs, then the
  checkpointer state is reused; a fresh threadId starts clean.
- Given a conf with differing `llm.orchestrator` / `llm.subagents` models, when the runtime is
  constructed, then each role slot gets its conf-declared model.

## Constraints

- **v7 simplification (binding):** `ProgressLine`, `onProgress`, `collectDelegations`, `usedKpis`
  harvesting, `perDomain` aggregation, and the `streamEvents(v3)` projection REMOVED — plain
  `agent.invoke()`; the runtime returns nothing but the answer string; the experimental-stream risk is
  gone with it.
- The forced `"KPIs used: <ids>"` prompt line is DROPPED (no consumer since v7). KPI citation stays
  informal behavioural guidance in the templates.
- Gates G1–G4: the text imports introduce no `import.meta`; no `new ConfigLoader`, no
  second `publish` (deps are injected); no test reaches `main.ts`.
- Packages stay agent-free: prompts, runtime, and domain binding live only under `apps/server/src/agents/`.

## Interface — prompts (files, loading, placeholders)

```md
<!-- apps/server/src/agents/prompts/orchestrator.md (TRACKED; content per shape v7 §7.1) -->
You are the BI orchestrator for this operational database. You answer by delegating to domain agents and aggregating their findings.

Domains (name each task call with the subagent name shown):
{{ domainTable }}

Rules:
1. Split the user's question by domain. Make ONE task call per relevant domain subagent — never mention a domain twice.
2. Give each task call a complete sub-question in one paragraph; the subagent cannot ask you follow-ups.
3. NEVER answer a domain-data question from your own knowledge. If no listed domain plausibly owns a sub-question, answer that part directly saying it is out of the available domains.
4. Aggregate every domain answer into ONE final reply, plain text, no markdown tables; mention the KPI ids the subagents cited where they matter to the user.
```

```md
<!-- apps/server/src/agents/prompts/subagent.md (TRACKED; content per shape v7 §7.2) -->
You answer BI questions for the domain "{{ domainName }}" (id: {{ domainId }}).
Responsibility: {{ domainResponsibility }}
Other domains' questions belong to the orchestrator; if a requested KPI is outside your domain, say so instead of guessing.

Rules:
1. Reach data ONLY through your tools. Never invent SQL, KPI ids, or column names — your domain's KPIs (list_kpis) are your primary path; get_kpi executes ANY KPI id you are given.
2. Before reasoning on a reference, call describe_database once to learn the whole database's tables and columns; your domain's KPIs stay your primary path — the wider schema is for operating on a reference you already produced.
3. get_kpi returns a data reference (id, row count, columns) plus a small sample; use describe_reference and read_reference — and operate_reference (filter / aggregate / join / sample) to build on a reference — before drawing conclusions. Cite rowCount when it matters, and name the KPI ids behind your numbers.
4. Answer in at most 5 sentences unless the question explicitly asks for detail; include the decisive numbers.
KPIs available: {{ kpiDigest }}
```

```md
<!-- apps/server/src/agents/prompts/report-writer.md (TRACKED, SEEDED IN S3, LOADED NOWHERE) —
     the future report slice's ENTIRE pre-provision: this file + the conf.llm.reportWriter role.
     Seeded with a placeholder header; content authored by that slice. -->
# Report writer (future slice) — {{ placeholder }}
```

**Loading (chosen and VERIFIED on the installed bun before writing this card):** Bun static text
imports — `import template from "./prompts/orchestrator.md" with { type: "text" }` — no runtime path
resolution, cwd-independent, no `import.meta` (gate G1 safe). The repo's tsconfig (`module: "Preserve"`,
`moduleResolution: "bundler"`) parses import attributes natively; the ONLY accommodation is a one-line
ambient file — `src/agents/prompts/prompts.d.ts`:

```ts
declare module "*.md" { const text: string; export default text }
```

(Without it TS has no `.md` module info — a compile-time error, never runtime. Alternative (b)
`readFileSync` was REJECTED: path resolution without `import.meta` is cwd-fragile — the fragility G1
exists to prevent.) Placeholders: lowerCamel mustache (`{{ domainName }}` …), substituted in code —
invisible to YAML, no tooling.

## Interface — the runtime

```ts
// apps/server/src/agents/prompts-binding.ts (illustrative)
import orchestratorTemplate from "./prompts/orchestrator.md" with { type: "text" };
import subagentTemplate from "./prompts/subagent.md" with { type: "text" };

export function orchestratorPrompt(domains: DomainDefinition[]): string {
	const table = domains.map((d) => `- domain-${d.id} — ${d.name}: ${d.description} (owns: ${d.responsibility})`).join("\n");
	return orchestratorTemplate.replaceAll("{{ domainTable }}", table);
}

export function subagentPrompt(domain: DomainDefinition, kpis: KPIDefinition[]): string {
	const digest =
		kpis.length === 0
			? "KPIs are being generated for this domain; run list_kpis to check."
			: kpis.map((k) => `${k.id} — ${k.name}`).join("; ");
	return subagentTemplate
		.replaceAll("{{ domainName }}", domain.name)
		.replaceAll("{{ domainId }}", domain.id)
		.replaceAll("{{ domainResponsibility }}", domain.responsibility)
		.replaceAll("{{ kpiDigest }}", digest);
}
```

```ts
// apps/server/src/agents/agent-runtime.ts (illustrative — the WHOLE runtime is this + lastAiText)
import { createDeepAgent } from "deepagents";

export interface AgentRuntimeDeps {
	configLoader: ConfigLoader;
	dataLayer: DataLayer;
	models: { orchestrator: BaseLanguageModel; subagents: BaseLanguageModel }; // conf roles; MAY differ
	allowNativeSql?: boolean;            // default false; S2's registration-only seam
}

export interface AgentRuntime {
	/** One question → orchestrator → task → domain subagents → the PLAIN final answer.
	 *  threadId is a CALLER-SUPPLIED argument (the REPL/session owns it); v7 record: Promise<string>. */
	ask(prompt: string, threadId?: string): Promise<string>;
	listDomains(): Promise<{ id: string; name: string; kpis: number }[]>;
	listKpis(domainId?: string): Promise<string>;
}

export async function createAgentRuntime(deps: AgentRuntimeDeps): Promise<AgentRuntime> {
	const cfg = await deps.configLoader.get();
	const subagents = await buildDomainSubagentSpecs(deps.configLoader, deps.dataLayer, deps.models.subagents, {
		allowNativeSql: deps.allowNativeSql,
	});
	const agent = createDeepAgent({
		model: deps.models.orchestrator,
		subagents,
		systemPrompt: orchestratorPrompt(cfg.domains), // prompts/orchestrator.md + code-built domain table
		checkpointer: true, // in-memory; Postgres saver + the Prisma checkpointer schema are the later swap
	});
	return {
		async ask(prompt, threadId) {
			const thread = threadId ?? `ask-${crypto.randomUUID()}`;
			// PLAIN invoke (the v1 approach; the v7 simplification) — no projection, no events, no harvest.
			const state = await agent.invoke(
				{ messages: [{ role: "user", content: prompt }] },
				{ configurable: { thread_id: thread } },
			);
			return lastAiText(state); // the answer IS the runtime's whole output
		},
		listDomains: async () => (await deps.configLoader.get()).domains.map(
			(d) => ({ id: d.id, name: d.name, kpis: cfg.kpis.filter((k) => k.domain === d.id).length }),
		),
		listKpis: async (domainId) => { /* digest or repairable unknown-domain hint */ },
	};
}

function lastAiText(state: { messages: Array<{ getType: () => string; text?: string }> }): string {
	for (let i = state.messages.length - 1; i >= 0; i -= 1) {
		const message = state.messages[i];
		if (message.getType() === "ai") return message.text ?? "";
	}
	return "";
}
```

```ts
// apps/server/src/agents/domain-subagents.ts (illustrative; updated since S4 to
// the DELIVERED shape: the keyed `toolByName` map compile-checked against
// `DOMAIN_TOOL_NAMES` — this card's original snippet showed a positional
// six-array with a false "compile-checked six" comment; rag-s4 extends the
// registry to seven names)
const shared = makeKpiTools(configLoader, dataLayer, options);
const sharedContext = makeContextTools(dataLayer);
return cfg.domains.map((domain: DomainDefinition) => {
	const kpis = kpisByDomain.get(domain.id) ?? [];
	// A missing or typo'd key is a missing/excess-property compile error, not a
	// silent capability leak — and REGISTRY order is the records order, so the
	// pinned `DOMAIN_TOOL_NAMES` order IS the authority, not a second list beside it.
	const toolByName = {
		get_kpi: shared.getKpi,
		describe_reference: shared.describeReference,
		read_reference: shared.readReference,
		operate_reference: shared.operateReference,
		describe_database: shared.describeDatabase,
		search_company_context: sharedContext.searchCompanyContext,
		// list_kpis is bound per subagent — the ONLY value that differs between domains:
		list_kpis: shared.makeListKpis(domain.id),
	} satisfies Record<DomainToolName, KpiTool<unknown>>;
	const records = DOMAIN_TOOL_NAMES.map((name) => toolByName[name]);
	return {
		name: `domain-${domain.id}`, // deepagents-safe; what the task tool's model selects by
		description: `${domain.name}: ${domain.description}`,
		systemPrompt: subagentPrompt(domain, kpis),   // FILE template + code substitution
		tools: records.map(asLangChainTool) as SubAgent["tools"],
		model, // per-conf "subagents" role — orchestrator and subagents MAY differ
	} satisfies SubAgent;
});
```

## Delivery slices (this card IS slice 3)

1. **Runtime + subagents + prompts + the offline verification.** S4 wires the entry point; the hono
   route stays absent.
   verification: scripted `BaseChatModel` (40-line `ScriptedLLM`-style `BaseChatModel` subclass
   emitting standard `AIMessage.tool_calls` — the harness consumes them via `bindTools`) + Memory
   adapters + temp-root ConfigLoader fixture; NO keys, NO infra, NO network. One operator-run live
   smoke (`OPENCODE_API_KEY`) validates the chosen Zen model's tool-calling (carried risk).

## Verification

- Profile: **pure-plus** (scripted chat model offline; prompt-file loading exercised inside `bun test`).
- Evidence: the AC set below; gates G1–G4 green; root `bun run test` 4/4.
- Rationale: delegation semantics are orchestratable offline with the scripted model; prompt fidelity
  is a construction-time string assertion; `invoke()` removes any upstream experimental surface from
  the proof path.

## Acceptance criteria

1. Offline end-to-end: one `task` call per relevant domain; each subagent received exactly
   `DOMAIN_TOOL_NAMES` — the six S2 KPI tools plus `search_company_context` (as amended by rag-s4),
   nothing else when `allowNativeSql=false`; `ask()` resolves to the scripted final answer text — the
   ENTIRE contract.
2. **Prompt files**: tracked (`git ls-files apps/server/src/agents/prompts` non-empty); `bun test`
   loads them through the text imports and the ambient `*.md` declaration compiles under
   `tsc --noEmit` as exercised by the suite; the CONSTRUCTED orchestrator prompt contains the real
   domain table and each subagent prompt contains its four placeholders replaced (or the empty-domain
   digest line); NO unresolved `{{` token remains in any constructed prompt (asserted).
3. Thread continuity: same `threadId` reuses checkpointer state (MemorySaver, offline); a fresh one
   starts clean; an omitted one gets a runtime-generated id.
4. Models: the two role slots receive their conf-declared models; construction with a missing key
   fails naming the key; both providers constructible without network.
5. Gates G1–G4 green (text imports introduce no `import.meta`); suite stays infra-free;
   `bun run test` 4/4.

## Out of scope

- The report-writer SUBAGENT (its pre-provision = the seeded `report-writer.md` + the conf role — the
  whole lean seam). Hono route, REPL loop (S4). Token streaming. ANY progress/provenance mechanism
  (removed by the v7 directive).

## Risks

- The chosen Zen model id's **tool-calling** support is unverified until the live smoke (fallback =
  one conf edit to `llm.subagents.provider: google`; no code change; no experimental-stream risk left).
- The `*.md` ambient declaration must ship in this slice or the typecheck fails loudly (consistent
  with the fail-loud posture).
- Scripted-model delegation depends on the subclass's emissions matching deepagents' `bindTools`
  consumption — the verified `@langchain/core/testing` pattern covers it.
