/**
 * The frontend's data seam, typed ONCE for both fillings: the phase-1 mock
 * modules (in-memory scripts) and the phase-2 real client (REST + fetch-streamed
 * SSE). Phase 2 swaps the modules behind `AgentBIApi` and NO view rewrite
 * happens — views and state import only `#lib/api`, never a mock fixture or an
 * event-assembly detail.
 *
 * `RunEventFields` + `RunEvent` below are a **verbatim copy** of
 * `apps/server/src/agents/run-events.ts:26-60` (pointer, never an import — no
 * cross-app dependency). `sendPrompt` returns `Promise<AsyncIterable<RunEvent>>`
 * deliberately: the phase-2 client parses `event:`/`data:` frames into exactly
 * these objects (EventSource cannot authenticate), and the mock yields the same
 * typed objects from an async generator. No "get stream by url string" shape
 * may ever invite an `<img src>` or EventSource design.
 *
 * Supporting data shapes mirror the server's honest read-backs with pointer
 * comments; the chat-history shape is `{role, content}` plus the tool
 * surface the server's messages read-back carries for it (`toolCalls` on
 * `ai`, the tool-result fields on `tool`) — no timestamps, no per-message
 * ids (locked out of scope).
 */

/** [verbatim copy · apps/server/src/agents/run-events.ts:25-33] The fields every event carries, whatever its discrimination. */
export interface RunEventFields {
	/** Stable id of the whole run (one `streamRun` call). */
	runId: string;
	/** 1-based, strictly increasing within the run; assigned at emit order. */
	seq: number;
	/** The checkpointer thread the run continued or started. */
	threadId: string;
}

/** [verbatim copy · apps/server/src/agents/run-events.ts:35-60] */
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
	/** [pointer · run-events.ts run.slow/run.resumed] The watchdog's NON-terminal notice pair. */
	| { type: "run.slow"; runId: string; seq: number; threadId: string }
	| { type: "run.resumed"; runId: string; seq: number; threadId: string };

/**
 * The run's decoupled status, as the state endpoint answers it
 * [pointer · apps/server/src/server/routes/runs-state.ts]. `slow` is
 * NON-terminal (an alive-but-idling run, never an error); a 404 (no run
 * record — never started, or the server restarted) rejects the read like
 * every other per-id miss.
 */
export interface RunState {
	status: "running" | "slow" | "done" | "failed";
	runId: string;
	/** ISO instant the run started. */
	startedAt: string;
	/** ISO instant of the last progress arrival (chunk, frame or terminal). */
	lastProgressAt: string;
	/** The registry's last stamped seq — the resync cursor. */
	lastSeq: number;
	error?: string;
}

/**
 * Raised by `getPlotAsset` for an id NOTHING serves — the 404 in the phase-2
 * client's terms — and by nothing else: transport trouble (a hiccup, a 5xx, an
 * aborted fetch) rejects with whatever real error the client lets through,
 * never this one. That distinction is load-bearing: the plot cache memoizes
 * ONLY `UnknownPlotError` rejections as permanent misses, so a transport
 * failure stays retryable on a later fill/prime while a mis-typed id stops
 * re-fetching forever. The phase-2 client maps the
 * `GET /api/plots/:id.svg` 404 to this error; every other seam face keeps its
 * plain rejections (unknown sessions/reports are one-off reads, not carried by
 * a retried cache).
 */
export class UnknownPlotError extends Error {
	readonly plotId: string;

	constructor(plotId: string) {
		super(`No plot asset '${plotId}'.`);
		this.name = "UnknownPlotError";
		this.plotId = plotId;
	}
}

/** One AI tool call of the read-back. [pointer · the server's messages contract] */
export interface ThreadToolCall {
	id: string;
	name: string;
	args: Record<string, unknown>;
}

/**
 * One message of a session thread's read-back. [pointer · the
 * server's `GET /api/sessions/:id/messages` contract] — `user`/`ai` are the
 * prose turns; `tool` is a RESULT row only (paired with the emitting `ai`
 * turn's `toolCalls` entry by `toolCallId`), `content` capped server-side
 * (~4000 chars). `toolCalls` rides `ai` only; the tool-result fields ride
 * `tool` only.
 */
export interface ThreadMessage {
	role: "user" | "ai" | "tool";
	content: string;
	/** `ai` only: this turn's root-level tool calls, in call order. */
	toolCalls?: ThreadToolCall[];
	/** `tool` only: the `toolCalls[].id` this result answers. */
	toolCallId?: string;
	/** `tool` only: the tool's name, restated for display. */
	toolName?: string;
	/** `tool` only: the execution terminal the server recorded. */
	status?: "ok" | "error";
}

/**
 * One row of the session list. [pointer ·
 * apps/server/src/persistence/session-store.ts:19-25 `SessionRow`] minus the
 * timestamps the views never render and phone-home nothing about. `id` IS the
 * thread id (client-minted UUID, carried on `createSession`); `title` is `null`
 * until the session's first run titles it.
 */
export interface SessionSummary {
	id: string;
	title: string | null;
	lastMessage: string | null;
}

/** One row of the global reports list. [pointer · apps/server/src/server/routes/files.ts:66] */
export interface ReportSummary {
	name: string;
	size: number;
	/** ISO instant of the file's mtime, as the server serializes it. */
	mtime: string;
}

/**
 * THE seam. View modules (and the state composition behind them) consume the
 * app through this interface only:
 *
 * - `listSessions` — the session list, newest first (the server lists by
 *   creation desc).
 * - `createSession(id)` — the client mints the UUID; duplicating a known id is
 *   a rejected call (the server answers 409).
 * - `getThread(id)` — the conversation read-back, oldest first; unknown id →
 *   rejected call (the server answers 404).
 * - `getReports` / `getReport(name)` — the `.md` names together with their
 *   stat row, and the report's markdown text.
 * - `getPlotAsset(id)` — the SVG TEXT for `plot:<id>` (16-hex ids). The mock
 *   returns a baked-in fixture string; the phase-2 client fetches
 *   `GET /api/plots/:id.svg` with an Authorization header and returns its
 *   text. Blob/object-URL creation stays cache-side, never in the seam. An id
 *   nothing serves rejects with `UnknownPlotError` — the definitive miss the
 *   plot cache memoizes; transport failures reject normally and stay
 *   retryable.
 * - `sendPrompt(id, prompt)` — begins one run on the session's thread. The
 *   title side effect the server does before the stream starts
 *   (apps/server/src/server/routes/runs.ts:151-158) happens by the time the
 *   promise resolves: any later `listSessions()` returns the titled row.
 *   An ACTIVE-run session is refused with 409 (the new guard) — the state
 *   layer reads that HTTP status as "reattach instead".
 * - `runState(id)` — the run's decoupled status face (`RunState`); rejects
 *   404 when no run record exists for the session.
 * - `runEvents(id, runId, since)` — the REATTACH stream: an SSE GET that
 *   replays every buffered frame with `seq > since` (SSE `id:` cursor
 *   frames) and continues live; an unknown runId (cursor mismatch) is
 *   refused with 409. Never starts a run.
 */
export interface AgentBIApi {
	listSessions(): Promise<SessionSummary[]>;
	createSession(id: string): Promise<SessionSummary>;
	getThread(id: string): Promise<ThreadMessage[]>;
	getReports(): Promise<ReportSummary[]>;
	getReport(name: string): Promise<string>;
	getPlotAsset(id: string): Promise<string>;
	sendPrompt(id: string, prompt: string): Promise<AsyncIterable<RunEvent>>;
	runState(id: string): Promise<RunState>;
	runEvents(id: string, runId: string, since: number): Promise<AsyncIterable<RunEvent>>;
}
