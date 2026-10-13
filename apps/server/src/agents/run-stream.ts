/**
 * The ONE deepagents-risk holder: translates a deepagents v3
 * `DeepAgentRunStream` (the `@experimental` projection stream, obtained ONLY
 * through an awaited `agent.streamEvents(input, { version: "v3" })`) into the
 * transport-agnostic `RunEvent` series. A deepagents version bump is a change
 * to THIS module alone; consumers (`agent-runtime.streamRun`, card 4's
 * transport) iterate `RunEvent` and never see a projection type.
 *
 * Translation (all hidden from callers — scenario 1's "any mix" plus the
 * guarantees):
 * - `run.start` opens the series synchronously, and every event carries the
 *   one `runId` + a 1-based strictly increasing `seq`, stamped at emit time.
 * - Root messages (`run.messages` — the orchestrator's lifecycles; subagent
 *   internals are NOT here) → `message.delta` from text deltas,
 *   `reasoning.delta` from reasoning deltas when the provider surfaces them
 *   through the LangChain mapping; absence is graceful and yields zero events.
 * - Root + subagent tool calls → `tool.start` / `tool.end`; `emitter` scopes
 *   attribution (`"root"` or the subagent name); status `finished` → `ok`,
 *   anything else → `error`.
 * - Subagent handles (`run.subagents`) → `subagent.start` on handle yield,
 *   `subagent.end` on the handle's output settle.
 * - Per-subagent message token deltas are deliberately NOT forwarded (locked
 *   decision). No AbortSignal anywhere (locked). No transport names (locked).
 *
 * Ensured lanes, whatever the underlying run does:
 * - the tool-call machinery settles an errored call on BOTH promise lanes
 *   (`status` → `"error"`, `output` → rejection); the output rejection is
 *   always observed (an unobserved one would escape as an unhandled process
 *   rejection — Bun exits 1 — even when the graph itself recovers), while the
 *   `status` lane alone decides the emitted end event.
 * - a failed stream open (`await agent.streamEvents(...)` rejecting) arrives
 *   inside the envelope as `run.start` → `run.failed`, never as an iterator
 *   throw without events.
 *
 * Exactly one terminal: after the run's output settles — `run.done` with the
 * `lastAiText` answer, or `run.failed` on the failure lane — all in-flight
 * producers are drained first, so no `tool.*` / `subagent.*` event can land
 * after the terminal. The run itself is eager: a consumer that stops iterating
 * never affects the underlying graph pump (scenario 6), and the terminal never
 * stalls — errors surface through the stream's own failure lane.
 */

import type { DeepAgent, DeepAgentRunStream } from "deepagents";
import type { BaseMessage } from "@langchain/core/messages";
import type { ChatModelStreamEvent } from "@langchain/core/language_models/event";
import type { ChatModelStream, ToolCallStream } from "@langchain/langgraph";
import type { RunEvent, RunEventDraft } from "./run-events";

/**
 * One subagent handle, structurally: the projection members this translation
 * consumes (`name` / `output` / `toolCalls` / nested `subagents`), widened from
 * the deepagents `SubagentRunStream`'s own type parameters so the recursive
 * consumer stays generic-variance-free. (The handle's per-token `messages`
 * stream is the locked-out surface — never consumed here.)
 */
interface SubagentHandle {
	readonly name: string;
	readonly output: Promise<unknown>;
	readonly toolCalls: AsyncIterable<ToolCallStream>;
	readonly subagents: AsyncIterable<SubagentHandle>;
}

/**
 * One root message handle = the deepagents `run.messages` element: the core
 * `ChatModelStream` projection minus the promise-like `then` (so a `for await`
 * variable stays the streaming handle, not the assembled message).
 */
type MessageHandle = Omit<ChatModelStream, "then">;

/**
 * The last AI turn of a finished run: the orchestrated answer, whatever the
 * graph recorded before it.
 */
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

/** The one error→message envelope spell: the failure lane's own text rule. */
function failureMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** What the whole stream needs to announce itself: run identity + thread. */
interface RunLabels {
	runId: string;
	threadId: string;
}

/**
 * A minimal async queue: producers (the projection pumps) push; the single
 * consumer awaits. Pushes never block — the pumps run to completion on their
 * own when a consumer drops, and a closed queue discards late pushes so nothing
 * can follow the terminal.
 */
class EventQueue<T> {
	private buffer: T[] = [];
	private waiters: ((result: IteratorResult<T>) => void)[] = [];
	private ended = false;

	push(item: T): void {
		if (this.ended) {
			return;
		}
		const waiter = this.waiters.shift();
		if (waiter !== undefined) {
			waiter({ value: item, done: false });
		} else {
			this.buffer.push(item);
		}
	}

	/** Close the queue: pending and future consumers are released, late pushes drop. */
	close(): void {
		this.ended = true;
		for (const waiter of this.waiters.splice(0)) {
			waiter({ value: undefined as unknown as T, done: true });
		}
	}

	/** The one consumer's cursor: `for await` over the queue drains push order exactly. */
	[Symbol.asyncIterator](): AsyncIterator<T> {
		return {
			next: (): Promise<IteratorResult<T>> => {
				if (this.buffer.length > 0) {
					return Promise.resolve({ value: this.buffer.shift() as T, done: false });
				}
				if (this.ended) {
					return Promise.resolve({ value: undefined as unknown as T, done: true });
				}
				return new Promise((resolve) => this.waiters.push(resolve));
			},
		};
	}
}

/**
 * Tracks in-flight pump promises so "wait for everything that already started"
 * is one call. Every pump swallows its own errors (the run's failure lane is
 * the ONLY error path — `run.failed`), so what is tracked neither rejects nor
 * disturbs the count; `drain` waits until the set is empty, including pumps
 * that queued work while we waited.
 */
class PumpTracker {
	private pending = new Set<Promise<unknown>>();

	/** Register a pump promise as in-flight; `drain` waits until it is gone. */
	settled(promise: Promise<unknown>): void {
		const tracked = promise.then(
			() => {
				this.pending.delete(tracked);
			},
			() => {
				this.pending.delete(tracked);
			},
		);
		this.pending.add(tracked);
	}

	async drain(): Promise<void> {
		while (this.pending.size > 0) {
			await Promise.allSettled([...this.pending]);
		}
	}
}

/**
 * Open the v3 stream for one question and hand the caller the `RunEvent`
 * series — the keystone call shape this module alone carries. The graph starts
 * when the stream is first iterated (the caller of `streamRun`/`ask` iterates
 * immediately) and, once started, keeps running under a dropped consumer — the
 * eager projection pump is deepagents', not an iteration of this generator.
 *
 * The open itself is part of the envelope: `agent.streamEvents(...)` is
 * awaited under a guard, so even a failed open (the consumer visible throw
 * before the run ever started) arrives as the ordered `run.start` →
 * `run.failed` series, then closes. Consumers only iterate — there is no
 * second, envelopeless error lane.
 */
export async function* runEventStream(
	agent: DeepAgent,
	prompt: string,
	threadId: string,
): AsyncGenerator<RunEvent, void, unknown> {
	const labels: RunLabels = { runId: crypto.randomUUID(), threadId };
	let run: DeepAgentRunStream;
	try {
		run = await agent.streamEvents(
			{ messages: [{ role: "user", content: prompt }] },
			{ version: "v3", configurable: { thread_id: threadId } },
		);
	} catch (error) {
		// The open failed before the projection existed — the envelope still
		// carries the outcome: the same failed-terminal shape, start then
		// failed, stamped with this run's own 1-based seq.
		yield { type: "run.start", runId: labels.runId, seq: 1, threadId: labels.threadId };
		yield { type: "run.failed", runId: labels.runId, seq: 2, threadId: labels.threadId, error: failureMessage(error) };
		return;
	}
	for await (const event of projectRunStream(run, labels)) {
		yield event;
	}
}

/**
 * The projection → envelope translation itself: consumes one already-opened
 * v3 run stream and yields the ordered `RunEvent` series.
 */
export function projectRunStream(run: DeepAgentRunStream, labels: RunLabels): AsyncIterable<RunEvent> {
	const queue = new EventQueue<RunEvent>();
	const tracker = new PumpTracker();
	let seq = 0;
	const emit = (draft: RunEventDraft): void => {
		seq += 1;
		queue.push({ ...draft, seq } as RunEvent);
	};

	// The series opens HERE, synchronously — every pump below only reaches the
	// queue after its first await, so `run.start` is push-order first. (This is
	// the envelope's own open; the keystone v3 call lives in `runEventStream`.)
	emit({ type: "run.start", runId: labels.runId, threadId: labels.threadId });

	/** One ChatModelStream: one message lifecycle, deltas forwarded verbatim. */
	async function pumpMessage(handle: MessageHandle, fallbackMessageId: string): Promise<void> {
		// The provider-assigned message id when `message-start` carries one, else
		// a synthetic per-run id — either way ONE id groups all deltas of the message.
		let messageId = fallbackMessageId;
		for await (const event of handle) {
			if (event.event === "message-start" && typeof event.id === "string" && event.id.length > 0) {
				messageId = event.id;
			} else if (event.event === "content-block-delta" && event.delta.type === "text-delta") {
				const delta = event.delta;
				if (delta.text.length > 0) {
					emit({ type: "message.delta", messageId, text: delta.text, runId: labels.runId, threadId: labels.threadId });
				}
			} else if (event.event === "content-block-delta" && event.delta.type === "reasoning-delta") {
				const delta = event.delta;
				if (delta.reasoning.length > 0) {
					emit({
						type: "reasoning.delta",
						messageId,
						text: delta.reasoning,
						runId: labels.runId,
						threadId: labels.threadId,
					});
				}
			}
		}
	}

	/**
	 * One tool call, at whatever scope its handle appeared: start, then its end.
	 *
	 * An errored call settles BOTH promise lanes: langchain's tool-call
	 * transformer resolves `status` to `"error"` AND rejects `output` (it does
	 * both even when the graph itself recovers — the ToolNode turns a thrown
	 * tool into an error ToolMessage and the run goes on). The output lane is
	 * therefore observed UNCONDITIONALLY, the moment the handle exists: an
	 * unobserved rejection would escape as an unhandled process rejection
	 * (Bun forces exit 1, dumping a stack mid-run) — the failure the envelope
	 * must absorb. The `status` lane alone decides the emitted end event.
	 */
	async function pumpToolCall(call: ToolCallStream, emitter: string): Promise<void> {
		emit({
			type: "tool.start",
			callId: call.callId,
			name: call.name,
			emitter,
			input: call.input,
			runId: labels.runId,
			threadId: labels.threadId,
		});
		call.output.catch(() => undefined);
		const status = await call.status;
		if (status === "finished") {
			emit({
				type: "tool.end",
				callId: call.callId,
				emitter,
				status: "ok",
				output: await call.output,
				runId: labels.runId,
				threadId: labels.threadId,
			});
			return;
		}
		emit({
			type: "tool.end",
			callId: call.callId,
			emitter,
			status: "error",
			runId: labels.runId,
			threadId: labels.threadId,
		});
	}

	/** One subagent handle: start when it yields, end when its output settles. */
	async function pumpSubagent(handle: SubagentHandle): Promise<void> {
		const label = { name: handle.name, runId: labels.runId, threadId: labels.threadId };
		emit({ type: "subagent.start", ...label });
		// The handle's own tool calls are attributed to it — emitter = subagent
		// name; nested dispatches (not produced by this runtime today, but the
		// projection is arbitrary-depth) repeat the same spell at their own level.
		const calls = new PumpTracker();
		for await (const call of handle.toolCalls) {
			calls.settled(pumpToolCall(call, handle.name));
		}
		for await (const nested of handle.subagents) {
			calls.settled(pumpSubagent(nested));
		}
		// The end event follows ALL of this subagent's activity, never a later
		// sibling's — the scope drains what IT alone started.
		await calls.drain();
		try {
			await handle.output;
			emit({ type: "subagent.end", ...label, status: "ok" });
		} catch {
			emit({ type: "subagent.end", ...label, status: "error" });
		}
	}

	// The pumps: root message lifecycles, root tool calls, subagent handles.
	// Each is tagged in the tracker so the terminal can wait them out.

	tracker.settled(
		(async () => {
			let synthetic = 0;
			for await (const handle of run.messages) {
				synthetic += 1;
				await pumpMessage(handle, `msg-${synthetic}`);
			}
		})(),
	);

	tracker.settled(
		(async () => {
			// Spawn per call — parallel calls interleave their starts/ends — then
			// wait the SPAWNED ones out before this pump itself is done.
			const calls = new PumpTracker();
			for await (const call of run.toolCalls) {
				calls.settled(pumpToolCall(call, "root"));
			}
			await calls.drain();
		})(),
	);

	tracker.settled(
		(async () => {
			for await (const handle of run.subagents) {
				await pumpSubagent(handle);
			}
		})(),
	);

	// The terminal: exactly one, after every in-flight producer drained.
	void (async () => {
		try {
			const state = await run.output;
			await tracker.drain();
			emit({
				type: "run.done",
				answer: lastAiText(state as unknown as { messages: BaseMessage[] }),
				runId: labels.runId,
				threadId: labels.threadId,
			});
		} catch (error) {
			await tracker.drain();
			emit({
				type: "run.failed",
				error: failureMessage(error),
				runId: labels.runId,
				threadId: labels.threadId,
			});
		} finally {
			queue.close();
		}
	})();

	return queue;
}
