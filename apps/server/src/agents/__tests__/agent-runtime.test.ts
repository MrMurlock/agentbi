/**
 * The agent runtime, offline end-to-end: the REAL deepagents graph —
 * orchestrator, `task` delegation, per-domain subagents (each carrying the
 * adapted S2 tool surface), a MemorySaver checkpointer — driven by scripted
 * role models. No keys, no network, no progress machinery (v7 removed it;
 * plain `agent.invoke()` is all `ask` does).
 *
 * Two scopes, split on what each can honestly prove:
 * - **Spec level** (`buildDomainSubagentSpecs`): the subagent specs the runtime
 *   is composed from — the six KPI tools plus the rag-s4 document-search tool
 *   per domain, in the registry's own order, the empty-domain digest, the model
 *   slot, the native-SQL seam.
 * - **Runtime level** (`createAgentRuntime`): delegation, prompts as the models
 *   actually receive them, thread continuity through the checkpointer, the
 *   `list_*` helpers, and one full tool roundtrip INSIDE the graph.
 */

import { describe, expect, jest, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AIMessage, type BaseMessage, HumanMessage } from "@langchain/core/messages";
import type { AgentMiddleware } from "langchain";
import { MemoryStructuredStore } from "data-integration";
import type { ConfigLoader, KPIDefinition } from "config";
import {
	agentRtHarness,
	type ScriptedTurn,
	ScriptedChatModel,
	writeConfigRoot,
} from "./scripted";
import { asLangChainTool, buildDomainSubagentSpecs, DOMAIN_TOOL_NAMES } from "../domain-subagents";
import { buildRedactorSpec } from "../redactor";
import { lastAiText } from "../agent-runtime";
import { contextErrorShield } from "../tools";
import { ToolSurfaceError, makeKpiTools } from "../tools";

/** The scripted orchestrator: ONE task call, then the aggregate citing the subagent's reply. */
function oneTaskThenAggregate(
	subagentName: string,
	subquestion: string,
	finalText: string,
): (messages: BaseMessage[]) => ScriptedTurn {
	return (messages: BaseMessage[]) => {
		const last = messages[messages.length - 1];
		if (last?.getType() !== "tool") {
			const call = { description: subquestion, subagent_type: subagentName };
			return {
				toolCalls: [{ name: "task", args: call, id: `call-${subagentName}` }],
			};
		}
		// The aggregate turn: the ToolMessage carries the subagent's composed reply.
		const toolText = last?.content;
		return {
			text: typeof toolText === "string" && toolText.length > 0 ? `${finalText}|cited: ${toolText}` : finalText,
		};
	};
}

/** The subagent's one-pass answer: no tool calls, the composed reply. */
const subagentAnswers = (reply: string) => (): ScriptedTurn => reply;

/** A throwaway plots dir for the direct spec-level construction; rmSync-free — one temp file per test run of this suite is the accepted cost. */
const plotDir = (): string => mkdtempSync(join(tmpdir(), "plots-spec-"));

describe("ask — the delegated end-to-end (offline)", () => {
	/** AC 1: one task call to the right subagent; ask() resolves to the scripted final answer. */
	test("AC 1: one task call to the right subagent; ask() resolves to the scripted final answer", async () => {
		const subReply = "Los ingresos del periodo subieron; KPI revenue_by_month lo confirma.";
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate(
				"domain-comercial",
				"¿Cómo van las ventas comerciales este periodo?",
				"LA RESPUESTA FINAL",
			),
			subagents: subagentAnswers(subReply),
		});

		const answer = await h.runtime.ask("¿Cómo va el negocio?", "thread-e2e");

		expect(answer).toBe(`LA RESPUESTA FINAL|cited: ${subReply}`);
		// The orchestrator model made exactly one delegation decision and one
		// aggregate decision — two calls, nothing more — and the graphs
		// `human → ai(tool_calls) → tool → ai` is the shape the runs took.
		expect(h.orchestrator.calls).toHaveLength(2);
		const types = h.orchestrator.calls.map((c) => c.lastType);
		expect(types).toEqual(["human", "tool"]);
		// The subagent ran exactly once, on ITS own role slot.
		expect(h.subagents.calls).toHaveLength(1);
		expect(h.subagents.calls.every((c) => c.role === "subagents")).toBe(true);
		// And the task tool forwarded the complete sub-question as the subagent's
		// human message.
		expect(h.subagents.calls[0]?.lastContent).toContain("¿Cómo van las ventas comerciales este periodo?");
	});

	/** AC 1's multi-domain half: ONE orchestrator turn, TWO task calls, BOTH subagents ran. */
	test("two task calls in one turn delegate to both subagents, and the aggregate cites both replies", async () => {
		// One shared subagent model serves every domain: each subagent's OWN
		// system prompt is its identity, so the script keys the reply on it.
		const subagents = (messages: BaseMessage[]): ScriptedTurn => {
			// The system message is the rendered prompt (possibly as content blocks);
			// flatten as the message's own text getter would.
			const content = messages.find((m) => m.getType() === "system")?.content;
			const text =
				typeof content === "string"
					? content
					: Array.isArray(content)
						? content.map((block) => ("text" in block ? String(block.text) : "")).join("")
						: "";
			return text.includes("(id: comercial)") ? "R-COMET" : "R-LOG";
		};
		const h = await agentRtHarness({
			orchestrator: (messages: BaseMessage[]) => {
				const last = messages[messages.length - 1];
				if (last?.getType() !== "tool") {
					return {
						toolCalls: [
							{ name: "task", args: { description: "ventas del periodo", subagent_type: "domain-comercial" }, id: "c-c" },
							{ name: "task", args: { description: "pedidos del periodo", subagent_type: "domain-logistica" }, id: "c-l" },
						],
					};
				}
				// The aggregate: every ToolMessage the two delegations produced.
				const citations = messages
					.filter((m) => m.getType() === "tool")
					.map((m) => (typeof m.content === "string" ? m.content : ""))
					.filter((text) => text.length > 0);
				return { text: `BOTH: ${citations.join(" AND ")}` };
			},
			subagents,
		});

		const answer = await h.runtime.ask("pregunta", "thread-multi");
		expect(answer).toBe("BOTH: R-COMET AND R-LOG");
		// Both subagents ran — each with its own rendered system prompt, the
		// delegation decision's evidence that these are different compiled agents.
		expect(h.subagents.calls).toHaveLength(2);
		const systemPrompts = h.subagents.calls.map((c) => c.messages.find((m) => m.type === "system")?.content ?? "");
		expect(systemPrompts.some((prompt) => prompt.includes("(id: comercial)"))).toBe(true);
		expect(systemPrompts.some((prompt) => prompt.includes("(id: logistica)"))).toBe(true);
	});
});

describe("the domain subagent specs", () => {
	/** The fixture root's own loader + an unused memory data layer. */
	interface SpecHarness {
		loader: ConfigLoader;
		subagents: ScriptedChatModel;
		specs: Awaited<ReturnType<typeof buildDomainSubagentSpecs>>;
	}

	async function specHarness(): Promise<SpecHarness> {
		const root = writeConfigRoot();
		const dataModule = await import("data-integration");
		const configModule = await import("config");
		const loader = new configModule.ConfigLoader(root) as ConfigLoader;
		const dataLayer = new dataModule.DataIntegration({
			engines: { structured: new MemoryStructuredStore() },
		});
		const subagents = new ScriptedChatModel({
			role: "subagents",
			respond: (): ScriptedTurn => "S",
		});
		const specs = await buildDomainSubagentSpecs(loader, dataLayer, subagents, {}, plotDir(), undefined);

		return { loader, subagents, specs };
	}

	/** AC 1 (spec half, as amended): the six KPI tools plus the two capability tools, in the registry's own order. */
	test("each subagent spec receives the six S2 KPI tools, search_company_context and create_plot, in the pinned order", async () => {
		const { specs } = await specHarness();

		expect(specs.map((subAgent) => subAgent.name)).toEqual([
			"domain-comercial",
			"domain-finanzas",
			"domain-logistica",
		]);
		for (const spec of specs) {
			const names = (spec.tools ?? []).map((t: { name?: string }) => String(t.name));
			expect(names).toEqual([...DOMAIN_TOOL_NAMES]);
			// The literal pin, since the toEqual above is a tautology for any name
			// the imported array itself forgot: the plot tool must reach every
			// subagent BY NAME (the search_company_context precedent beside it).
			expect(names).toContain("create_plot");
		}
	});

	/** rag-s4's amendment, pinned by name: the search tool is present in the registry and per subagent. */
	test("search_company_context, rides DOMAIN_TOOL_NAMES and reaches every subagent", async () => {
		const { specs } = await specHarness();

		expect(DOMAIN_TOOL_NAMES).toContain("search_company_context");
		for (const spec of specs) {
			const names = (spec.tools ?? []).map((t: { name?: string }) => String(t.name));
			expect(names.filter((name) => name === "search_company_context")).toHaveLength(1);
		}
	});

	/** T1's shield-mount seam: the middleware rides the SPEC, the only mount deepagents delivers to non-forked subagents. */
	test("the domain specs carry the context-error shield middleware; the redactor spec carries none", async () => {
		const root = writeConfigRoot();
		const dataModule = await import("data-integration");
		const configModule = await import("config");
		const loader = new configModule.ConfigLoader(root) as ConfigLoader;
		const dataLayer = new dataModule.DataIntegration({
			engines: { structured: new MemoryStructuredStore() },
		});
		const subagents = new ScriptedChatModel({ role: "subagents", respond: (): ScriptedTurn => "S" });
		const shield = contextErrorShield();
		const sentinel = { name: "sentinel-middleware" } as never as AgentMiddleware;

		const specs = await buildDomainSubagentSpecs(loader, dataLayer, subagents, {}, plotDir(), undefined, [shield, sentinel]);

		// Every domain spec — the surface `search_company_context` lives on — carries
		// BOTH middleware, in the given order; and an omitted mount (a specHarness
		// construction) keeps the bag byte-identical.
		for (const spec of specs) {
			expect((spec.middleware ?? []).map((middleware) => middleware.name)).toEqual([shield.name, sentinel.name]);
		}
		const plain = await buildDomainSubagentSpecs(loader, dataLayer, subagents, {}, plotDir(), undefined);
		for (const spec of plain) {
			expect(spec.middleware).toBeUndefined();
		}

		// NOWHERE else: the redactor carries no context tool, so it must not
		// inherit the shield through its own spec either.
		expect(buildRedactorSpec({ model: subagents, reportsDir: plotDir(), plotsDir: plotDir() }).middleware).toBeUndefined();
	});

	/** The bound list_kpis answers for ITS domain — the only domain-scoped tool. */
	test("list_kpis is bound per subagent: comercial's spec lists comercial KPIs only", async () => {
		const { specs } = await specHarness();
		const comercial = specs.find((spec) => spec.name === "domain-comercial");
		const comercialList = (comercial?.tools ?? [])[0] as unknown as {
			invoke: (input: unknown) => Promise<{ id: string }[]>;
		};

		const summaries = await comercialList.invoke({});
		expect(summaries.map((summary) => summary.id).sort()).toEqual(["revenue_by_month", "sales_by_channel"]);
	});

	/** The model slot is the conf's `subagents` role — the instance the caller injected. */
	test("the subagent model slot receives the injected conf role model", async () => {
		const { specs, subagents } = await specHarness();

		for (const spec of specs) {
			expect(spec.model).toBe(subagents);
		}
	});

	/** The empty-domain digest line and the filled one, both in the constructed prompt. */
	test("each constructed subagent prompt carries real domain identity and the right kind of KPI digest", async () => {
		const { specs } = await specHarness();
		const comercial = specs.find((spec) => spec.name === "domain-comercial");
		const logistica = specs.find((spec) => spec.name === "domain-logistica");

		expect(comercial?.systemPrompt).toContain('You answer BI questions for the domain "Comercial" (id: comercial).');
		expect(comercial?.systemPrompt).toContain(
			"KPIs available: revenue_by_month — Revenue by Month; sales_by_channel — Sales by Channel",
		);
		expect(logistica?.systemPrompt).toContain(
			"KPIs available: KPIs are being generated for this domain; run list_kpis to check.",
		);
		// No unresolved tokens anywhere.
		for (const spec of specs) {
			expect(spec.systemPrompt).not.toContain("{{");
		}
	});

	/** The native-SQL seam under either flag; the registry names stay the same shape. */
	test("the domain subagents never carry the native-SQL tool, under either seam flag", async () => {
		const { loader } = await specHarness();
		const dataLayer = new (await import("data-integration")).DataIntegration({
			engines: { structured: new MemoryStructuredStore() },
		});
		const subagents = new ScriptedChatModel({ role: "subagents", respond: (): ScriptedTurn => "S" });

		const without = await buildDomainSubagentSpecs(loader, dataLayer, subagents, {}, plotDir(), undefined);
		const withSeam = await buildDomainSubagentSpecs(loader, dataLayer, subagents, { allowNativeSql: true }, plotDir(), undefined);

		for (const specs of [without, withSeam]) {
			for (const spec of specs) {
				const names = (spec.tools ?? []).map((tool2: { name?: string }) => String(tool2.name));
				expect(names).toEqual([...DOMAIN_TOOL_NAMES]);
			}
		}
	});

	/**
	 * The live-smoke schema fix: Gemini's function-declaration subset speaks an
	 * OpenAPI 3.0 dialect, and zod's default `toJSONSchema` (draft 2020-12) emits
	 * keywords that dialect rejects for the converted tool schemas — `$schema`
	 * (the 2020-12 header) and, per a live 400, `exclusiveMinimum`/`Max`. The
	 * conversion targets `openapi-3.0`, which drops the header and rewrites
	 * 2020-12-only keywords; strict shapes stay. Since the flat-tools swap the
	 * derivation tools carry NO top-level union at all.
	 */
	test("the CONVERTED tool schemas carry no Gemini-rejected keyword, and keep their strict shape", async () => {
		const { specs } = await specHarness();
		const spec = specs[0] as { tools: unknown[] };

		// The keywords a Gemini function-declaration has refused in this stack.
		const REJECTED = ["exclusiveMinimum", "exclusiveMaximum", "$schema", "unevaluatedProperties"];

		const tools = spec.tools as { name: string; schema: unknown }[];
		const filter = convertedSchema(tools.find((t) => t.name === "filter_reference")) as Record<string, unknown>;
		for (const keyword of REJECTED) {
			// The tool whose shaped field wraps a union arm...
			expect(JSON.stringify(filter).includes(keyword)).toBe(false);
		}
		// ...the flat object shape survives: no top-level union of any spelling...
		expect(filter.type).toBe("object");
		expect(filter.oneOf).toBeUndefined();
		expect(filter.anyOf).toBeUndefined();
		expect(filter.properties).toBeDefined();
		// ...and the strict shape (a silent key-drop was S2's own failure mode).
		expect(JSON.stringify(filter).includes('"additionalProperties":false')).toBe(true);

		// ...the whole registry, one pass over the keywords.
		for (const tool of tools) {
			const text = JSON.stringify(convertedSchema(tool));
			for (const keyword of REJECTED) {
				expect(text.includes(keyword)).toBe(false);
			}
		}
	});
});

describe("the adapter's per-invoke session channel", () => {
	/** The derived reference the spying query resolves to; only readSample's mock cares about its shape. */
	const spyReference = {
		id: "ref_spy",
		kind: "derived" as const,
		schema: [],
		rowCount: 1,
		provenance: "ventas",
		createdAt: "2025-01-01T00:00:00.000Z",
	};

	async function adapterHarness() {
		const root = writeConfigRoot();
		const { DataIntegration } = await import("data-integration");
		const configModule = await import("config");
		const loader = new configModule.ConfigLoader(root) as ConfigLoader;
		const dataLayer = new DataIntegration({ engines: { structured: new MemoryStructuredStore() } });
		return { dataLayer, tools: makeKpiTools(loader, dataLayer) };
	}

	test("a fake RunnableConfig's thread_id flows through the adapter into the facade's { session }", async () => {
		const { dataLayer, tools } = await adapterHarness();
		const adapted = asLangChainTool(tools.getKpi) as {
			invoke: (input: unknown, config?: unknown) => Promise<unknown>;
		};
		const query = jest.spyOn(dataLayer, "query").mockResolvedValue(spyReference);
		jest.spyOn(dataLayer, "read").mockResolvedValue({ rows: [], schema: [], rowCount: 0 });

		// The graph's own hand-in: every tool call receives its RunnableConfig,
		// `configurable.thread_id` is the run's conversation thread.
		await adapted.invoke({ kpiId: "money_moved" }, { configurable: { thread_id: "repl-adapter-1" } });

		expect(query.mock.lastCall?.[3]).toEqual({ tag: "kpi:money_moved", session: "repl-adapter-1" });
	});

	test("no config and no direct context → the operation stays unbooked (session undefined)", async () => {
		const { dataLayer, tools } = await adapterHarness();
		const adapted = asLangChainTool(tools.getKpi) as {
			invoke: (input: unknown, config?: unknown) => Promise<unknown>;
		};
		const query = jest.spyOn(dataLayer, "query").mockResolvedValue(spyReference);
		jest.spyOn(dataLayer, "read").mockResolvedValue({ rows: [], schema: [], rowCount: 0 });

		await adapted.invoke({ kpiId: "money_moved" });

		expect(query.mock.lastCall?.[3]).toEqual({ tag: "kpi:money_moved", session: undefined });
	});
});

/** The converted JSON schema of one adapted tool, whatever its internal face. */
function convertedSchema(tool: unknown): unknown {
	const schema = (tool as { schema?: unknown }).schema;
	return schema;
}

describe("lastAiText — the answer extraction", () => {
	/** The reviewer's double-fault shape: several providers' default turn is a block array. */
	test("a block-array AI message resolves to its text, never to an empty string", () => {
		const state = {
			messages: [
				new HumanMessage("pregunta"),
				new AIMessage({ content: [{ type: "text", text: "answer" }] }),
			],
		};
		const answer = lastAiText(state);
		expect(answer).toBe("answer");
	});

	test("the last AI turn wins over newer non-ai messages", () => {
		const state = {
			messages: [
				new HumanMessage("q"),
				new AIMessage("first"),
				new AIMessage("second"),
				new HumanMessage("nudge"),
			],
		};
		expect(lastAiText(state)).toBe("second");
	});
});

describe("ask — prompt fidelity through the real construction", () => {
	/**
	 * AC 2's constructed-prompt half: the orchestrator's model receives the
	 * rendered system prompt with the real domain table — every fixture domain —
	 * and the subagent's model receives its own rendered prompt.
	 */
	test("the orchestrator's first model turn carries the rendered domain table", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-logistica", "sub", "F"),
			subagents: subagentAnswers("logistics ok"),
		});
		await h.runtime.ask("¿Cómo va la logística?", "t-prompts");

		const first = h.orchestrator.calls[0];
		const systemPrompt = first?.messages.find((message) => message.type === "system")?.content ?? "";
		expect(systemPrompt).toContain("- domain-comercial — Comercial");
		expect(systemPrompt).toContain("- domain-logistica — Logística");
		expect(systemPrompt).toContain("- domain-finanzas — Finanzas");
		// The routing names and the ownership line came from the committed
		// catalogue —the model's directory IS the backend registry by construction.
		expect(systemPrompt).toContain("(owns: ¿Qué es responsable logistica?)");

		// The subagent's system prompt: rendered identity for ITS domain, and the
		// filled digest — three KPIs in comercial.
		const subPrompt = h.subagents.calls[0]?.messages.find((m) => m.type === "system")?.content ?? "";
		expect(subPrompt).toContain('You answer BI questions for the domain "Logística" (id: logistica).');
		expect(subPrompt).toContain("KPIs available: KPIs are being generated for this domain; run list_kpis to check.");
	});

	/** AC 2's no-unresolved-token half, asserted on every model turn of a full run. */
	test("no unresolved {{ token reaches ANY model turn — orchestrator, subagent, or redactor", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-comercial", "sub", "F"),
			subagents: subagentAnswers("d"),
		});
		await h.runtime.ask("¿Negocio?", "t-tokens");

		// The DEFAULTED redactor seam rides along (its responder's turns included);
		// the prose rule holds over every model the runtime is composed of.
		const withToken = [...h.orchestrator.calls, ...h.subagents.calls, ...h.reportWriter.calls]
			.flatMap((call) => call.messages)
			.filter((message) => message.content.includes("{{"));
		expect(withToken).toEqual([]);
	});
});

describe("thread continuity", () => {
	/**
	 * AC 3: the caller-supplied threadId keys the in-memory checkpointer. The
	 * thread id never reaches `_generate` under langchain's agent loop, so the
	 * witness is the REHYDRATED HISTORY the scripted model is handed on every
	 * call: a same-thread ask resumes with prior AI turns present; a fresh
	 * thread starts with none; an omitted one gets a runtime-generated id.
	 */
	test("same thread reuses state; a fresh one starts clean; omitted gets a runtime id", async () => {
		// The scripted rule, keyed on the LAST human content so one model serves
		// all three asks: "…continue" resumes over the rehydrated exchange,
		// anything else delegates; the aggregate answers off the tool result.
		const h = await agentRtHarness({
			orchestrator: (messages: BaseMessage[]) => {
				const last = messages[messages.length - 1];
				if (last?.getType() === "tool") {
					return { text: `REPLIED: ${typeof last?.content === "string" ? last.content : ""}` };
				}
				const content = typeof last?.content === "string" ? last.content : "";
				if (content.endsWith("continue")) {
					const priorAi = messages.filter((m) => m.getType() === "ai").length;
					return { text: `RESUMED over ${priorAi} prior ai turn(s)` };
				}
				return {
					toolCalls: [{ name: "task", args: { description: content, subagent_type: "domain-comercial" }, id: "c" }],
				};
			},
			subagents: subagentAnswers("S."),
		});

		const first = await h.runtime.ask("what is the revenue?", "thread-A");
		expect(first).toBe("REPLIED: S.");

		const second = await h.runtime.ask("what is the revenue? continue", "thread-A");
		// Same thread: the resume branch ran over the FIRST exchange's ai turns
		// — at least the delegation-aggregate ai pair rehydrated.
		const priorTurns = Number(/RESUMED over (\d+) prior/.exec(second)?.[1]);
		expect(Number.isNaN(priorTurns)).toBe(false);
		expect(priorTurns).toBeGreaterThanOrEqual(2);

		const fresh = await h.runtime.ask("what is the revenue? continue", "thread-B");
		// Fresh thread: clean start — zero rehydrated ai turns, so the model's
		// first call ran fresh (and the answer shows it).
		expect(fresh).toBe("RESUMED over 0 prior ai turn(s)");

		// Omitted thread id: a runtime-generated one — also a fresh start.
		const omitted = await h.runtime.ask("what is the revenue? continue");
		expect(omitted).toBe("RESUMED over 0 prior ai turn(s)");
	});
});

describe("list_domains and list_kpis", () => {
	/** The live memo, capitaed at call time: domains with their KPI counts. */
	test("listDomains returns one row per domain with its KPI count from the live memo", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-comercial", "sub", "F"),
			subagents: subagentAnswers("S."),
		});

		const rows = await h.runtime.listDomains();
		expect(rows).toEqual([
			{ id: "comercial", name: "Comercial", kpis: 2 },
			{ id: "finanzas", name: "Finanzas", kpis: 1 },
			{ id: "logistica", name: "Logística", kpis: 0 },
		]);

		// Live means live: a KPI written AFTER construction appears next call.
		const extra: KPIDefinition = {
			id: "extra_metric",
			domain: "logistica",
			name: "Extra",
			description: "Escrito después",
			sqlQuery: "SELECT COUNT(*) AS n FROM orders",
			outputFormat: "value",
			visualizationType: "card",
			parameters: [],
		};
		await h.loader.write([extra]);
		const after = await h.runtime.listDomains();
		expect(after.find((row) => row.id === "logistica")?.kpis).toBe(1);
	});

	test("listKpis digests the layer; an unknown domain is a repairable error", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-comercial", "sub", "F"),
			subagents: subagentAnswers("S."),
		});

		const whole = await h.runtime.listKpis();
		expect(whole).toBe(
			"money_moved — Money Moved; revenue_by_month — Revenue by Month; sales_by_channel — Sales by Channel",
		);

		const comercial = await h.runtime.listKpis("comercial");
		expect(comercial).toBe(
			"revenue_by_month — Revenue by Month; sales_by_channel — Sales by Channel",
		);

		// Repairable: names the domain and the domains that ARE available.
		const refusal = await h.runtime.listKpis("nope").then(
			() => null,
			(reason: unknown) => reason,
		);
		expect(refusal).toBeInstanceOf(ToolSurfaceError);
		expect((refusal as Error).message).toBe("No domain 'nope'. Available domains: comercial, finanzas, logistica.");
	});
});

/**
 * The full stack once, inside the graph: the subagent drives list_kpis (the S2
 * tool adapted across the langchain boundary), the orchestrator cites what the
 * tool actually returned.
 */
describe("a real S2 tool runs inside the runtime", () => {
	test("list_kpis, executed through the runtime's subagent, is visible in the final answer", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-comercial", "list me", "F"),
			subagents: (messages: BaseMessage[]) => {
				const last = messages[messages.length - 1];
				if (last?.getType() === "tool") {
					const summaries = JSON.parse(typeof last?.content === "string" ? last.content : "[]") as { id: string }[];
					return { text: `los kpi son: ${summaries.map((summary) => summary.id).sort().join(", ")}` };
				}
				return { toolCalls: [{ name: "list_kpis", args: {}, id: "c1" }] };
			},
		});

		const answer = await h.runtime.ask("¿Qué KPIs hay?", "t-tools");
		// The tool ran (against the real loader), its JSON payload flows through
		// the subagent's scripted reply and lands in the orchestrator's citation.
		expect(answer).toBe("F|cited: los kpi son: revenue_by_month, sales_by_channel");
	});
});
