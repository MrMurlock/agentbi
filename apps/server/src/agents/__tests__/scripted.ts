/**
 * Offline harness for the agent runtime: a scripted tool-calling chat model and
 * the fixture layer, so delegation runs through the REAL deepagents graph with
 * NO keys, NO network, and NO reported progress surface.
 *
 * The scripted model is a `BaseChatModel` subclass — the same pattern
 * `langchain/dist/agents/tests/utils` ships its own fakes with — that records
 * every call (role, message digest, last message) and emits a scripted turn:
 * plain text, or an `AIMessage` carrying `tool_calls`, which is what the agent
 * loop's `bindTools` consumption requires (a model without it cannot drive the
 * loop at all).
 */

import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import {
	type BaseChatModelParams,
	BaseChatModel,
} from "@langchain/core/language_models/chat_models";
import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import type { ChatResult } from "@langchain/core/outputs";
import type { ModelProfile } from "@langchain/core/language_models/profile";
import type { BindToolsInput } from "@langchain/core/language_models/chat_models";
import { DataIntegration, MemoryStructuredStore } from "data-integration";
import type { MemoryVectorStore } from "data-integration";
import { MemorySaver } from "@langchain/langgraph";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "bun:test";
import { type ConfigLoader, ConfigLoader as Loader } from "config";
import { type AgentRuntime, createAgentRuntime } from "../agent-runtime";

/** One scripted model turn: the final text (a bare string or {text}), or the tool calls that drive the loop forward. */
export type ScriptedTurn =
	| string
	| { text: string }
	/**
	 * A reasoning turn: the provider surfaces chain-of-thought BEFORE the text.
	 * Mind the mapping: the v3 event protocol only sees reasoning when it
	 * reaches the message as a standard `reasoning` content block — exactly
	 * what every provider's block translator produces when a reasoning surface
	 * survives (the OpenAI translator, for one, turns
	 * `additional_kwargs.reasoning` objects into it). A raw string in
	 * `additional_kwargs` does NOT survive the chunk→event conversion, so the
	 * fake plays the shape the mapping actually delivers.
	 */
	| { text: string; reasoning: string }
	| { toolCalls: { name: string; args: Record<string, unknown>; id: string }[] };

/** The callback a case scripts: decide the turn from the messages the model received. */
export type ScriptedResponder = (messages: BaseMessage[]) => ScriptedTurn;

/** One recorded model invocation, for the assertions a scripted run can show. */
export interface RecordedCall {
	role: string;
	/** Last-message discriminator and digest — the thread id never reaches `_generate` under
	 *  langchain's agent loop, so the recorded history is the thread's witness. */
	lastType: string;
	lastContent: string;
	/** The whole input turn the model was handed: per-message type + content. */
	messages: { type: string; content: string }[];
}

/** Content as the model effectively reads it: strings stay, block arrays flatten to their text. */
function flattenContent(content: unknown): string {
	if (typeof content === "string") {
		return content;
	}
	if (Array.isArray(content)) {
		return content
			.map((block) =>
				typeof block === "object" && block !== null && "text" in block ? String(block.text) : JSON.stringify(block),
			)
			.join("\n");
	}
	return JSON.stringify(content);
}

export class ScriptedChatModel extends BaseChatModel {
	readonly role: string;
	readonly calls: RecordedCall[] = [];
	private readonly respond: ScriptedResponder;

	constructor(fields: { role: string; respond: ScriptedResponder } & BaseChatModelParams) {
		super(fields);
		this.role = fields.role;
		this.respond = fields.respond;
	}

	static override lc_name(): string {
		return "ScriptedChatModel";
	}

	override _llmType(): string {
		return "scripted-chat-model";
	}

	/** The loop only asks whether the model CAN call tools; scripted turns answer in `_generate`. */
	override get profile(): ModelProfile {
		return { toolCalling: true, structuredOutput: false };
	}

	/**
	 * Bind tools on this instance: the agent loop runs EVERY step through the
	 * same object, so recordings keep flowing; the bound names are asserted at
	 * the spec level (`SubAgent.tools`), not here.
	 */
	override bindTools(_tools: BindToolsInput[]): ScriptedChatModel {
		return this;
	}

	async _generate(
		messages: BaseMessage[],
		options: unknown,
		_runManager?: CallbackManagerForLLMRun,
	): Promise<ChatResult> {
		void options;
		const messagesDigest = messages.map((message) => ({
			type: message.getType(),
			content: flattenContent(message.content),
		}));
		const last = messagesDigest[messagesDigest.length - 1];
		this.calls.push({
			role: this.role,
			lastType: last?.type ?? "",
			lastContent: last?.content ?? "",
			messages: messagesDigest,
		});
		const turn = this.respond(messages);
		// A raw string IS the final text; the object forms are the middle turns.
		const text = typeof turn === "string" ? turn : (turn as { text?: string }).text ?? "";
		const reasoning = typeof turn === "object" && turn !== null && "reasoning" in turn ? (turn.reasoning as string) : undefined;
		const ai =
			typeof turn === "object" && turn !== null && "toolCalls" in turn
				? new AIMessage({
						content: "",
						tool_calls: turn.toolCalls.map((toolCall) => ({ ...toolCall, type: "tool_call" as const })),
					})
				: new AIMessage({
						// A reasoning surface reaches the protocol as a standard block —
						// see the ScriptedTurn note above.
						content: reasoning !== undefined ? [{ type: "reasoning", reasoning }, { type: "text", text }] : text,
					});
		return {
			generations: [
				{
					text: typeof ai.content === "string" ? ai.content : "",
					message: ai,
				},
			],
		};
	}
}

const CSV = [
	"order_id,region,amount,ordered_on",
	...Array.from({ length: 20 }, (_, index) => {
		const region = index % 2 === 0 ? "south" : "north";
		return `${index + 1},${region},${10 + index * 5},2025-${String((index % 12) + 1).padStart(2, "0")}-15`;
	}),
].join("\n");

const CONF_YAML =
	"domains:\n  count: 6\n" +
	"llm:\n" +
	"  orchestrator:\n    provider: zen\n    model: mimo-v2.5\n" +
	"  subagents:\n    provider: zen\n    model: mimo-v2.5\n" +
	"  kpiGenerator:\n    provider: zen\n    model: mimo-v2.5\n" +
	"  reportWriter:\n    provider: zen\n    model: mimo-v2.5\n";

function domainYaml(id: string, name: string): string {
	return (
		`id: ${id}\nname: ${name}\ndescription: Dominio ${id} sobre los datos operativos\n` +
		`responsibility: ¿Qué es responsable ${id}?\n`
	);
}

const REVENUE_KPI_YAML = `id: revenue_by_month
domain: comercial
name: Revenue by Month
description: Ingresos por mes
sqlQuery: |
  SELECT DATE_TRUNC('month', created_at) AS period,
         SUM(amount) AS revenue
  FROM orders
  WHERE amount >= :start_amount
    AND ordered_on >= :start_date
    AND ordered_on <= :end_date
  GROUP BY DATE_TRUNC('month', created_at)
  ORDER BY period ASC
parameters:
  - name: start_amount
    type: number
    required: false
    default: 0
  - name: start_date
    type: date
    required: true
  - name: end_date
    type: date
    required: true
outputFormat: timeSeries
visualizationType: line
`;

const CHANNEL_KPI_YAML = `id: sales_by_channel
domain: comercial
name: Sales by Channel
description: Ingresos por canal
sqlQuery: |
  SELECT region AS channel,
         SUM(amount) AS revenue
  FROM orders
  WHERE region = :channel
  GROUP BY region
parameters:
  - name: channel
    type: enum
    required: true
    values:
      - south
      - north
    default: south
outputFormat: ranking
visualizationType: bar
`;

const MONEY_KPI_YAML = `id: money_moved
domain: finanzas
name: Money Moved
description: Suma de importes
sqlQuery: SELECT SUM(amount) AS moved FROM orders
parameters: []
outputFormat: value
visualizationType: card
`;

const dirs: string[] = [];

afterEach(() => {
	while (dirs.length > 0) {
		rmSync(dirs.pop() as string, { recursive: true, force: true });
	}
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

/**
 * The committed-catalogue-style fixture root: two domains with KPIs and one
 * deliberately EMPTY domain, so both digest shapes are exercisable at runtime.
 */
export function writeConfigRoot(): string {
	const root = join(tempDir("agentrt-"), "config", "kpis");
	mkdirSync(join(root, "domains"), { recursive: true });
	mkdirSync(join(root, "kpis"), { recursive: true });
	writeFileSync(join(root, "conf.yaml"), CONF_YAML);
	writeFileSync(join(root, "domains", "comercial.yaml"), domainYaml("comercial", "Comercial"));
	writeFileSync(join(root, "domains", "finanzas.yaml"), domainYaml("finanzas", "Finanzas"));
	writeFileSync(join(root, "domains", "logistica.yaml"), domainYaml("logistica", "Logística"));
	writeFileSync(join(root, "kpis", "revenue_by_month.yaml"), REVENUE_KPI_YAML);
	writeFileSync(join(root, "kpis", "sales_by_channel.yaml"), CHANNEL_KPI_YAML);
	writeFileSync(join(root, "kpis", "money_moved.yaml"), MONEY_KPI_YAML);
	return root;
}

export interface AgentRtHarness {
	root: string;
	loader: ConfigLoader;
	runtime: AgentRuntime;
	orchestrator: ScriptedChatModel;
	subagents: ScriptedChatModel;
	reportWriter: ScriptedChatModel;
	/** The reports dir the harness composes behind (defaulted tempfile or the caller's). */
	reportsDir: string;
	/** The DEFAULTED temp plots dir, beside reportsDir (consumed by the plot tool slice). */
	plotsDir: string;
}

/**
 * The harness handlers. `reportWriter` (the redactor's role model) is
 * DEFAULTED to a trivial responder and `skills` stays optional — so the
 * pre-existing call sites (agent-runtime + skills-wiring suites) go untouched,
 * and only the redactor suite passes the explicit overrides.
 */
export interface AgentRtHarnessOptions {
	orchestrator: ScriptedResponder;
	subagents: ScriptedResponder;
	/** DEFAULTED: a trivial reply keeps the 12 pre-existing call sites untouched-green. */
	reportWriter?: ScriptedResponder;
	/** The same optional root the S5 seam takes: present → wired, absent → today's option bag. */
	skills?: string;
	/**
	 * The checkpointer the runs persist through. DEFAULTED to the offline
	 * fake: `MemorySaver` construction lives HERE (a test file), never in the
	 * runtime — `createAgentRuntime` receives whatever the caller composes.
	 * The persistence integration suite injects the real `PostgresSaver`
	 * through it; every pre-existing call site keeps the memory default.
	 */
	checkpointer?: BaseCheckpointSaver;
	/**
	 * An optional injected vector store backing the fixture layer's documents
	 * engine. DEFAULTED to none (the harness layer goes documents-less, exactly
	 * as every pre-existing call site built it); the context-error-shield case
	 * passes a `MemoryVectorStore` so an (empty) store refuses the search
	 * collection with the engines' canonical `Unknown collection` template — the
	 * unavailable-corpus chain, offline, with NO Chroma and NO network.
	 */
	vector?: MemoryVectorStore;
	/**
	 * An override for the reports dir the runtime is composed around (T6).
	 * DEFAULTED to a fresh temp dir; the override is handed through VERBATIM —
	 * the harness never creates it — so the missing-directory grace cases pass
	 * a path that does not exist and pin exactly what `createAgentRuntime`
	 * builds over it. An existing override dir is the caller's to populate.
	 */
	reportsDir?: string;
}

/**
 * Build the real runtime with scripted role models: the fixture root, an
 * (unused) memory data layer behind the S2 tool surface, and the injected
 * conf roles — the whole composition offline. `skills` (optional, default
 * none) is the same optional root the S5 seam takes: present → wired, absent →
 * today's option bag. `reportsDir` defaults to a fresh temp dir (cleaned with
 * the harness's other dirs), because the runtime's deps require the path; the
 * `reportsDir` override (T6) replaces it verbatim — created or not.
 */
export async function agentRtHarness(handlers: AgentRtHarnessOptions): Promise<AgentRtHarness> {
	const root = writeConfigRoot();
	const loader = new Loader(root);
	const dataLayer = new DataIntegration({
		engines: handlers.vector
			? { structured: new MemoryStructuredStore(), vector: handlers.vector }
			: { structured: new MemoryStructuredStore() },
	}) as unknown as import("../../data-access").DataLayer;
	const orchestrator = new ScriptedChatModel({
		role: "orchestrator",
		respond: handlers.orchestrator,
	});
	const subagents = new ScriptedChatModel({
		role: "subagents",
		respond: handlers.subagents,
	});
	const reportWriter = new ScriptedChatModel({
		role: "reportWriter",
		// The default: a trivial responder. A call site that never touches the
		// redactor pays nothing, and the redactor suite's pins pass explicit ones.
		respond: handlers.reportWriter ?? ((): ScriptedTurn => "reporte listo"),
	});
	const reportsDir = handlers.reportsDir ?? tempDir("rt-reports-");
	// The harness mirrors the runtime's required paths; plotsDir gains a
	// defaulted temp dir beside reportsDir (the wired create_plot tool
	// consumes it).
	const plotsDir = tempDir("rt-plots-");
	const runtime = await createAgentRuntime({
		configLoader: loader,
		dataLayer,
		models: { orchestrator, subagents, reportWriter },
		reportsDir,
		plotsDir,
		skills: handlers.skills,
		checkpointer: handlers.checkpointer ?? new MemorySaver(),
	});
	return { root, loader, runtime, orchestrator, subagents, reportWriter, reportsDir, plotsDir };
}
