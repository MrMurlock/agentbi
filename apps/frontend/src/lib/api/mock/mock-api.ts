/**
 * The phase-1 filling of the `AgentBIApi` seam: a store of rows in memory plus
 * the two scripted run series, played locally — zero network, zero server
 * imports. Every honesty rule the card pinned is mirrored here, not negotiated
 * away:
 *
 * - `sendPrompt` rejects on an unknown session (the server answers 404) and
 *   applies the auto-title BEFORE the generator is returned
 *   (apps/server/src/server/routes/runs.ts:151-158 awaits titling before the
 *   stream starts) — so any `listSessions()` from the moment the run begins
 *   already carries the titled row, whether the consumer reads one event or
 *   the whole series.
 * - `touch` happens on `run.done` with the ANSWER — the stream-loop's spelling
 *   (apps/server/src/server/routes/runs.ts:118-127). `run.failed` leaves no
 *   answer behind.
 * - The thread read-back records only `{role, content}` turns: the user prompt
 *   on begin, the answer when `run.done` passes through — the same shape
 *   `readThreadMessages` returns.
 * - A consumer dropping the iteration never aborts a script: the generator
 *   plays to its one terminal on its own pacing.
 * - No timestamps are manufactured for the views: summary rows carry
 *   `{id, title, lastMessage}` only, and the thread history carries the
 *   seam's `ThreadMessage` fields (the seeded threads may embed the
 *   `toolCalls`/`tool` surface the synthesized activity pairs from; the
 *   mock's own scripted runs record prose turns only).
 */

import { UnknownPlotError, type AgentBIApi, type RunEvent, type RunState, type SessionSummary, type ThreadMessage } from "../types.js";
import {
	MOCK_PLOT_ASSETS,
	MOCK_PLOT_IDS,
	MOCK_REPORTS,
	MOCK_REPORT_MARKDOWNS,
	MOCK_SEED_SESSIONS,
	MOCK_SEED_THREADS,
} from "./fixtures.js";
import { stampRunScript, type MockRunScript } from "./run-scripts.js";

/** One in-memory session row: the summary the list answers plus the thread read-back and how many runs played here. */
interface MockSessionRow {
	id: string;
	title: string | null;
	lastMessage: string | null;
	history: ThreadMessage[];
	/** How many asks this session already had; the ask NUMBER picks the script (1st → success, 2nd → failed, then alternating). */
	runs: number;
	/** The LAST run this mock played (its id + script + thread) — the state/reattach faces' memory. */
	lastRun: { runId: string; script: MockRunScript; threadId: string } | null;
}

/** A duplicate `createSession` id is named, the way the server turns P2002 into a 409 (apps/server/src/persistence/session-store.ts). */
export class MockSessionExistsError extends Error {
	readonly id: string;

	constructor(id: string) {
		super(`Session '${id}' already exists.`);
		this.name = "MockSessionExistsError";
		this.id = id;
	}
}

/** A 404 in server terms — every per-id route (and this mock) rejects unknown ids rather than guessing. */
export class MockNotFoundError extends Error {
	readonly id: string;

	constructor(kind: string, id: string) {
		super(`No ${kind} '${id}'.`);
		this.name = "MockNotFoundError";
		this.id = id;
	}
}

/** The mock's cursor mismatch: the requested runId is not this session's LAST run (the 409 face). */
export class MockRunMismatchError extends Error {
	constructor(runId: string) {
		super(`Run id '${runId}' does not match this session's run.`);
		this.name = "MockRunMismatchError";
	}
}

/**
 * The mock's titling: the server summarizes the prompt with its title model
 * before the run starts; the mock runs ONE deterministic truncation of the
 * same prompt — first words, word-bounded, ~48 chars.
 */
function deriveMockTitle(prompt: string): string {
	const collapsed = prompt.trim().replace(/\s+/g, " ");
	if (collapsed.length <= 48) {
		return collapsed.length > 0 ? collapsed : "Consulta";
	}
	return `${collapsed.slice(0, 48).replace(/\s+\S*$/, "")}…`;
}

/**
 * The play pacing, ms per event type: rounds breathe so the tool/subagent
 * activity surface has a beat.
 */
const PLAY_PACE_MS: Partial<Record<RunEvent["type"], number>> = {
	"run.start": 120,
	"tool.start": 320,
	"tool.end": 160,
	"subagent.start": 320,
	"subagent.end": 160,
	"run.done": 180,
	"run.failed": 180,
};

const DEFAULT_PACE_MS = 80;

/**
 * Build ONE mock api over one store. Phase 2 does not import this file: the
 * module behind `lib/api/index.ts` is the only place that changes.
 */
export function createMockApi(): AgentBIApi {
	// Newest first, exactly the order `listSessions` answers — new sessions are
	// unshifted onto the same array the seeds came from.
	const rows: MockSessionRow[] = MOCK_SEED_SESSIONS.map((summary) => ({
		id: summary.id,
		title: summary.title,
		lastMessage: summary.lastMessage,
		history: [...(MOCK_SEED_THREADS[summary.id] ?? [])],
		// Seeded rows stand for past-run state per the honesty invariant, so
		// their NEXT ask is number 2 — the failed script — by ask number.
		runs: 1,
		lastRun: null,
	}));

	const row = (id: string): MockSessionRow => {
		const found = rows.find((candidate) => candidate.id === id);
		if (found === undefined) {
			throw new MockNotFoundError("session", id);
		}
		return found;
	};

	/** The ask NUMBER decides: first ask runs the full success vocabulary, second runs the failed terminal, then they alternate. */
	const scriptFor = (askNumber: number): MockRunScript => (askNumber % 2 === 1 ? "success" : "failed");

	return {
		async listSessions(): Promise<SessionSummary[]> {
			return rows.map((r): SessionSummary => ({ id: r.id, title: r.title, lastMessage: r.lastMessage }));
		},

		async createSession(id: string): Promise<SessionSummary> {
			if (rows.some((r) => r.id === id)) {
				throw new MockSessionExistsError(id);
			}
			const fresh: MockSessionRow = {
				id,
				title: null,
				lastMessage: null,
				history: [],
				runs: 0,
				lastRun: null,
			};
			rows.unshift(fresh);
			return { id: fresh.id, title: fresh.title, lastMessage: fresh.lastMessage };
		},

		async getThread(id: string): Promise<ThreadMessage[]> {
			return row(id).history.map((message) => ({ ...message }));
		},

		async getReports() {
			return MOCK_REPORTS.map((report) => ({ ...report }));
		},

		async getReport(name: string): Promise<string> {
			const markdown = MOCK_REPORT_MARKDOWNS[name];
			if (markdown === undefined) {
				throw new MockNotFoundError("report", name);
			}
			return markdown;
		},

		async getPlotAsset(id: string): Promise<string> {
			const svg = MOCK_PLOT_ASSETS[id];
			if (svg === undefined || !MOCK_PLOT_IDS.includes(id)) {
				// The seam's DEFINITIVE miss — `UnknownPlotError`, the 404 in phase-2
				// terms: the id simply is not served. The cache side memoizes exactly
				// this class (the Skeleton fallback, never a broken image); transport
				// trouble rejects with a real error and stays retryable.
				throw new UnknownPlotError(id);
			}
			return svg;
		},

		async runState(id: string): Promise<RunState> {
			const target = row(id);
			if (target.lastRun === null) {
				throw new MockNotFoundError("run", id);
			}
			// The mock's runs always PLAY to their one terminal on sendPrompt, so
			// the state mirrors the played script's terminal (never "running").
			const lastSeq = stampRunScript(target.lastRun.script, { runId: target.lastRun.runId, threadId: target.lastRun.threadId }).length;
			const stamp = new Date().toISOString();
			return {
				status: target.lastRun.script === "failed" ? "failed" : "done",
				runId: target.lastRun.runId,
				startedAt: stamp,
				lastProgressAt: stamp,
				lastSeq,
			};
		},

		async runEvents(id: string, runId: string, since: number): Promise<AsyncIterable<RunEvent>> {
			const target = row(id);
			const lastRun = target.lastRun;
			if (lastRun === null || lastRun.runId !== runId) {
				// A cursor from another run is the 409 face — a TYPEDE error, the
				// same discrimination the real client's HTTP mapping answers.
				throw new MockRunMismatchError(runId);
			}
			// Replay the buffered frames with seq > since, then close (the mock's
			// runs always settle). Fresh stamps, same identity: replay bytes are
			// THIS run's own frames.
			const replay = stampRunScript(lastRun.script, { runId: lastRun.runId, threadId: lastRun.threadId }).filter(
				(event) => event.seq > since,
			);
			return Promise.resolve({
				[Symbol.asyncIterator]: () => ({
					async next(): Promise<IteratorResult<RunEvent>> {
						const event = replay.shift();
						return event === undefined ? { done: true, value: undefined } : { done: false, value: event };
					},
				}),
			});
		},

		async sendPrompt(id: string, prompt: string): Promise<AsyncIterable<RunEvent>> {
			const target = row(id);
			// Titling BEFORE the stream exists: the row is titled by the time this
			// promise resolves, so listSessions can never observe an untitled
			// post-run session (runs.ts:151-158's awaited order, mirrored).
			if (target.title === null) {
				target.title = deriveMockTitle(prompt);
			}
			target.history.push({ role: "user", content: prompt });
			const script = scriptFor(target.runs + 1);
			target.runs += 1;
			const runId = `mock-run-${target.runs}-${target.id.slice(0, 8)}`;
			// The run's memory — the state/reattach faces' read-back source.
			target.lastRun = { runId, script, threadId: target.id };
			const events = stampRunScript(script, { runId, threadId: target.id });
			return Promise.resolve({
				[Symbol.asyncIterator]: () => ({
					async next(): Promise<IteratorResult<RunEvent>> {
						const event = events.shift();
						if (event === undefined) {
							return { done: true, value: undefined };
						}
						await new Promise((resolve) => setTimeout(resolve, PLAY_PACE_MS[event.type] ?? DEFAULT_PACE_MS));
						if (event.type === "run.done") {
							// The route touches AFTER the frame, with the answer — the
							// read-back then carries user + ai turns only.
							target.history.push({ role: "ai", content: event.answer });
							target.lastMessage = event.answer;
						}
						return { done: false, value: event };
					},
				}),
			});
		},
	};
}
