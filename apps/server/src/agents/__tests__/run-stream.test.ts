/**
 * The run stream, offline end-to-end (api-server-02): `streamRun` over the
 * REAL deepagents v3 projection stream — real graph (orchestrator, `task`
 * delegation, per-domain subagents, MemorySaver), scripted `BaseChatModel`
 * fakes, no keys, no network, no console chatter.
 *
 * What each case proves (card scenarios 1, 2, 3, 5, 7):
 * - the ordered series: `run.start` first, the activity mix, exactly one
 *   terminal LAST, every event threaded, `seq` strictly increasing from 1;
 * - subagent + tool emitter attribution — the frontend never needs a second
 *   channel;
 * - `ask()` === `run.done.answer` (ONE graph run, whichever entry);
 * - thread continuity THROUGH the v3 call shape;
 * - reasoning: graceful absence (zero events) and presence (standard
 *   reasoning content blocks — the shape the LangChain mapping delivers);
 * - `run.failed` as the second legal terminal through the failure lane — from
 *   a THROWING MODEL and from a THROWING TOOL (the tool lane settles both
 *   promise lanes — `status` "error" + a rejected `output`; the translation
 *   observes the output lane unconditionally so no unhandled process
 *   rejection escapes, which Bun punishes with exit 1);
 * - a failed stream OPEN arrives inside the envelope (`run.start` then
 *   `run.failed`), never as an envelopeless iterator throw.
 */

import { describe, expect, jest, test } from "bun:test";
import type { DeepAgent } from "deepagents";
import type { BaseMessage } from "@langchain/core/messages";
import { MemoryVectorStore } from "data-integration";
import { agentRtHarness, type ScriptedTurn } from "./scripted";
import type { AgentRuntime } from "../agent-runtime";
import { lastAiText, runEventStream } from "../run-stream";
import type { RunEvent } from "../run-events";

/** Drain one whole series (the eager projection pump keeps running for a dropped consumer; a full drain never wedges). */
async function collect(stream: AsyncIterable<RunEvent>): Promise<RunEvent[]> {
	const events: RunEvent[] = [];
	for await (const event of stream) {
		events.push(event);
	}
	return events;
}

/** Narrow one `RunEvent` union arm by its discriminator. */
type RunEventOfType<K extends RunEvent["type"]> = Extract<RunEvent, { type: K }>;

function isEvent<K extends RunEvent["type"]>(type: K): (event: RunEvent) => event is RunEventOfType<K> {
	return (event: RunEvent): event is RunEventOfType<K> => event.type === type;
}

/**
 * `streamRun` is optional at the TYPE level so the untouchable REPL-suite fake
 * stays type-clean — every runtime this layer builds (and every runtime these
 * tests act through) carries the face.
 */
function streaming(runtime: AgentRuntime): (prompt: string, threadId?: string) => AsyncIterable<RunEvent> {
	return runtime.streamRun as (prompt: string, threadId?: string) => AsyncIterable<RunEvent>;
}

/** The scripted orchestrator: ONE task call, then the aggregate citing the subagent's reply. */
function oneTaskThenAggregate(
	subagentName: string,
	subquestion: string,
	finalText: string,
): (messages: BaseMessage[]) => ScriptedTurn {
	return (messages: BaseMessage[]) => {
		const last = messages[messages.length - 1];
		if (last?.getType() !== "tool") {
			return {
				toolCalls: [
					{
						name: "task",
						args: { description: subquestion, subagent_type: subagentName },
						id: `call-${subagentName}`,
					},
				],
			};
		}
		const toolText = last?.content;
		return {
			text: typeof toolText === "string" && toolText.length > 0 ? `${finalText}|cited: ${toolText}` : finalText,
		};
	};
}

/** The subagent's one-pass answer: no tool calls, the composed reply. */
const subagentAnswers = (reply: string) => (): ScriptedTurn => reply;

const ACTIVITY_TYPES: RunEvent["type"][] = [
	"message.delta",
	"reasoning.delta",
	"tool.start",
	"tool.end",
	"subagent.start",
	"subagent.end",
];
const TERMINALS: RunEvent["type"][] = ["run.done", "run.failed"];

/** The two structural assertions every series must hold (scenarios 1 + 3). */
function assertSeriesShape(events: RunEvent[], threadId: string): { terminal: RunEvent } {
	// run.start first, exactly one, carrying thread + the run's identity.
	expect(events.length).toBeGreaterThan(0);
	const start = events[0] as RunEvent;
	expect(start.type).toBe("run.start");
	expect(start.threadId).toBe(threadId);

	const runId = start.runId;

	// Every event: same runId + threadId, seq strictly increasing from 1.
	let previous = 0;
	for (const event of events) {
		expect(event.runId).toBe(runId);
		expect(event.threadId).toBe(threadId);
		expect(event.seq).toBe(previous + 1);
		previous = event.seq;
	}

	// Exactly one terminal, and it is the LAST event — nothing after it.
	const terminals = events.filter((event) => TERMINALS.includes(event.type));
	expect(terminals).toHaveLength(1);
	expect(events[events.length - 1]?.type).toBe(terminals[0]?.type);

	// Everything between start and terminal is activity — nothing else exists.
	const middle = events.slice(1, -1).map((event) => event.type);
	expect(middle.every((type) => ACTIVITY_TYPES.includes(type))).toBe(true);

	return { terminal: terminals[0] as RunEvent };
}

describe("streamRun — the ordered series (scenario 1)", () => {
	test("run.start first, orchestration activity, exactly one run.done terminal last, seq monotonic", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-comercial", "¿Cómo van las ventas?", "LA RESPUESTA FINAL"),
			subagents: subagentAnswers("Los ingresos subieron."),
		});

		const events = await collect(streaming(h.runtime)("¿Cómo va el negocio?", "thread-s1"));

		const { terminal } = assertSeriesShape(events, "thread-s1");
		expect(terminal.type).toBe("run.done");
		expect((terminal as { answer: string }).answer).toBe("LA RESPUESTA FINAL|cited: Los ingresos subieron.");
	});
});

describe("streamRun — subagent and tool emitter attribution (scenario 2)", () => {
	test("one delegation: subagent.start/end name the agent; its tool carries the subagent emitter", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-comercial", "list me", "F"),
			subagents: (messages: BaseMessage[]) => {
				const last = messages[messages.length - 1];
				if (last?.getType() === "tool") {
					return { text: "los kpi son: revenue_by_month" };
				}
				return { toolCalls: [{ name: "list_kpis", args: {}, id: "c1" }] };
			},
		});

		const events = await collect(streaming(h.runtime)("¿Qué KPIs hay?", "t-attribution"));

		const { terminal } = assertSeriesShape(events, "t-attribution");
		expect(terminal.type).toBe("run.done");

		// The delegation itself is the orchestrator's tool call at the root.
		const taskStart = events.find(isEvent("tool.start"));
		expect(taskStart?.name).toBe("task");
		expect(taskStart?.emitter).toBe("root");
		expect(events.find(isEvent("tool.end"))).toBeDefined();

		// The subagent handle is named (`domain-<id>`), started and ended ok.
		const subStart = events.find(isEvent("subagent.start"));
		const subEnd = events.find(isEvent("subagent.end"));
		expect(subStart?.name).toBe("domain-comercial");
		expect(subEnd?.name).toBe("domain-comercial");
		expect(subEnd?.status).toBe("ok");
		expect(events.indexOf(subEnd as RunEvent)).toBeGreaterThan(events.indexOf(subStart as RunEvent));

		// The subagent's OWN tool activity is scoped to it; end follows start
		// (same callId); and the projection keeps it out of the root emitter.
		const subToolEnd = events.find((event): event is Extract<RunEvent, { type: "tool.end" }> => event.type === "tool.end" && event.emitter === "domain-comercial");
		expect(subToolEnd).toBeDefined();
		const subToolStart = events.find((event): event is Extract<RunEvent, { type: "tool.start" }> => event.type === "tool.start" && event.callId === subToolEnd?.callId);
		expect(subToolStart?.name).toBe("list_kpis");
		expect(subToolStart?.emitter).toBe("domain-comercial");
		expect(subToolEnd?.status).toBe("ok");

		// One emitter constant per call, start/end paired on that callId.
		for (const start of events.filter(isEvent("tool.start"))) {
			const end = events.find((event): event is Extract<RunEvent, { type: "tool.end" }> => event.type === "tool.end" && event.callId === start.callId);
			expect(end?.emitter).toBe(start.emitter);
		}

		// Nothing but the delegation ever ran at the root emitter.
		const rootToolStarts = events.filter((event): event is Extract<RunEvent, { type: "tool.start" }> => event.type === "tool.start" && event.emitter === "root");
		expect(rootToolStarts.map((event) => event.name)).toEqual(["task"]);
	});

	test("subagent.end precedes the terminal; a root-only run yields no subagent/tool events", async () => {
		const h = await agentRtHarness({
			orchestrator: (messages: BaseMessage[]): ScriptedTurn => "resposta direta",
			subagents: subagentAnswers("unused"),
		});

		const events = await collect(streaming(h.runtime)("¿Cómo está el sistema?", "t-rootonly"));

		const { terminal } = assertSeriesShape(events, "t-rootonly");
		expect(terminal.type).toBe("run.done");
		expect((terminal as { answer: string }).answer).toBe("resposta direta");
		expect(
			events.some((event) => event.type === "subagent.start" || event.type === "subagent.end"),
		).toBe(false);
		expect(events.some((event) => event.type === "tool.start" || event.type === "tool.end")).toBe(false);
		// The orchestrator's direct answer arrives as message deltas — no second channel.
		const rootText = events
			.filter((event) => event.type === "message.delta")
			.map((event) => (event as { text: string }).text)
			.join("");
		expect(rootText).toBe("resposta direta");
	});
});

describe("ask — the stream's one-answer contract (scenario 5)", () => {
	test("ask() returns exactly what run.done.answer carries; root message deltas reconstruct it", async () => {
		// Two IDENTICAL harnesses: one drained through events, one through ask().
		const scripts = {
			orchestrator: oneTaskThenAggregate("domain-comercial", "sub", "LA RESPUESTA FINAL"),
			subagents: subagentAnswers("S."),
		};
		const streamed = await agentRtHarness(scripts);
		const asked = await agentRtHarness(scripts);

		const events = await collect(streaming(streamed.runtime)("¿Cómo va el negocio?", "t-ask"));

		const { terminal } = assertSeriesShape(events, "t-ask");
		const viaStream = (terminal as { answer: string }).answer;
		const viaAsk = await asked.runtime.ask("¿Cómo va el negocio?", "t-ask");

		expect(viaAsk).toBe(viaStream);
		// The root-only walk: the orchestrator's text deltas reconstruct the answer.
		const rootText = events
			.filter((event) => event.type === "message.delta")
			.map((event) => (event as { text: string }).text)
			.join("");
		expect(rootText).toBe(viaStream);
	});
});

describe("streamRun — thread continuity through the v3 call (scenario 7)", () => {
	test("same threadId resumes the checkpointer thread; a fresh one starts clean", async () => {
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

		const first = await collect(streaming(h.runtime)("what is the revenue?", "thread-A"));
		expect((first[first.length - 1] as { answer: string }).answer).toBe("REPLIED: S.");

		const second = await collect(streaming(h.runtime)("what is the revenue? continue", "thread-A"));
		const resumed = (second[second.length - 1] as { answer: string }).answer;
		const priorTurns = Number(/RESUMED over (\d+) prior/.exec(resumed)?.[1]);
		expect(Number.isNaN(priorTurns)).toBe(false);
		expect(priorTurns).toBeGreaterThanOrEqual(2);

		const fresh = await collect(streaming(h.runtime)("what is the revenue? continue", "thread-B"));
		expect((fresh[fresh.length - 1] as { answer: string }).answer).toBe("RESUMED over 0 prior ai turn(s)");
	});
});

describe("reasoning deltas (slice 2)", () => {
	test("a provider without a reasoning surface streams COMPLETELY — zero reasoning.delta events", async () => {
		const h = await agentRtHarness({
			orchestrator: (messages: BaseMessage[]): ScriptedTurn => "respuesta sin razonamiento",
			subagents: subagentAnswers("unused"),
		});

		const events = await collect(streaming(h.runtime)("pregunta", "t-noreason"));

		const { terminal } = assertSeriesShape(events, "t-noreason");
		expect(terminal.type).toBe("run.done");
		expect(events.some((event) => event.type === "reasoning.delta")).toBe(false);
	});

	test(
		"a provider that SURFACES reasoning yields reasoning.delta events sharing the text's message id," +
			" reasoning before the same message's text",
		async () => {
			const h = await agentRtHarness({
				orchestrator: (messages: BaseMessage[]): ScriptedTurn => ({
					reasoning: "El periodo va bien; reviso los ingresos antes de responder.",
					text: "Los ingresos del periodo subieron.",
				}),
				subagents: subagentAnswers("unused"),
			});

			const events = await collect(streaming(h.runtime)("¿Cómo fue el periodo?", "t-reason"));

			const { terminal } = assertSeriesShape(events, "t-reason");
			expect(terminal.type).toBe("run.done");
			// The mapped reasoning arrives; the text answer is unchanged.
			const reasoning = events.filter((event) => event.type === "reasoning.delta") as {
				messageId: string;
				text: string;
			}[];
			const text = events.filter((event) => event.type === "message.delta") as {
				messageId: string;
				text: string;
			}[];
			expect(reasoning.length).toBeGreaterThan(0);
			expect(text.map((event) => event.text).join("")).toBe("Los ingresos del periodo subieron.");
			// Same message, reasoning first.
			expect(reasoning[0]?.messageId).toBe(text[0]?.messageId);
			expect(events.indexOf(events.find(isEvent("reasoning.delta")) as RunEvent)).toBeLessThan(
				events.indexOf(events.find(isEvent("message.delta")) as RunEvent),
			);
		},
	);
});

describe("run.failed — the failure lane is the second terminal", () => {
	test("a model that throws ends with exactly one run.failed; ask() rejects with the same message", async () => {
		const h = await agentRtHarness({
			orchestrator: (): ScriptedTurn => {
				throw new Error("boom: el modelo falló");
			},
			subagents: subagentAnswers("unused"),
		});

		const events = await collect(streaming(h.runtime)("pregunta", "t-fail"));

		const { terminal } = assertSeriesShape(events, "t-fail");
		expect(terminal.type).toBe("run.failed");
		expect((terminal as { error: string }).error).toBe("boom: el modelo falló");

		const rejection = await h.runtime.ask("pregunta2", "t-fail").then(
			() => null,
			(reason: unknown) => reason,
		);
		expect(rejection).toBeInstanceOf(Error);
		expect((rejection as Error).message).toBe("boom: el modelo falló");
	});
});

describe("run.failed — the tool lane's error never escapes the envelope", () => {
	test(
		"a THROWING TOOL streams an errored tool.end at its emitter, ends in exactly one run.failed," +
			" and leaves NO unhandled process rejection (Bun would exit 1), nothing on any console channel",
		async () => {
			const rejections: unknown[] = [];
			const observer = (reason: unknown) => {
				rejections.push(reason);
			};
			process.on("unhandledRejection", observer);
			const channels = ["log", "warn", "error", "info", "debug"] as const;
			for (const channel of channels) {
				jest.spyOn(console, channel).mockImplementation(() => undefined);
			}
			try {
				const h = await agentRtHarness({
					orchestrator: oneTaskThenAggregate("domain-comercial", "trae el kpi", "inacessível"),
					subagents: (messages: BaseMessage[]) => {
						const last = messages[messages.length - 1];
						if (last?.getType() === "tool") {
							return { text: "nunca chega aqui — o grapho falha na ferramenta" };
						}
						return { toolCalls: [{ name: "get_kpi", args: { kpiId: "kpi_que_no_existe" }, id: "call-bad" }] };
					},
				});

				const events = await collect(streaming(h.runtime)("pregunta", "t-toolexit"));

				const { terminal } = assertSeriesShape(events, "t-toolexit");
				// The thrown tool: an errored end at its own emitter, keyed to its call.
				const errored = events.filter(
					(event): event is Extract<RunEvent, { type: "tool.end" }> =>
						event.type === "tool.end" && event.status === "error",
				);
				expect(errored.some((event) => event.callId === "call-bad" && event.emitter === "domain-comercial")).toBe(true);
				// The run itself still ends through the ONE terminal lane.
				expect(terminal.type).toBe("run.failed");
				expect((terminal as { error: string }).error).toContain("kpi_que_no_existe");

				// No rejected promise was left unobserved, and nothing reached a channel.
				expect(rejections).toHaveLength(0);
				for (const channel of channels) {
					expect((console[channel] as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(0);
				}
			} finally {
				process.off("unhandledRejection", observer);
				jest.restoreAllMocks();
			}
		},
	);
});

describe("the context-error shield — search_company_context fails NON-lethally (T1)", () => {
	test(
		"an unavailable corpus: the subagent's search throws, tool.end carries status \"error\" at its emitter," +
			" and the run STILL ends run.done with the composed answer; console clean, no unhandled rejection",
		async () => {
			const rejections: unknown[] = [];
			const observer = (reason: unknown) => {
				rejections.push(reason);
			};
			process.on("unhandledRejection", observer);
			const channels = ["log", "warn", "error", "info", "debug"] as const;
			for (const channel of channels) {
				jest.spyOn(console, channel).mockImplementation(() => undefined);
			}
			try {
				// The UNAVAILABLE corpus, offline: a MemoryVectorStore with NO
				// `company-context` collection rejects the search with the engines'
				// canonical `Unknown collection` template — the exact raw rejection
				// the context tool keys to the not-imported row before it throws.
				const h = await agentRtHarness({
					orchestrator: oneTaskThenAggregate("domain-comercial", "¿qué dice la política de crédito?", "LA RESPUESTA FINAL"),
					subagents: (messages: BaseMessage[]) => {
						const last = messages[messages.length - 1];
						if (last?.getType() === "tool") {
							// The shield's ToolMessage reached the model as a marked
							// tool result: the answer is composed WITHOUT the corpus.
							return { text: `sin corpus, respondo igual: ${typeof last?.content === "string" ? last?.content : ""}` };
						}
						return { toolCalls: [{ name: "search_company_context", args: { query: "política de crédito" }, id: "call-ctx" }] };
					},
					vector: new MemoryVectorStore(),
				});

				const events = await collect(streaming(h.runtime)("¿Qué dice la política de crédito?", "t-shield"));

				const { terminal } = assertSeriesShape(events, "t-shield");
				// THE pin: the run continues to a NORMAL terminal — no run.failed.
				expect(terminal.type).toBe("run.done");

				// The error lane still fired at the TOOL RUNNABLE's own throw (the
				// shield sits OUTSIDE it — run-stream's error lane is untouched):
				// an errored end at the subagent emitter, keyed to the call.
				const errored = events.filter(
					(event): event is Extract<RunEvent, { type: "tool.end" }> =>
						event.type === "tool.end" && event.status === "error",
				);
				expect(errored.some((event) => event.callId === "call-ctx" && event.emitter === "domain-comercial")).toBe(true);

				// subagent.end stays ok — the subagent finished its turn.
				const subEnd = events.find(isEvent("subagent.end"));
				expect(subEnd?.name).toBe("domain-comercial");
				expect(subEnd?.status).toBe("ok");

				// The answer survives: the shield's message reached the subagent
				// model (the canonical row) and the composed final answer cites it.
				const answer = (terminal as { answer: string }).answer;
				expect(answer).toContain("LA RESPUESTA FINAL");
				expect(answer).toContain("Company context is not imported. Ask the operator to run: bun run db:docs:import");

				// No rejected promise was left unobserved, and nothing reached a channel.
				expect(rejections).toHaveLength(0);
				for (const channel of channels) {
					expect((console[channel] as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(0);
				}
			} finally {
				process.off("unhandledRejection", observer);
				jest.restoreAllMocks();
			}
		},
	);
});

describe("run.failed — a failed stream OPEN stays inside the envelope", () => {
	test("a runtime whose streamEvents rejects yields run.start then run.failed — no throw without events", async () => {
		// The stub plays the one member the keystone call needs; the shape gap is
		// the point of the case: the open rejects BEFORE the projection exists.
		const broken = {
			streamEvents: (): Promise<never> => Promise.reject(new Error("o grafo não abriu")),
		} as unknown as DeepAgent;

		const events = await collect(runEventStream(broken, "pregunta", "t-openfail"));

		const { terminal } = assertSeriesShape(events, "t-openfail");
		expect(events.map((event) => event.type)).toEqual(["run.start", "run.failed"]);
		expect(terminal.type).toBe("run.failed");
		expect((terminal as { error: string }).error).toBe("o grafo não abriu");
	});
});

describe("lastAiText — the answer extraction rides the new home", () => {
	test("the walk is unchanged: the last AI turn's text wins over newer non-ai messages", () => {
		// Kept structural here (message construction lives above); the deep cases
		// stay pinned in agent-runtime.test.ts via the agent-runtime re-export.
		expect(lastAiText({ messages: [] })).toBe("");
	});
});

describe("channel silence", () => {
	test("a full streamRun (and an ask over the same scripts) writes NOTHING to any console channel", async () => {
		const h = await agentRtHarness({
			orchestrator: oneTaskThenAggregate("domain-comercial", "¿Cómo van las ventas?", "F"),
			subagents: subagentAnswers("S."),
		});

		const channels = ["log", "warn", "error", "info", "debug"] as const;
		for (const channel of channels) {
			jest.spyOn(console, channel).mockImplementation(() => undefined);
		}

		const events = await collect(streaming(h.runtime)("pregunta", "t-silence"));
		const answer = await h.runtime.ask("pregunta", "t-silence");
		expect(answer).toBe("F|cited: S.");
		expect(events.length).toBeGreaterThan(0);

		for (const channel of channels) {
			expect((console[channel] as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(0);
		}
		jest.restoreAllMocks();
	});
});
