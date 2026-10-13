/**
 * The typed run-event envelope: ONE ordered, transport-agnostic series per
 * ask — nothing here names SSE, HTTP, or Bun-serve, and no LangChain/deepagents
 * symbol may leak into a consumer. Card 4's `src/server/` serializes these
 * objects without importing a single agent-layer type beyond this file and
 * `streamRun`.
 *
 * Every event carries `runId` + a per-run monotonic `seq` + `threadId` — start
 * and terminals included (scenario 1's spelling). `emitter` scopes tool
 * attribution: `"root"` (the orchestrator's own calls, the `task` delegation
 * included) or the subagent name (`domain-<id>` | `redactor`).
 *
 * Exactly one terminal ends each series: `run.done` (its `answer` is what
 * `ask()` returns) or `run.failed`. There is no third terminal and no
 * progress line — the envelope IS the run's observable surface.
 */

/** The fields every event carries, whatever its discrimination. */
export interface RunEventFields {
	/** Stable id of the whole run (one `streamRun` call). */
	runId: string;
	/** 1-based, strictly increasing within the run; assigned at emit order. */
	seq: number;
	/** The checkpointer thread the run continued or started. */
	threadId: string;
}

export type RunEvent =
	| { type: "run.start"; runId: string; seq: number; threadId: string }
	| {
			type: "message.delta";
			runId: string;
			seq: number;
			threadId: string;
			/** Groups every delta of one message lifecycle; reasoning deltas share it within a message. */
			messageId: string;
			text: string;
	  }
	| {
			type: "reasoning.delta";
			runId: string;
			seq: number;
			threadId: string;
			/** The same message the text deltas belong to. */
			messageId: string;
			text: string;
	  }
	| {
			type: "tool.start";
			runId: string;
			seq: number;
			threadId: string;
			callId: string;
			name: string;
			emitter: string;
			input?: unknown;
	  }
	| {
			type: "tool.end";
			runId: string;
			seq: number;
			threadId: string;
			callId: string;
			emitter: string;
			status: "ok" | "error";
			output?: unknown;
	  }
	| { type: "subagent.start"; runId: string; seq: number; threadId: string; name: string }
	| { type: "subagent.end"; runId: string; seq: number; threadId: string; name: string; status: "ok" | "error" }
	| { type: "run.done"; runId: string; seq: number; threadId: string; answer: string }
	| { type: "run.failed"; runId: string; seq: number; threadId: string; error: string };

/**
 * Union-coverage helper: every member of `RunEvent` minus the sequence number,
 * distributed over the union. The translator stamps `seq` at emit time, so it
 * builds drafts and gets one picky, exhaustive construction site.
 */
export type RunEventDraft = RunEvent extends infer Event
	? Event extends { seq: number }
		? Omit<Event, "seq">
		: never
	: never;
