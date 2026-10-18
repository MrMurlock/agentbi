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
 *
 * The delta frames are GONE (locked decision): `message.delta` and
 * `reasoning.delta` no longer exist in this envelope. The run ends in
 * `run.done` with the full answer in one frame, and the per-token
 * materialization they required (the streaming-wedge pathology) is not built
 * by `run-stream.ts` at all — the tool and subagent lifecycle frames are the
 * whole observable activity surface.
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
	| { type: "run.failed"; runId: string; seq: number; threadId: string; error: string }
	/**
	 * The stall notice pair (run-visibility card): NON-terminal frames the
	 * registry's watchdog stamps through the SAME enqueue point as every
	 * other frame — one counter, no second stamp site. `run.slow` says the
	 * run stopped making progress past its conf-tunable stall window and is
	 * NOT an error; `run.resumed` says progress came back and the status is
	 * `running` again. Neither is ever a terminal and the set of the
	 * terminals stays exactly `{ run.done, run.failed }`.
	 */
	| { type: "run.slow"; runId: string; seq: number; threadId: string }
	| { type: "run.resumed"; runId: string; seq: number; threadId: string };

/**
 * Union-coverage helper: every member of `RunEvent` minus the identity and
 * order fields — the identity (`runId` / `threadId`) comes from the run
 * record the REGISTRY creates and `seq` is stamped AT ENQUEUE by that same
 * registry (the ONE stamper; the producer never saw a counter, see
 * `run-stream.ts`). Distributed over the union — one picky, exhaustive
 * construction site for the drafts each translation function builds.
 */
export type RunEventDraft = RunEvent extends infer Event
	? Event extends { seq: number }
		? Omit<Event, "runId" | "threadId" | "seq">
		: never
	: never;
