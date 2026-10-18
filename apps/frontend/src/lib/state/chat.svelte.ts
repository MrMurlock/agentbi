/**
 * Chat composition: the rune `$state` module driving off the `AgentBIApi`
 * seam and its `RunEvent` stream (module map: "Chat / reports state
 * composition"). Views render off this module only — they never import the
 * mock, the event union spellings, or the blob logic.
 *
 * What it owns:
 * - the session list (`ensureSessions` lazily hydrates; re-fetches are exact:
 *   the server/mocks title BEFORE the stream starts — runs.ts:151-158 — so
 *   the send flow re-fetches as soon as `sendPrompt` resolves and the row is
 *   titled from the moment the run begins);
 * - the selected session + its thread turns: the read-back's prose turns
 *   plus the synthesized `toolCalls` activity (tool results pair by
 *   `toolCallId`), collapsed into render turns;
 * - the send flow: in-flight turn assembly from the `RunEvent` stream — the
 *   run keeps its prose silent until `run.done` lands the full `answer` in
 *   one frame (the delta frames are gone from the envelope), tool and
 *   subagent rounds surface as per-event ActivityRows in strict arrival
 *   order (DOM order IS event order), `run.failed` renders a visible error
 *   state;
 * - the new-chat flow: the client mints the UUID and carries it on
 *   `createSession` — the id never has fake server authority;
 * - the select/new-chat failure surface (`selectError`, fix-slice-5 review
 *   amendment): the state's OWN catches in `select`/`startNewChat` name the
 *   failure honestly — a 401 is the auth dialog's instead (the same
 *   `dialogOwnsFailure` predicate the boot catch uses; chat → auth is acyclic).
 *
 * It is a FACTORY (`createChatState`) precisely so the offline tests can
 * build a fresh instance over a fresh mock (the auth seam is injectable for
 * the same reason); the module-level `chat` is the single instance the views
 * compose through. No Stop/cancel affordance exists here — the server has no
 * cancel endpoint (card non-goal).
 */

import { api } from "../api/index.js";
import { isHttpFailure } from "../api/http.js";
import type { AgentBIApi, RunEvent, RunState, SessionSummary, ThreadMessage, ThreadToolCall } from "../api/types.js";
import { auth, type AuthState } from "./auth.svelte.js";
import { plotCache } from "./plot-cache.svelte.js";

export type ChatTurnStatus = "complete" | "streaming" | "failed";

/**
 * The status pill's state machine (run-visibility card, slice 4): the
 * run-side lifecycle decoupled from the SSE connection. Display strings live
 * HERE (frontend-owned, the card's pin — "Esta tardando mas de lo esperado"
 * among them); whether any component renders them is the view's call.
 */
export type RunStatusPill = "idle" | "working" | "reconnecting" | "slow" | "completed" | "failed";

/** The pill's ONE display source — the exact wide string the story states lives in the frontend. */
export const RUN_STATUS_PILL_LABELS: Record<RunStatusPill, string> = {
	idle: "",
	working: "Trabajando",
	reconnecting: "Reconectando…",
	slow: "Esta tardando mas de lo esperado",
	completed: "Completado",
	failed: "Falló",
};

/**
 * One activity row's resolved state. `interrupted` exists ONLY for the
 * terminal-less stream-death path — a run.done/run.failed terminal never
 * mints it (the card's stream-death pin).
 */
export type ActivityStatus = "running" | "ok" | "error" | "interrupted";

/** The floor of the truncated plain-text preview a tool row's output carries. */
export const MAX_OUTPUT_PREVIEW_CHARS = 300;

/**
 * One tool round, rendered as its own row. `input`/`output` are the
 * envelope's own compacted JSON one-liners — nothing is invented or fetched;
 * `output` (from `tool.end`) is truncated to `MAX_OUTPUT_PREVIEW_CHARS` and
 * null when the round carried none. The same row shape is synthesized from a
 * thread history's `toolCalls` read-back (the reopened-thread path), keyed by
 * the call's own id.
 */
export interface ToolActivityRow {
	kind: "tool";
	/** The `callId` of the round: envelope-guaranteed and unique per call — THE {#each} key. */
	key: string;
	name: string;
	emitter: string;
	status: ActivityStatus;
	/** `tool.start`'s `input` as the compacted JSON one-liner from the envelope; null when the round carried none. */
	input: string | null;
	/**
	 * The output preview: compacted (pretty-printed when the value is an
	 * object/array), truncated to `MAX_OUTPUT_PREVIEW_CHARS` either way; null
	 * when the round carried none.
	 */
	output: string | null;
	/** True when `output` is pretty-printed JSON (an object/array value) and renders in the `<pre>` block. */
	outputJson: boolean;
	/**
	 * The frame's arrival clock (epoch ms at the event's read) — the time
	 * deltas' data source (+Ns per row, total on group headers). Undefined on
	 * synthesized history rows: those arrived long ago and show none.
	 */
	at?: number;
}

/**
 * One subagent delegation row. The envelope carries only the name, and a run
 * may delegate to the same subagent repeatedly, so this row is keyed by a
 * CLIENT-MINTED monotonic arrival identity (the event's `seq` stays an
 * internal reconciliation fact — usable, never rendered).
 */
export interface SubagentActivityRow {
	kind: "subagent";
	/** The client-minted arrival counter value — THE {#each} key. */
	key: number;
	name: string;
	status: ActivityStatus;
	/** The frame's arrival clock (see ToolActivityRow.at). */
	at?: number;
}

/** One per-event activity row of the in-flight turn, in strict arrival order. */
export type ActivityRow = ToolActivityRow | SubagentActivityRow;

/** One render turn. No timestamps, no ids — the honest view of the thread. */
export interface ChatTurn {
	role: "user" | "ai";
	/**
	 * The turn's prose: silent until `run.done`'s `answer` lands (no delta
	 * frames exist in the envelope), then the full answer at once.
	 */
	content: string;
	/**
	 * The per-event activity rows of this turn, in arrival order (never
	 * regrouped). Separate from the prose on purpose: activity appends and
	 * status flips must not re-render (re-parse) the markdown answer. Rows
	 * persist across `run.done`/`run.failed` — the completed turn keeps its
	 * streamed activity; a re-selection re-derives the rows honestly from
	 * the read-back's `toolCalls` synthesis.
	 */
	activity: ActivityRow[];
	status: ChatTurnStatus;
	/** The run's terminal error — set by `run.failed` (or a rejected `sendPrompt`). */
	error?: string;
}

/** The readable face the views bind to. */
export interface ChatStateView {
	readonly sessions: SessionSummary[];
	readonly selectedId: string | null;
	readonly turns: ChatTurn[];
	readonly streaming: boolean;
	/**
	 * The boot-honesty line (phase-2 card): the layout's boot catch sets it
	 * when a first hydration fails OUTSIDE the auth dialog's ownership (the
	 * server-down case — a 401 already opened the dialog instead). Cleared on
	 * any successful refresh; re-settable by a failing rehydrate from the
	 * same layout catch. Writable by design: the layout is its composer.
	 */
	listError: string | null;
	/**
	 * The select/new-chat failure line (fix-slice-5 review amendment): THIS
	 * module's own catches in `select`/`startNewChat` set it with the server's
	 * message the moment it happens — surface first, always before anything
	 * else moves. A 401 is NOT double-surfaced: the dialog owns it (the same
	 * `dialogOwnsFailure()` predicate the boot catch reads). Cleared by the
	 * next successful select of a REAL thread or a successful
	 * `startNewChat`; the tolerant refresh a failed select runs NEVER clears
	 * it — it must not erase the story it currently holds. A drop to the init
	 * state (`select(null)`) also leaves it: the open-failure line is the
	 * last truth about the list until a real open lands or a new chat starts.
	 * Readonly: unlike `listError` (composed by the layout's catch), the
	 * surfacing lives entirely inside this module.
	 */
	readonly selectError: string | null;
	/**
	 * The status pill's state (run-visibility card): working while a run is
	 * streaming, reconnecting during the reconnect loop's attempts, slow while
	 * the run's state endpoint holds `slow` (or a run.slow frame was seen),
	 * completed/failed on the terminal, idle when nothing ran. Display
	 * strings: `RUN_STATUS_PILL_LABELS` above.
	 */
	readonly runStatus: RunStatusPill;
}

/** The actions the shell and the views call. */
export interface ChatStateActions {
	/** Lazily hydrate the session list — idempotent across mount effects. */
	ensureSessions(): Promise<void>;
	/** Re-fetch the session list now (the title moment of a run). */
	refreshSessions(): Promise<void>;
	/** Select a session (null = the init state); loads its thread read-back. */
	select(id: string | null): Promise<void>;
	/**
	 * Client-minted UUID → `createSession` → selected. Returns the new id —
	 * the id is only meaningful on SUCCESS: a failed create surfaces
	 * `selectError` and RETHROWS (never swallowed, never returned), the
	 * sidebar/`send` catches are the callers' own honesty paths.
	 */
	startNewChat(): Promise<string>;
	/** Send one prompt: auto-starts a session in the init state, plays the run stream. */
	send(prompt: string): Promise<void>;
}

export type ChatState = ChatStateView & ChatStateActions;

/** The reconnect loop's injectable pacing — the production constants below are the defaults. */
export interface ChatStateOptions {
	reconnect?: {
		/** The first wait before reattaching (ms). */
		firstMs?: number;
		/** The exponential cap (ms). */
		maxMs?: number;
		/** The attempt budget; 0 = a single shot (stream death is final). */
		attempts?: number;
	};
}

/**
 * The tool row's output preview. An object/array value renders pretty-printed
 * (`JSON.stringify(value, null, 2)`, flagged so the view can use the `<pre>`
 * block); anything else keeps the compacted JSON one-liner. Both spellings
 * are hard-truncated to `MAX_OUTPUT_PREVIEW_CHARS` (the cap keeps any
 * arbitrary payload shape trivial to render as text — deep structures are
 * never walked, only stringified).
 */
interface OutputPreview {
	text: string;
	json: boolean;
}

function outputPreview(output: unknown): OutputPreview {
	const json = typeof output === "object" && output !== null;
	const text = json ? JSON.stringify(output, null, 2) : JSON.stringify(output);
	const truncated = text.length <= MAX_OUTPUT_PREVIEW_CHARS ? text : `${text.slice(0, MAX_OUTPUT_PREVIEW_CHARS)}…`;
	return { text: truncated, json };
}

const userTurn = (content: string): ChatTurn => ({
	role: "user",
	content,
	activity: [],
	status: "complete",
});

/**
 * The reconnect loop's delay: the browser's OWN timer, not a node
 * `timers/promises` import — that module externalizes to an empty stub in the
 * production build, so the first backoff wait would throw in a real browser.
 */
function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

const streamingTurn = (): ChatTurn => ({
	role: "ai",
	content: "",
	activity: [],
	status: "streaming",
});

/** The ROOT envelope spelling the live path stamps on root tool rounds — the synthesized rows reuse it, so the grouping matches. */
const ROOT_EMITTER = "root";

/**
 * A history tool-result message's output preview: the content is a plain
 * string (capped server-side ~4000 chars) that typically carries compacted
 * JSON — pretty-printed through the SAME `outputPreview` the live path uses
 * whenever it parses to an object/array; non-JSON text stays as-is.
 */
function synthesizedOutput(content: string): OutputPreview {
	const trimmed = content.trim();
	if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (typeof parsed === "object" && parsed !== null) return outputPreview(parsed);
		} catch {
			// Not JSON after all — the plain-text spelling below is honest.
		}
	}
	const text = content.length <= MAX_OUTPUT_PREVIEW_CHARS ? content : `${content.slice(0, MAX_OUTPUT_PREVIEW_CHARS)}…`;
	return { text, json: false };
}

/**
 * The reopened-thread path: the history read-back's `ai` `toolCalls` entries
 * synthesize the SAME rows the live path produces — emitter `root` (all
 * read-back calls are root-level), paired by `toolCallId` with this
 * thread's `tool` messages for status and output; an UNPAIRED call renders
 * as plain used (`ok`, no output). Delegations ride as regular rows with
 * their args — subagent activity was never in the read-back, honestly.
 */
function synthesizeHistoryActivity(
	toolCalls: ThreadToolCall[],
	toolResults: Map<string, { status: "ok" | "error"; content: string }>,
): ToolActivityRow[] {
	return toolCalls.map((call) => {
		const result = toolResults.get(call.id);
		if (result === undefined) {
			// The unpaired call: result unknown, rendered as plain used.
			return {
				kind: "tool",
				key: call.id,
				name: call.name,
				emitter: ROOT_EMITTER,
				status: "ok",
				input: JSON.stringify(call.args),
				output: null,
				outputJson: false,
			};
		}
		const preview = synthesizedOutput(result.content);
		return {
			kind: "tool",
			key: call.id,
			name: call.name,
			emitter: ROOT_EMITTER,
			status: result.status,
			input: JSON.stringify(call.args),
			output: preview.text,
			outputJson: preview.json,
		};
	});
}

/**
 * One RunEvent applied to the in-flight turn. Tool rows correlate by the
 * envelope's `callId` (tool.end carries NO name); subagent rows take their
 * `{#each}` key from the caller's client-minted arrival counter — the
 * event's `seq` stays an internal fact, never rendered.
 */
function applyRunEvent(turn: ChatTurn, event: RunEvent, nextSubagentKey: () => number): void {
	switch (event.type) {
		case "run.start":
			// The rows list stays empty until a round speaks.
			break;
		case "tool.start":
			// One row per tool.start, status `running` until its `tool.end`
			// (correlated by `callId` — the envelope carries NO name on ends).
			// The input rides as the compacted JSON one-liner from the envelope
			// itself; nothing is invented or fetched.
			turn.activity.push({
				kind: "tool",
				key: event.callId,
				name: event.name,
				emitter: event.emitter,
				status: "running",
				input: event.input === undefined ? null : JSON.stringify(event.input),
				output: null,
				outputJson: false,
				at: Date.now(),
			});
			break;
		case "tool.end": {
			// Resolved IN PLACE by `callId` — no duplicate row, no name guessing.
			// The output rides as the truncated preview the activity surface
			// renders (pretty-printed for objects/arrays); nothing is invented
			// or fetched. The row's arrival clock moves to THIS frame's read —
			// the delta data is each row's latest observed frame.
			const row = turn.activity.find(
				(candidate): candidate is ToolActivityRow => candidate.kind === "tool" && candidate.key === event.callId,
			);
			if (row !== undefined) {
				row.status = event.status;
				row.at = Date.now();
				if (event.output === undefined) {
					row.output = null;
					row.outputJson = false;
				} else {
					const preview = outputPreview(event.output);
					row.output = preview.text;
					row.outputJson = preview.json;
				}
			}
			break;
		}
		case "subagent.start":
			// Rows are keyed by the client-minted arrival identity, NEVER by
			// name — repeat delegations to one subagent must not collide.
			turn.activity.push({
				kind: "subagent",
				key: nextSubagentKey(),
				name: event.name,
				status: "running",
				at: Date.now(),
			});
			break;
		case "subagent.end": {
			// FIFO over the unresolved same-name rows: the OLDEST running row of
			// this name resolves — interleaved dispatches stay unambiguous.
			const row = turn.activity.find(
				(candidate) => candidate.kind === "subagent" && candidate.name === event.name && candidate.status === "running",
			);
			if (row !== undefined) {
				row.status = event.status;
				row.at = Date.now();
			}
			break;
		}
		case "run.done":
			// The full answer in ONE frame — the only prose surface left. The
			// activity rows PERSIST in the completed turn — they arrived live;
			// only a re-selection drops them, honestly — the next history
			// read-back synthesizes the same rounds from `toolCalls`.
			turn.content = event.answer;
			turn.status = "complete";
			plotCache.prime(event.answer);
			break;
		case "run.failed":
			// A terminal resolves rows normally — every scripted round ended in
			// its own event before this; no row is minted `interrupted` here.
			turn.status = "failed";
			turn.error = event.error;
			break;
	}
}

/**
 * The give-up cleanup ONE shape every failed follow path shares (the
 * never-stuck-streaming pin): the turn takes the failed state with an honest
 * line, and every still-`running` activity row resolves to `interrupted` —
 * result unknown, never "falló la herramienta". The pill side stays the
 * caller's (a dead reconnect loop says `failed`; a select-side single shot
 * clears to `idle` — the follow never began).
 */
function abandonStreamingTurn(turn: ChatTurn, message: string): void {
	turn.status = "failed";
	turn.error = message;
	for (const row of turn.activity) {
		if (row.status === "running") {
			row.status = "interrupted";
		}
	}
}

/**
 * The factory the module map's unit tests build over a fresh mock, and the
 * views' singleton follows from.
 */
export function createChatState(data: AgentBIApi, authState: AuthState = auth, options: ChatStateOptions = {}): ChatState {
	const reconnect = {
		firstMs: options.reconnect?.firstMs ?? 200,
		maxMs: options.reconnect?.maxMs ?? 4_000,
		attempts: options.reconnect?.attempts ?? 15,
	};
	let sessions = $state<SessionSummary[]>([]);
	let selectedId = $state<string | null>(null);
	let turns = $state<ChatTurn[]>([]);
	let streaming = $state(false);
	/** The boot-honesty line the layout's catch composes; cleared by any successful refresh. */
	let listError = $state<string | null>(null);
	/**
	 * The select/new-chat failure line, owned by this module's own catches —
	 * written ONLY inside `select`/`startNewChat`, never by a caller.
	 */
	let selectError = $state<string | null>(null);
	/** The status pill's rune — see `RunStatusPill` above. */
	let runStatus = $state<RunStatusPill>("idle");
	let hydrated = false;
	/** Selection races: only the latest `getThread` lands into `turns`. */
	let selectionSeq = 0;
	/**
	 * The client-minted monotonic arrival counter subagent rows key on. One
	 * run streams at a time (`streaming` guard), so one factory-wide counter
	 * is strictly monotonic across the run's arrival order.
	 */
	let arrivalCounter = 0;

	// ---------------------------------------------------------------- reconnect tunables.
	// Backoff (exponential, capped) between reconnect attempts; the cap keeps
	// a wedged-but-alive server reachable, and the run keeps executing
	// server-side no matter what this loop does. Overrides ride the factory's
	// `options.reconnect` (the suites dial them way down).
	const RECONNECT_BACKOFF_FIRST_MS = reconnect.firstMs;
	const RECONNECT_BACKOFF_MAX_MS = reconnect.maxMs;
	const RECONNECT_MAX_ATTEMPTS = reconnect.attempts;

	/**
	 * The run this state currently follows (or null): its events' `runId` and
	 * the last seq consumed — the REATTACH cursor pair, and the pill's remote
	 * half.
	 */
	let followedRun: { runId: string; lastSeen: number } | null = null;

	async function ensureSessions(): Promise<void> {
		if (!hydrated) {
			await refreshSessions();
			hydrated = true;
		}
	}

	async function refreshSessions(): Promise<void> {
		sessions = await data.listSessions();
		// A successful refresh is the truth: any stale boot failure line goes.
		listError = null;
	}

	async function select(id: string | null): Promise<void> {
		if (id === selectedId) return;
		selectedId = id;
		turns = [];
		if (id === null) return;
		const seq = ++selectionSeq;
		try {
			const history = await data.getThread(id);
			if (seq !== selectionSeq) return; // a later selection won the race
			// The pairing source: every `tool` result message of the read-back,
			// keyed by `toolCallId` for the synthesized activity rows.
			const toolResults = new Map<string, { status: "ok" | "error"; content: string }>();
			for (const message of history) {
				if (message.role === "tool" && message.toolCallId !== undefined) {
					toolResults.set(message.toolCallId, { status: message.status ?? "ok", content: message.content });
				}
			}
			// Prose turns with their synthesized root activity; `tool` messages
			// are RESULT rows only — consumed by the pairing above, never a
			// render turn of their own.
			turns = [];
			for (const message of history) {
				if (message.role === "tool") continue;
				turns.push({
					role: message.role,
					content: message.content,
					activity:
						message.role === "ai" && message.toolCalls !== undefined
							? synthesizeHistoryActivity(message.toolCalls, toolResults)
							: [],
					status: "complete",
				});
			}
			for (const turn of turns) {
				plotCache.prime(turn.content);
			}
			// The next successful select is the truth: the stale open-failure
			// line goes the moment the read-back actually lands.
			selectError = null;
			// A pending pill from a previously followed run must not leak into a
			// fresh selection; the state consult below reinstates it when the
			// run still executes (and `streaming` runs are self-governed).
			if (!streaming) {
				runStatus = "idle";
				followedRun = null;
			}
			// The run-visibility card's select scenario: after a real read-back,
			// consult the state endpoint and reattach when a run is executing —
			// the reload path, needing no dying stream. A follow failure is
			// tolerance, never a second surface (the read-back already landed).
			void followAfterSelect(id).catch(() => {});
		} catch (error) {
			// The state-owned select surface (fix-slice-5 review amendment).
			// A superseded attempt stays silent — the newer selection's own
			// catch already governs the surface.
			if (seq !== selectionSeq) return;
			const owns = authState.dialogOwnsFailure(); // read BEFORE anything moves
			if (!owns) {
				// (a) surface FIRST, with the server's own message — before
				// anything else in the failure path happens.
				selectError = error instanceof Error ? error.message : String(error);
			}
			// (b) a highlighted row never survives its own failure — and a 401
			// drops it too: the dialog just took over the story.
			selectedId = null;
			// (c) THEN the list refresh, failure-tolerant: `refreshSessions`
			// has no internal catch, so an untolerated rejection would reject
			// `select()` itself straight into the void sidebar site (both
			// `getThread` AND `listSessions` fail when the server is down).
			// Its failure must not escape and needs NO second surface:
			// `selectError` already holds the first failure at this moment —
			// which is also why its SUCCESS must not clear that line.
			void refreshSessions().catch(() => {});
		}
	}

	async function startNewChat(): Promise<string> {
		const id = crypto.randomUUID();
		try {
			const created = await data.createSession(id);
			sessions = [created, ...sessions]; // newest first, like the list
		} catch (error) {
			// Surface + RETHROW (fix-slice-5 review amendment): the id is only
			// meaningful on success — never swallowed, never returned. The
			// 401 case is the dialog's (same `dialogOwnsFailure` family as
			// `select`); the rethrow still travels: the sidebar's enumerated
			// `void startNewChat().catch(() => {})` keeps its void site clean,
			// and `send`'s catch takes the no-turn branch to the composer.
			if (!authState.dialogOwnsFailure()) {
				selectError = error instanceof Error ? error.message : String(error);
			}
			throw error;
		}
		await select(id);
		return id;
	}

	/**
	 * The seam's state read, DEMOTED: every reconnect-loop consultation wants
	 * `undefined` on any failure (404, transport, or a stream-less fake that
	 * never implemented the face) — the loop's behavior decides, the message
	 * never surfaces twice.
	 */
	async function consultRunState(id: string): Promise<RunState | undefined> {
		try {
			return await (data.runState as ((id: string) => Promise<RunState>) | undefined)?.(id);
		} catch {
			return undefined;
		}
	}

	/** Reattach-read DEMOTED (undefined → try again next loop round). */
	async function consultRunEvents(id: string, runId: string, since: number): Promise<AsyncIterable<RunEvent> | undefined> {
		try {
			return await (data.runEvents as ((id: string, runId: string, since: number) => Promise<AsyncIterable<RunEvent>>) | undefined)?.(
				id,
				runId,
				since,
			);
		} catch {
			return undefined;
		}
	}

	/**
	 * One run-event applied to the FOLLOWED run's cursor state — seq gap
	 * handling (never "death", the card's pin), the pill's slow/resume lanes,
	 * then the row-terminal application. Returns true when the event was a
	 * terminal (the consumer loop then stops reattaching).
	 */
	async function trackRunEvent(id: string, turn: ChatTurn, event: RunEvent): Promise<boolean> {
		const followed = followedRun;
		// A run id switch mid-follow is structurally impossible while the 409
		// guard enforces one active run per session — but the state layer
		// simply re-follows the newest identity when one appears.
		if (followed === null || followed.runId !== event.runId) {
			followedRun = { runId: event.runId, lastSeen: 0 };
		}
		if (followedRun !== null) {
			if (event.seq > followedRun.lastSeen + 1 && followedRun.lastSeen > 0) {
				// GAP (a ring's drop-oldest overwrite, or a missed reconnect
				// window): resync through the state endpoint — it confirms the run
				// is still alive and states its authoritative lastSeq, but the
				// ONLY unrecoverable range is what the ring dropped,
				// [lastSeen+1 .. event.seq-1]. The cursor therefore lands at
				// event.seq-1 (skipping ONLY that dropped range): everything from
				// the gap frame on — live continuation or a later reattach's
				// replay tail [event.seq .. lastSeq] — is still consumable, and
				// inflating lastSeen to state.lastSeq-1 would UNDER-CONSUME the
				// recoverable tail the opposite way. Tolerated consult failures
				// just mean the frame itself governs.
				await consultRunState(id);
				followedRun.lastSeen = event.seq - 1;
			}
			if (event.seq <= (followedRun?.lastSeen ?? 0)) {
				// A duplicate (replay/lap overlap) is already applied — skipped,
				// never double-rendered.
				return false;
			}
			followedRun.lastSeen = event.seq;
		}
		// The watchdog lanes' pill sides — non-terminal, no activity rows.
		if (event.type === "run.slow") {
			runStatus = "slow";
			return false;
		}
		if (event.type === "run.resumed") {
			runStatus = "working";
			return false;
		}
		applyRunEvent(turn, event, () => ++arrivalCounter);
		if (event.type === "run.done") {
			runStatus = "completed";
			return true;
		}
		if (event.type === "run.failed") {
			runStatus = "failed";
			return true;
		}
		return false;
	}

	/**
	 * Follow ONE run to its terminal from one initial stream, with the
	 * reconnect loop: any stream death (EOF-without-terminal throws, the
	 * heartbeat clock rejects, transport drops) → consult the state endpoint,
	 * fail over to its terminal answer when the run already ended, reattach
	 * with backoff otherwise. Never aborts the run; never wedges.
	 */
	async function followRun(
		id: string,
		turn: ChatTurn,
		stream: AsyncIterable<RunEvent> | undefined,
		/** The death already suffered BEFORE the loop (a dying POST promises no stream). */
		death: unknown = undefined,
	): Promise<void> {
		let backoff = RECONNECT_BACKOFF_FIRST_MS;
		for (let attempt = 0; attempt <= RECONNECT_MAX_ATTEMPTS; attempt += 1) {
			let sawTerminal = false;
			try {
				// stream === undefined → the POST itself died in transport: no
				// events were seen, the state consult below governs this round.
				for await (const event of stream ?? []) {
					sawTerminal = await trackRunEvent(id, turn, event);
					if (sawTerminal) {
						break;
					}
				}
			} catch (error) {
				death = error;
			}

			if (sawTerminal) {
				return;
			}
			if (!turns.includes(turn)) {
				// The turn was superseded by a newer selection/send — the
				// followed run's outcome no longer renders here.
				runStatus = "idle";
				return;
			}
			runStatus = "reconnecting";
			const state = await consultRunState(id);
			if (state !== undefined) {
				if (state.status === "done") {
					// The durable-truth failsafe: the answer lives in the
					// checkpointer-backed thread, so the read-back finalizes the turn.
					await refreshTurnFromHistory(id, turn);
					runStatus = "completed";
					return;
				}
				if (state.status === "failed") {
					turn.status = "failed";
					turn.error = state.error ?? "El run terminó en error.";
					runStatus = "failed";
					return;
				}
				// running | slow: reattach from the last consumed seq (a fresh
				// cursor when this follow never saw an event — the replay fills it).
				const next = await consultRunEvents(id, state.runId, followedRun?.lastSeen ?? 0);
				if (next !== undefined) {
					stream = next;
					continue;
				}
				// Reattach refused (a 409 mismatch against a newer run, the
				// record pruned) — retry the state consult next round.
			}
			if (death !== undefined && attempt === RECONNECT_MAX_ATTEMPTS) {
				// Gave up for real: the honest interrupted state, the old pin —
				// and the death's OWN message when there was one.
			// Gave up for real: the honest interrupted state, the old pin —
			// and the death's OWN message when there was one.
			abandonStreamingTurn(
				turn,
				death instanceof Error && death.message.length > 0
					? death.message
					: "El flujo se cortó y el navegador no logró reconectar.",
			);
			runStatus = "failed";
			return;
			}
			await sleep(Math.min(backoff, RECONNECT_BACKOFF_MAX_MS));
			backoff *= 2;
		}
	}

	/** A run-final turn refresh: the read-back's LAST ai turn carries the answer. */
	async function refreshTurnFromHistory(id: string, turn: ChatTurn): Promise<void> {
		const history = await data.getThread(id);
		if (!turns.includes(turn)) {
			return;
		}
		const lastAi = [...history].reverse().find((message) => message.role === "ai");
		if (lastAi !== undefined) {
			turn.content = lastAi.content;
			turn.status = "complete";
			plotCache.prime(lastAi.content);
		}
	}

	/**
	 * SELECT-side reattach (the reload path's scenario): consult the state
	 * endpoint after a thread's read-back, and when a run is executing
	 * (`running`|`slow`) follow it — replaying the buffered tail from the
	 * BEGINNING (the streaming turn re-derives the whole run's activity).
	 */
	async function followAfterSelect(id: string): Promise<void> {
		const state = await consultRunState(id);
		if (state === undefined || streaming) {
			return;
		}
		if (state.status !== "running" && state.status !== "slow") {
			return;
		}
		if (followedRun?.runId === state.runId) {
			// Already following this very run (e.g. the select race with an
			// in-flight send): one follower governs the pill and the rows.
			return;
		}
		streaming = true;
		runStatus = state.status === "running" ? "working" : "slow";
		turns = [...turns, streamingTurn()];
		const turn = turns[turns.length - 1] as ChatTurn;
		try {
			const stream = await consultRunEvents(id, state.runId, 0);
			if (stream === undefined) {
				// The reattach face never answered: the minted turn does not stay
				// stuck at `streaming` — the shared give-up cleanup resolves its
				// rows and the pill clears (the follow never began, so `idle`).
				abandonStreamingTurn(turn, "La reconexión al run vivo no pudo establecerse.");
				runStatus = "idle";
				return;
			}
			await followRun(id, turn, stream);
		} finally {
			streaming = false;
		}
	}

	async function send(prompt: string): Promise<void> {
		const trimmed = prompt.trim();
		if (trimmed.length === 0 || streaming) return;
		streaming = true;
		let turn: ChatTurn | null = null;
		try {
			const id = selectedId ?? (await startNewChat());
			const preSendLength = turns.length;
			turns.push(userTurn(trimmed));
			turns.push(streamingTurn());
			// The LIVE reference — re-read through the rune proxy after the push:
			// mutating a pre-push raw object would bypass the reactive copy.
			turn = turns[turns.length - 1] ?? null;
			runStatus = "working";
			// The title side effect happened BEFORE the stream starts
			// (runs.ts:151-158): the row is titled by the time this resolves, so
			// the re-fetch from here on carries it — exactly the card scenario.
			let stream: AsyncIterable<RunEvent> | undefined;
			/** The transport death already suffered at POST time, if any. */
			let postDeath: unknown = undefined;
			try {
				stream = await data.sendPrompt(id, trimmed);
			} catch (error) {
				if (isHttpFailure(error) && error.status === 409) {
					// The ACTIVE-run guard: "reattach instead" — this prompt never
					// started (another connection's run owns the session), so the
					// turns the send minted are dropped and the live run is followed.
					turns = turns.slice(0, preSendLength);
					const state = await data.runState(id);
					runStatus = state.status === "running" ? "working" : "slow";
					turns = [...turns, streamingTurn()];
					turn = turns[turns.length - 1] ?? null;
					stream = await data.runEvents(id, state.runId, 0);
				} else {
					// A transport death at POST time is still stream death: the run
					// keeps executing server-side (the card's pin), so the minted
					// turns stay and the reconnect loop's failsafe governs — the
					// durable read-back when the run already ended, a reattach when
					// it still runs.
					postDeath = error;
					stream = undefined;
				}
			}
			await refreshSessions();
			if (turn !== null) {
				await followRun(id, turn, stream, postDeath);
			}
		} catch (error) {
			// A send failure is a VISIBLE failed turn, never a silent toast: the
			// in-flight AI turn takes the error state. (`run.failed` already
			// finalized its own turn inside `applyRunEvent`; this branch is only
			// a thrown `sendPrompt`/stream.)
			if (turn !== null && turn.status === "streaming") {
				// Stream death, pinned honesty: the shared cleanup resolves every
				// still-running row (tools AND subagents) to the result-unknown
				// presentation (the view's copy says the stream ended, never
				// "falló la herramienta").
				abandonStreamingTurn(turn, error instanceof Error ? error.message : String(error));
				runStatus = "failed";
			} else {
				throw error;
			}
		} finally {
			streaming = false;
		}
	}

	return {
		get sessions() {
			return sessions;
		},
		get selectedId() {
			return selectedId;
		},
		get turns() {
			return turns;
		},
		get streaming() {
			return streaming;
		},
		get listError() {
			return listError;
		},
		set listError(value: string | null) {
			listError = value;
		},
		get selectError() {
			return selectError;
		},
		get runStatus() {
			return runStatus;
		},
		ensureSessions,
		refreshSessions,
		select,
		startNewChat,
		send,
	};
}

/** The ONE instance the shell and the views compose through. */
export const chat = createChatState(api, auth);
