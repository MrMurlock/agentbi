/**
 * The real client's REST half: the six non-run methods of `AgentBIApi`
 * (`sendPrompt` is slice 3's SSE module). Every method goes through the
 * `http.ts` wrapper — bearer attach, `{error}` parse, status mapping,
 * `onUnauthorized` — so this module owns only RESOURCE mapping: the paths the
 * server routes answer, the body dialects they return, and the one typed face
 * the seam carries (`getPlotAsset`'s 404 → `UnknownPlotError`).
 *
 * Honesty pins kept here:
 * - session rows arrive as the server's SUPERSET (the 201 row also carries
 *   `createdAt`/`updatedAt`) and are reduced to the summary subset — extras
 *   are simply never copied, no strict-schema rejection anywhere;
 * - the thread read-back is re-picked into exactly the seam's `ThreadMessage`
 *   fields (prose + the tool surface); the summary/chat extras the server may
 *   add are simply never copied, no strict-schema rejection anywhere;
 * - `getPlotAsset` maps ONLY the route's 404 to `UnknownPlotError` (the
 *   definitive miss the plot cache memoizes); a 401, a 5xx or a transport
 *   failure reject plainly and stay retryable;
 * - report/thread 404s and the createSession 409 reject with the server's
 *   own message — the honest error states phase 1 already owns render them.
 */

import { isHttpFailure, type Http } from "./http.js";
import {
	UnknownPlotError,
	type AgentBIApi,
	type ReportSummary,
	type RunState,
	type SessionSummary,
	type ThreadMessage,
} from "./types.js";

export interface RestDeps {
	http: Http;
}

/** The deliverable of this slice: everything but the run-stream faces. */
export type RestApi = Omit<AgentBIApi, "sendPrompt" | "runEvents">;

/**
 * The server's session row. [pointer · apps/server/src/persistence/session-store.ts] —
 * the wire shape is the superset (its 201/list rows also carry
 * `createdAt`/`updatedAt`); we type only what we read and pick the subset out.
 */
interface ServerSessionRow {
	id: string;
	title: string | null;
	lastMessage: string | null;
}

/** The subset pick IS the tolerance: unknown extras never reach `SessionSummary`. */
function toSummary(row: ServerSessionRow): SessionSummary {
	return { id: row.id, title: row.title, lastMessage: row.lastMessage };
}

export function createRestApi(deps: RestDeps): RestApi {
	return {
		async listSessions(): Promise<SessionSummary[]> {
			const response = await deps.http.request("sessions");
			const rows = (await response.json()) as ServerSessionRow[];
			return rows.map(toSummary);
		},

		async createSession(id: string): Promise<SessionSummary> {
			const response = await deps.http.request("sessions", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id }),
			});
			return toSummary((await response.json()) as ServerSessionRow);
		},

		async getThread(id: string): Promise<ThreadMessage[]> {
			const response = await deps.http.request(`sessions/${encodeURIComponent(id)}/messages`);
			// [pointer · the server's messages contract] — re-picked field by
			// field: prose turns carry `{role, content}`; `ai` additionally
			// carries `toolCalls`, `tool` carries the result fields. Unknown
			// extras never reach `ThreadMessage`.
			const messages = (await response.json()) as ThreadMessage[];
			return messages.map((message) => ({
				role: message.role,
				content: message.content,
				...(message.toolCalls === undefined ? {} : { toolCalls: message.toolCalls }),
				...(message.toolCallId === undefined ? {} : { toolCallId: message.toolCallId }),
				...(message.toolName === undefined ? {} : { toolName: message.toolName }),
				...(message.status === undefined ? {} : { status: message.status }),
			}));
		},

		async getReports(): Promise<ReportSummary[]> {
			const response = await deps.http.request("reports");
			// [pointer · apps/server/src/server/routes/files.ts statOrNull] — `{name, size, mtime ISO}`.
			const rows = (await response.json()) as ReportSummary[];
			return rows.map((row) => ({ name: row.name, size: row.size, mtime: row.mtime }));
		},

		async getReport(name: string): Promise<string> {
			const response = await deps.http.request(`reports/${encodeURIComponent(name)}`);
			return response.text();
		},

		async runState(id: string): Promise<RunState> {
			// The state face's plain read: a 404 (no run for the session) and any
			// other non-ok status reject through the wrapper naming the cause —
			// the state layer's reconnect loop catches and demotes honestly.
			const response = await deps.http.request(`sessions/${encodeURIComponent(id)}/run`);
			const state = (await response.json()) as RunState;
			return {
				status: state.status,
				runId: state.runId,
				startedAt: state.startedAt,
				lastProgressAt: state.lastProgressAt,
				lastSeq: state.lastSeq,
				...(state.error === undefined ? {} : { error: state.error }),
			};
		},

		async getPlotAsset(id: string): Promise<string> {
			try {
				const response = await deps.http.request(`plots/${encodeURIComponent(id)}.svg`);
				return await response.text();
			} catch (error) {
				// The route's 404 is THE seam's definitive miss; every other
				// failure (401, 5xx, transport, mid-body read) stays a plain,
				// retryable rejection — never `UnknownPlotError`.
				if (isHttpFailure(error) && error.status === 404) {
					throw new UnknownPlotError(id);
				}
				throw error;
			}
		},
	};
}
