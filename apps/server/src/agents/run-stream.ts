/**
 * The ONE deepagents-risk holder: translates the agent's NON-TOKEN updates
 * stream — `agent.stream(..., { streamMode: "updates", subgraphs: true })` —
 * into the transport-agnostic `RunEvent` series. A deepagents/langgraph
 * version bump is a change to THIS module alone; consumers
 * (`agent-runtime.streamRun`, card 4's transport) iterate `RunEvent` and never
 * see a streaming type.
 *
 * **The wedge fix (this module's reason to exist changed):** the previous
 * design consumed the token-yielding `agent.streamEvents(..., {version: "v3"})`
 * projection, which emits one `on_chat_model_stream` event PER TOKEN across
 * every subagent level — each token became an `AIMessageChunk` whose concat
 * accumulation rebuilds growing arrays (the O(n²) chunk pathology), pinning
 * the JS main thread for minutes on long multi-subagent runs and starving the
 * SSE heartbeats. Token-yielding consumption is what forces the models to
 * stream internally; this module now consumes NO token-yielding mode, so
 * every model runs BUFFERED — `BaseChatModel._generate` streams only when the
 * callback chain carries a streaming-preferring handler, which
 * `streamMode: "updates"` never installs (verified against @langchain/core
 * 1.2.18, `language_models/chat_models.cjs`, the `hasStreamingHandler`
 * branches of `_generateUncached`). The per-message token pumps are DELETED —
 * nothing here materializes an `AIMessageChunk` anymore.
 *
 * Translation of the updates-mode chunks (all hidden from callers):
 * - `run.start` opens the series, and every event is yielded as an
 *   IDENTITY-LESS draft (`RunEventDraft`) — the registry stamps `runId` +
 *   `threadId` + `seq` at ENQUEUE (the ONE stamper); this module holds NO
 *   counter and NO identity of its own.
 * - The chunks are `[namespace, update]` pairs for COMPLETED graph steps — an
 *   update bag keyed by node (`model_request` / `tools` / middleware-local
 *   keys) scoped to a namespace level. Only the two node keys this
 *   translation knows are consumed; everything else is skipped, never
 *   invented into events.
 * - An `AIMessage` in a `model_request` update carries `tool_calls` →
 *   `tool.start` per call (input = the call's complete `args`; the root
 *   emitter scopes the orchestrator's own calls, `task` included), and a
 *   `task` call additionally opens `subagent.start` with the delegation's
 *   own `subagent_type`. Because updates only reveal a step when it
 *   completes, this is the earliest useful timing: the call is decided, the
 *   hook is about to run.
 * - A `ToolMessage` inside a `tools` update closes the ledger: `tool.end`
 *   keyed by `tool_call_id` (status `success` → `ok` / `error` → `error`,
 *   output = the message's content), and the root task result ALSO closes
 *   its subagent: `subagent.end` beside the task `tool.end` — the
 *   delegation's completion IS the subagent's (the deepagents `task` tool
 *   awaits the subagent graph and answers with its reply).
 * - Tool activity inside a subagent's namespace (`tools:<task-uuid>` — the
 *   ToolNode task namespace deepagents runs each subagent's graph under; NOT
 *   the run id and NOT the tool call id) is attributed
 *   to the SUBAGENT: the namespace's own `model_request` messages carry the
 *   agent's name (deepagents stamps it as the message `.name`), so the first
 *   name seen from a namespace names that namespace's tool activity
 *   thereafter. A namespace this module has never named falls back to the
 *   namespace verbatim, never to a faked `"root"`.
 * - `run.done`'s `answer` is the last ROOT AI message's text — the same
 *   `lastAiText` walk the final state once used, over the root messages
 *   `model_request` updates carried (updates are deltas, so collecting them
 *   in arrival order IS the state's AI progression).
 *
 * Removed by decision (the delta-streaming feature is gone): NO
 * `message.delta` and NO `reasoning.delta` frame exists in the envelope
 * anymore. The web UI never displayed them — the run still ends in `run.done`
 * carrying the FULL answer in one frame.
 *
 * Degraded timing, stated plainly: updates mode reveals each step at
 * completion, so nothing here is a live token stream — `tool.start` /
 * `subagent.start` land when the producing node settles, and bursts of
 * lifecycle events can arrive together. Per the locked decision this is the
 * accepted trade: no frame is ever FAKED — an event whose inputs this mode
 * cannot faithfully derive simply does not appear.
 *
 * Failure lanes, whatever the underlying run does:
 * - a tool that throws becomes an error `ToolMessage` inside the `tools`
 *   update (the graph recovers — an errored `tool.end` is emitted), or
 *   rejects the whole step — then the iterator THROWS, which is the run's
 *   ONLY failure lane now: updates carry settled values only, so there is no
 *   second promise lane to observe for an unhandled rejection.
 * - a failed stream open (`await agent.stream(...)` rejecting) arrives inside
 *   the envelope as `run.start` → `run.failed`, never as an iterator throw
 *   without events.
 *
 * Exactly one terminal — after the updates series settles: `run.done` with
 * the `lastAiText` answer, or `run.failed` on the failure lane. The producer
 * work is this generator's own synchronous projection of already-settled
 * chunks, so nothing can land after the terminal by construction. The run
 * itself is eager: a consumer that stops iterating never affects the
 * underlying graph pump (later updates stay buffered until the run's
 * terminal, then are discarded — bounded by the run's message count, never
 * by tokens), and the terminal never stalls — errors surface through the
 * iteration's throw.
 */

import {
	isAIMessage,
	isToolMessage,
	type AIMessage,
	type BaseMessage,
} from "@langchain/core/messages";
import type { DeepAgent } from "deepagents";
import { logToolFailure } from "./tools/failure-log";
import type { RunEventDraft } from "./run-events";

/**
 * The progress face the run pipeline hands the registry (run-visibility
 * card): ONE tiny touch the producer calls per observed updates chunk AND
 * per frame it yields — the bump site the record's `lastProgressAt` reads.
 * Declared HERE (agents-layer-owned) on purpose: passing it back the other
 * way would be a server→agents layering inversion. The producer never
 * implies a status from it; a registry-less consumer (ask(), the suites)
 * simply omits it.
 */
export interface RunProgressHook {
	touch(): void;
}

/** The last AI turn of a finished run: the orchestrated answer, whatever the
 * graph recorded before it. */
export function lastAiText(state: { messages: BaseMessage[] }): string {
	for (let index = state.messages.length - 1; index >= 0; index -= 1) {
		const message = state.messages[index];
		if (message?.getType() === "ai") {
			// `.text` is the BaseMessage getter: a string content stays, a block
			// array (several providers' default turn shape) flattens to its text —
			// a live answer must resolve to words, never to an empty string.
			return message.text ?? "";
		}
	}
	return "";
}

/** The execution seam's detail: a ToolMessage's content, stringified when it is structured. */
function toolMessageDetail(content: unknown): string {
	if (typeof content === "string") {
		return content;
	}
	try {
		return JSON.stringify(content) ?? "[unstringifiable]";
	} catch {
		return "[unstringifiable]";
	}
}

/** The one error→message envelope spell: the failure lane's own text rule. */
function failureMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The one call shape this module uses, widened from the deepagents
 * `DeepAgent`'s own `stream` (the langgraph `CompiledStateGraph` one): the
 * non-token `updates` mode over exposed subgraphs, yielding
 * `[namespace, update]` chunks. Deliberately structural — deepagents' generic
 * variance never leaks into this module (the module's own rule).
 */
interface UpdatesModeAgent {
	stream(
		input: { messages: { role: string; content: string }[] },
		options: { streamMode: "updates"; subgraphs: true; configurable: { thread_id: string } },
	): Promise<AsyncIterable<UpdatesChunk>>;
}

/** One updates-mode chunk: the `[namespace, update]` pair itself. */
type UpdatesChunk = [namespace: string[], update: Record<string, unknown>];

/** The two update keys this translation consumes — every other key is noise. */
const MODEL_REQUEST_KEY = "model_request";
const TOOLS_KEY = "tools";

/** The delegation tool's name at the root: the one call that opens a subagent. */
const TASK_TOOL_NAME = "task";

/** The `messages` payload of the two update kinds this translation consumes. */
interface MessagesPayload {
	messages: unknown[];
}

/** Pull a `messages` array out of one update entry — never throws, never fakes. */
function messagesOf(entry: unknown): BaseMessage[] {
	if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
		return [];
	}
	const messages = (entry as MessagesPayload).messages;
	return Array.isArray(messages) ? (messages as BaseMessage[]) : [];
}

/** The Message `.name` some graph levels stamp (deepagents: the agent's own name). */
function nameOf(message: BaseMessage): string {
	const name = (message as AIMessage).name;
	return typeof name === "string" ? name : "";
}

/**
 * Emitter state for one run: the subagent names this stream has PROVEN — keyed
 * by subgraph namespace (from the subagent's stamped message `.name`) and by
 * delegation call id (from the orchestrator's own `subagent_type` arg), so
 * attribution is always a fact the stream observed, never a guess.
 */
class EmitterIndex {
	readonly nameByNamespace = new Map<string, string>();
	readonly nameByCallId = new Map<string, string>();

	/** Namespace → subagent name, learned from the subagent's own messages. */
	learnNamespace(namespace: string[], name: string): void {
		if (name.length > 0 && !this.nameByNamespace.has(namespace.join(":"))) {
			this.nameByNamespace.set(namespace.join(":"), name);
		}
	}

	/** Delegation opened: which call id delegated to which subagent. */
	learnDelegation(callId: string, name: string): void {
		this.nameByCallId.set(callId, name);
	}

	/** The name a delegation promised, when this stream saw it open. */
	delegatedNameFor(callId: string): string | undefined {
		return this.nameByCallId.get(callId);
	}

	/**
	 * The emitter of activity scoped to `namespace`: the namespace itself, the
	 * nearest proven ancestor prefix — or the namespace verbatim when this
	 * runtime does not produce it. Degrade rather than invent: never a faked
	 * `"root"`.
	 */
	emitterFor(namespace: string[]): string {
		if (namespace.length === 0) {
			return "root";
		}
		for (let end = namespace.length; end > 0; end -= 1) {
			const name = this.nameByNamespace.get(namespace.slice(0, end).join(":"));
			if (name !== undefined) {
				return name;
			}
		}
		return namespace[namespace.length - 1] as string;
	}
}

/**
 * Translation state shared across one run's chunks: the emitter index and the
 * root AI ledger. The functions below each RETURN the events they derive
 * (never emit directly), so the one true emit point is the generator itself —
 * where `seq` and identity are stamped.
 */
interface RunTranslation {
	emitters: EmitterIndex;
	rootAi: BaseMessage[];
}

/** Project ONE message from a `model_request` update at one namespace level. */
function translateModelMessage(run: RunTranslation, namespace: string[], message: BaseMessage): RunEventDraft[] {
	run.emitters.learnNamespace(namespace, nameOf(message));
	if (!isAIMessage(message)) {
		return [];
	}
	const atRoot = namespace.length === 0;
	if (atRoot) {
		// The ledger is the root AI progression — the run.done answer's source.
		run.rootAi.push(message);
	}
	const events: RunEventDraft[] = [];
	for (const call of message.tool_calls ?? []) {
		if (typeof call.id !== "string" || call.id.length === 0) {
			continue;
		}
		// tool.start at the earliest useful moment: the model has DECIDED this
		// call; the hook runs in the step after this one settles. Updates
		// mode's best faithful timing, not a fake.
		events.push({
			type: "tool.start",
			callId: call.id,
			name: call.name,
			emitter: run.emitters.emitterFor(namespace),
			input: call.args,
		});
		if (atRoot && call.name === TASK_TOOL_NAME) {
			// The delegation opens proven by the orchestrator's OWN arg — never
			// a trust in the subgraph namespace, whose id is NOT the call id.
			const subagentType = (call.args as { subagent_type?: unknown } | undefined)?.subagent_type;
			if (typeof subagentType === "string" && subagentType.length > 0) {
				run.emitters.learnDelegation(call.id, subagentType);
				events.push({ type: "subagent.start", name: subagentType });
			}
		}
	}
	return events;
}

/** Project ONE message from a `tools` update at one namespace level. */
function translateToolMessage(run: RunTranslation, namespace: string[], message: BaseMessage): RunEventDraft[] {
	if (!isToolMessage(message)) {
		return [];
	}
	const status = message.status === "error" ? ("error" as const) : ("ok" as const);
	if (status === "error") {
		// The execution seam's operator line — the tool failed, the model gets the
		// error text as its ToolMessage, and a live run shows it on STDERR now.
		logToolFailure({
			kind: "execution",
			tool: nameOf(message) || undefined,
			callId: message.tool_call_id,
			emitter: run.emitters.emitterFor(namespace),
			detail: toolMessageDetail(message.content),
		});
	}
	const emitter = run.emitters.emitterFor(namespace);
	const events: RunEventDraft[] = [
		{
			type: "tool.end",
			callId: message.tool_call_id,
			emitter,
			status,
			output: message.content,
		},
	];
	if (namespace.length === 0) {
		// The task result closes whichever subagent it delegated — keyed by the
		// call id the delegation was OPENED with, so the pairing needs no name
		// check: the registry only ever holds task call ids (a `tool_call_id`
		// that never opened a delegation looks up to nothing, and siblings end
		// their OWN subagent, never each other's).
		const name = run.emitters.delegatedNameFor(message.tool_call_id);
		if (name !== undefined) {
			events.push({ type: "subagent.end", name, status });
		}
	}
	return events;
}

/** Project ONE updates-mode chunk: the `[namespace, update]` pair. */
function translateChunk(run: RunTranslation, namespace: string[], update: Record<string, unknown>): RunEventDraft[] {
	const events: RunEventDraft[] = [];
	for (const key of Object.keys(update)) {
		if (key === MODEL_REQUEST_KEY) {
			for (const message of messagesOf(update[key])) {
				events.push(...translateModelMessage(run, namespace, message));
			}
		} else if (key === TOOLS_KEY) {
			for (const message of messagesOf(update[key])) {
				events.push(...translateToolMessage(run, namespace, message));
			}
		}
		// Every other key is middleware noise — skipped, never invented into an
		// event: an update this mode cannot faithfully place emits NOTHING.
	}
	return events;
}

/**
 * Open the updates-mode stream for one question and hand the caller the
 * `RunEvent` series — the keystone call shape this module alone carries. The
 * graph starts when the stream is first consumed (the caller of
 * `streamRun`/`ask` iterates immediately) and, once started, keeps running
 * under a dropped consumer — the eager graph pump is langgraph's, not an
 * iteration of this generator.
 *
 * The open itself is part of the envelope: `agent.stream(...)` is awaited
 * under a guard, so even a failed open (the consumer visible throw before the
 * run ever started) arrives as the ordered `run.start` → `run.failed` series,
 * then closes. Consumers only iterate — there is no second, envelopeless
 * error lane.
 *
 * This generator is the only consumer, and the projection is synchronous over
 * already-settled chunks, so the old queue/pump machinery is gone: nothing
 * runs in parallel with the yielded series, and nothing can outlive the
 * terminal.
 */
export async function* runEventStream(
	agent: DeepAgent,
	prompt: string,
	threadId: string,
	progress?: RunProgressHook,
): AsyncGenerator<RunEventDraft, void, unknown> {
	let stream: AsyncIterable<UpdatesChunk>;
	try {
		stream = await (agent as unknown as UpdatesModeAgent).stream(
			{ messages: [{ role: "user", content: prompt }] },
			{ streamMode: "updates", subgraphs: true, configurable: { thread_id: threadId } },
		);
	} catch (error) {
		// The open failed before the stream existed — the envelope still carries
		// the outcome: the same failed-terminal shape, start then failed, each
		// an identity-less DRAFT (the registry stamps runId + threadId + seq at
		// enqueue — the ONE stamper; this producer never held a counter).
		logRunFailed(error);
		yield { type: "run.start" };
		progress?.touch();
		yield { type: "run.failed", error: failureMessage(error) };
		return;
	}

	const run: RunTranslation = {
		emitters: new EmitterIndex(),
		rootAi: [],
	};

	progress?.touch();
	yield { type: "run.start" };
	try {
		for await (const [namespace, update] of stream) {
			// Per observed chunk: progress is the chunk's arrival, before any
			// projection of it.
			progress?.touch();
			if (Array.isArray(namespace) && update !== null && typeof update === "object") {
				for (const draft of translateChunk(run, namespace, update)) {
					// Per yielded (→ enqueued) frame: the projection's output is progress too.
					progress?.touch();
					yield draft;
				}
			}
		}
		progress?.touch();
		yield { type: "run.done", answer: lastAiText({ messages: run.rootAi }) };
	} catch (error) {
		// The run's failure lane: the iterator threw mid-run. Events already
		// emitted keep their honest seq prefix; exactly one terminal follows.
		logRunFailed(error);
		progress?.touch();
		yield { type: "run.failed", error: failureMessage(error) };
	}
}

/**
 * The terminal-run seam's operator line: the error's own name plus the first
 * ~200 characters of its message — enough to land back at the failing seam,
 * never enough to flood the channel.
 */
function logRunFailed(error: unknown): void {
	const name = error instanceof Error ? error.name : "Error";
	const message = error instanceof Error ? error.message : String(error);
	logToolFailure({ kind: "run", detail: `${name}: ${message.slice(0, 200)}` });
}
