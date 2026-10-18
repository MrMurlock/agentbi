/**
 * The per-process run registry (run-visibility card, slice 1): the fan-out
 * hub that decouples a run's visibility from its SSE consumer.
 *
 * Responsibilities, exactly the module map's:
 * - ONE run in flight per session: keyed by sessionId, `start` is the
 *   ATOMIC active-run claim — it REJECTS (typed `RunAlreadyActiveError`, the
 *   409 face) on an unsettled record, so near-simultaneous POSTs cannot both
 *   pass, and the record replacement (supersede) is only reachable for
 *   terminal runs; it is a registry invariant, not a UX courtesy.
 * - Per-record bounded ring buffer of SERIALIZED frames, drop-OLDEST with a
 *   monotonic `seq` advance — a consumer resumable through the gap stays
 *   honest (the frontend resyncs via the state endpoint).
 * - `seq` stamping AT ENQUEUE: the producer yields identity-less
 *   `RunEventDraft`s; this module stamps `runId` + `threadId` + `seq` —
 *   the ONE stamper in the whole pipeline (run-stream holds no counter).
 * - ONE eager driver promise over the producer generator, started at
 *   `start`, iterated and never awaited: `runEventStream`'s catch lanes
 *   make rejection structurally impossible (the registry suite asserts it
 *   with a real broken-agent run rather than guard code); its COMPLETION
 *   is what this module observes for terminal bookkeeping: status
 *   done/failed, `lastError`, and `touch(sessionId, answer)` ONCE on
 *   `run.done` — zero consumers included.
 * - Attach/reattach: a consumer subscribes BEFORE the driver starts (the
 *   POST route's primary attachment is minted by `start` itself), replays
 *   the buffered tail with `seq > since`, then continues LIVE. A consumer
 *   that detaches (client drop) releases only its own queue — the run, the
 *   buffer and the other consumers are untouched.
 * - Heartbeat-agnostic: this module never touches a stream. Heartbeats are
 *   the route's per-consumer pump's knowledge (`routes/runs.ts`).
 * - Terminal records TTL-pruned (default 1 h) on this module's own timer
 *   — cleared by `stop()` in serve.ts's graceful-stop path.
 *
 * In-memory, single process, no persistence — the card's accepted loss: a
 * restart loses every record and both the reattach and the state endpoints
 * answer 404 for in-flight runs.
 */

import type { RunEvent, RunEventDraft } from "../agents/run-events";
import type { RunProgressHook } from "../agents/run-stream";

/** How the driver touches the session's row on `run.done` (session-store). */
export type RunTouch = (sessionId: string, answer: string) => Promise<void>;

/**
 * How the registry obtains a run's drafts. Narrow, structural, and ENTIRELY
 * local — it does not import the app's `RunStream` (that would be a cycle);
 * `routes/app.ts` binds the runtime's narrowed stream face into this shape.
 */
export interface RunEventProduce {
	(threadId: string, prompt: string, onProgress: RunProgressHook): AsyncIterable<RunEventDraft>;
}

/** The observable per-run status: `slow` is NON-terminal (the watchdog's). */
export type RunStatus = "running" | "slow" | "done" | "failed";

/** The public record face the state route attaches to. */
export interface RunStateSnapshot {
	status: RunStatus;
	runId: string;
	threadId: string;
	/** Epoch ms of the record's creation. */
	startedAt: number;
	/** Epoch ms of the last progress arrival — a chunk, a frame, or the terminal. */
	lastProgressAt: number;
	/** The last seq the run's enqueue stamped (the resync cursor's authority). */
	lastSeq: number;
	error?: string;
}

/** One buffered frame: seq + type + the serialized envelope (the SSE `data` line). */
export interface RunBufferEntry {
	seq: number;
	type: string;
	serialized: string;
}

interface RecordShard extends RunStateSnapshot {
	/** The session key the map, the state route and the touch read. */
	sessionId: string;
	/** The bounded ring of serialized frames — the replay source. */
	buffer: RunBufferEntry[];
	/** The attached consumer queues; a push is O(consumers), never blocking. */
	consumers: Set<ConsumerChannel>;
	/** Terminal reached; touch fired; TTL pruning may claim the record. */
	settled: boolean;
	/** Epoch ms of settle — the prune clock's opener; undefined while running. */
	endedAt?: number;
}

/** The reattach miss: this registry never heard of the session's run (404 in route terms). */
export class RunRegistryMissError extends Error {
	constructor(sessionId: string) {
		super(`No run record for session '${sessionId}'.`);
		this.name = "RunRegistryMissError";
	}
}

/** The cursor mismatch: another run owns the requested runId (409 in route terms). */
export class RunCursorMismatchError extends Error {
	constructor(runId: string, actual: string) {
		super(`Run id '${runId}' does not match this session's run '${actual}'.`);
		this.name = "RunCursorMismatchError";
	}
}

/**
 * The active-run claim refusal: the session already carries an UNSETTLED run
 * (409 in route terms, with the active runId in the body). `start` enforces
 * the one-active-run invariant ATOMICALLY — the route's pre-check alone is
 * check-then-act across the awaited titling, and two near-simultaneous POSTs
 * would both start a graph run with it. The registry's synchronous claim has
 * no await between the check and the set.
 */
export class RunAlreadyActiveError extends Error {
	/** The runId of the record that was already executing — the reattach cursor source. */
	readonly runId: string;
	constructor(sessionId: string, activeRunId: string) {
		super(`Session '${sessionId}' already has a run executing.`);
		this.name = "RunAlreadyActiveError";
		this.runId = activeRunId;
	}
}

/**
 * One consumer's queue: unbounded in memory (bounded by the run's own frame
 * count), backed by wake callbacks so a `next()` awaits real arrival. Written
 * by the enqueue path only; the owning pump's abort detaches it.
 */
interface ConsumerChannel {
	push(event: RunEvent): void;
	/** Resolve every pending waiter (they re-check the queue and settled state). */
	wake(): void;
	/** Detach this consumer from its record synchronously. */
	detach(): void;
	readonly events: AsyncGenerator<RunEvent, void, unknown>;
}

function createChannel(record: RecordShard): ConsumerChannel {
	const queue: RunEvent[] = [];
	// Wake callbacks: every waiter of an empty queue; `end` wakes them all so
	// a detached channel's pending next() settles honestly (the pump's
	// for-await sees a closed iterator and stops; nothing wedges).
	type Wake = { resolve: () => void };
	let wakes: Wake[] = [];
	// A rejected wake — never used on the happy path; `detach` resolves via
	// wake and the loop's detached/settled checks end the stream.
	let detached = false;
	// The self-detach the generator's finally calls — assigned once the
	// channel object exists (the generator body runs later).
	let detachSelf: () => void = () => undefined;
	const flush = (): void => {
		for (const wake of wakes.splice(0, wakes.length)) {
			wake.resolve();
		}
	};
	const events: AsyncGenerator<RunEvent, void, unknown> = (async function* () {
		try {
			while (true) {
				const event = queue.shift();
				if (event !== undefined) {
					yield event;
					continue;
				}
				// A detached consumer's stream is over: its next() settles
				// immediately, so a pump's queued `return()` (the for-await's
				// break) never hangs behind an empty queue — the wedge pin.
				if (record.settled || detached) {
					return;
				}
				await new Promise<void>((resolve) => {
					wakes.push({ resolve });
				});
			}
		} finally {
			detachSelf();
		}
	})();
	const channel: ConsumerChannel = {
		events,
		push(event): void {
			queue.push(event);
			flush();
		},
		wake(): void {
			flush();
		},
		detach(): void {
			detached = true;
			detachSelf();
		},
	};
	detachSelf = (): void => {
		record.consumers.delete(channel);
		channel.wake();
	};
	return channel;
}

export interface RunRegistryOptions {
	produce: RunEventProduce;
	touch: RunTouch;
	/** The ring's serialized-frame cap; overflow drops the OLDEST, seq keeps advancing. */
	ringCap?: number;
	/** Terminal records' survival window; default 1 h. */
	ttlMs?: number;
	/** The prune timer's cadence; default 60 s, unref'd (it must not hold a test open). */
	pruneIntervalMs?: number;
	/** Injectable clock for the suites. */
	now?: () => number;
}

/** What `start` / `reattach` hand the route pump: replay tail + live continuation. */
export interface RunAttachment {
	replay: RunBufferEntry[];
	live: AsyncIterable<RunEvent>;
	/**
	 * End this consumer only: a client drop's break lands as the pump's
	 * `return()`, and without this the pending empty-queue wait would hold
	 * the break behind the run's next frame. Detaches the channel, wakes the
	 * waiter, touches neither the run nor the buffer. The registry's
	 * attachments always carry it; a plain `{replay, live}` suite fake may
	 * omit it.
	 */
	detach?(): void;
}

export interface RunRegistry {
	/** Begin + attach + launch: the POST route's whole deal in one call. */
	/**
	 * Begin ONE run on the session's thread: the ATOMIC active-run claim —
	 * rejects with `RunAlreadyActiveError` (the 409 face, the active runId
	 * inside) when an unsettled record already exists for the session, so
	 * near-simultaneous calls cannot both start a graph run.
	 */
	start(sessionId: string, prompt: string): RunAttachment;
	/** The per-session live record; undefined = no run exists. */
	lookup(sessionId: string): RunStateSnapshot | undefined;
	/**
	 * Reattach with a runId guard: unknown session-run → `RunRegistryMissError`
	 * (the route answers 404), a runId that is not the record's →
	 * `RunCursorMismatchError` (409). The returned attachment subscribed the
	 * consumer SYNCHRONOUSLY — not one enqueued frame can slip between replay
	 * and live.
	 */
	reattach(sessionId: string, runId: string, since: number): RunAttachment;
	/** The watchdog's scan inputs: every UNSETTLED record (running or slow). */
	activeRecords(): RunStateSnapshot[];
	/** The watchdog's lanes: non-terminal slow/resume transitions + notice frames. */
	markSlow(record: RunStateSnapshot): void;
	resume(record: RunStateSnapshot): void;
	/** Drop the prune timer (graceful stop); in-flight drivers keep running. */
	stop(): void;
}

export function createRunRegistry(options: RunRegistryOptions): RunRegistry {
	const ringCap = options.ringCap ?? 1000;
	const ttlMs = options.ttlMs ?? 3_600_000;
	const pruneIntervalMs = options.pruneIntervalMs ?? 60_000;
	const now = options.now ?? (() => Date.now());
	const bySession = new Map<string, RecordShard>();

	function asShard(record: RunStateSnapshot): RecordShard {
		return record as RecordShard;
	}

	function enqueue(record: RecordShard, draft: RunEventDraft, bumpProgress: boolean): RunEvent {
		const seq = record.lastSeq + 1;
		const event = { ...draft, runId: record.runId, threadId: record.threadId, seq } as RunEvent;
		// The ring holds the SERIALIZED frame: replay writes it verbatim.
		record.buffer.push({ seq, type: event.type, serialized: JSON.stringify(event) });
		while (record.buffer.length > ringCap) {
			record.buffer.shift(); // drop-OLDEST; seq keeps advancing → a resumable gap
		}
		record.lastSeq = seq;
		if (bumpProgress) {
			record.lastProgressAt = now();
		}
		for (const consumer of record.consumers) {
			consumer.push(event);
		}
		return event;
	}

	async function drive(
		record: RecordShard,
		producer: AsyncIterable<RunEventDraft>,
	): Promise<void> {
		let answer: string | undefined;
		let failure: string | undefined;
		// runEventStream's lanes make every promise below settle normally; a
		// rejection here is structurally impossible and asserted by the
		// registry suite (a real broken-open agent run reaches its failed
		// terminal and the process never sees an unhandled rejection).
		for await (const draft of producer) {
			if (draft.type === "run.done") {
				answer = draft.answer;
			} else if (draft.type === "run.failed") {
				failure = draft.error;
			}
			enqueue(record, draft, true);
		}
		record.settled = true;
		record.endedAt = now();
		// The settle itself is a wake: a consumer pending at an empty queue
		// re-checks the settled flag and closes its own iterator honestly.
		for (const consumer of record.consumers) {
			consumer.wake();
		}
		if (failure !== undefined) {
			record.status = "failed";
			record.error = failure;
		} else {
			record.status = "done";
			if (answer !== undefined) {
				// The terminal bookkeeping's touch — the answer's row write moved
				// here FROM the route pump (card: exactly once, on run.done,
				// zero consumers included). A touch failure never fails the
				// record: the checkpointer still holds the run. Log-free, the
				// same swallow the pump used to own.
				try {
					await options.touch(record.sessionId, answer);
				} catch {
					// log-free by constraint.
				}
			}
		}
	}

	function attachRecord(record: RecordShard, since: number): RunAttachment {
		// Subscribe BEFORE the replay snapshot so a frame enqueued mid-attach
		// is never lost — and capture the snapshot BEFORE the subscription's
		// queue could double-deliver the same frame (both steps are
		// synchronous: between them no other frame can interleave).
		const channel = createChannel(record);
		record.consumers.add(channel);
		const replay = record.buffer.filter((entry) => entry.seq > since).map((entry) => ({ ...entry }));
		return { replay, live: channel.events, detach: (): void => channel.detach() };
	}

	let pruneTimer: ReturnType<typeof setInterval> | undefined;
	function ensurePruneTimer(): void {
		if (pruneTimer === undefined) {
			pruneTimer = setInterval(() => {
				const at = now();
				for (const [sessionId, record] of bySession) {
					if (record.settled && record.endedAt !== undefined && at - record.endedAt > ttlMs) {
						bySession.delete(sessionId);
					}
				}
			}, pruneIntervalMs);
			// A never-cleared 1 h sweep must not hold a shorter-lived process
			// (the offline suites) open past its exit.
			pruneTimer.unref?.();
		}
	}

	const registry: RunRegistry = {
		start(sessionId: string, prompt: string): RunAttachment {
			// The ATOMIC claim (one-active-run per session): checked and taken
			// with no await between them, so two near-simultaneous `start` calls
			// cannot both pass — the loser rejects typed. The supersede (the
			//PTS replacement below) is therefore reachable only after a terminal
			// record: an unsettled record's own driver settles against ITS
			// shard, so the once-per-run touch is never lost to a replaced
			// record.
			const existing = bySession.get(sessionId);
			if (existing !== undefined && !existing.settled) {
				throw new RunAlreadyActiveError(sessionId, existing.runId);
			}
			const runId = crypto.randomUUID();
			const at = now();
			const record: RecordShard = {
				sessionId,
				runId,
				threadId: sessionId, // the session's own thread id — the route's thread
				status: "running",
				startedAt: at,
				lastProgressAt: at,
				lastSeq: 0,
				buffer: [],
				consumers: new Set(),
				settled: false,
			};
			// Supersede: only the LATEST record per session survives. The atomic
			// claim above (reject on an unsettled record) makes this reachable
			// only after a terminal record — an old superseded record's own
			// driver still settles against ITS shard (the touch is once per run,
			// not once per session).
			bySession.set(sessionId, record);
			const attachment = attachRecord(record, 0);
			const hook: RunProgressHook = {
				touch: () => {
					// Per observed chunk + per frame the producer yields — the two
					// bump moments the run-visibility card names. Enqueue bumps the
					// same field on its own side; a doubled bump is still one truth.
					record.lastProgressAt = now();
				},
			};
			const producer = options.produce(record.threadId, prompt, hook);
			void drive(record, producer); // never awaited; see drive's header about rejection
			ensurePruneTimer();
			return attachment;
		},

		lookup(sessionId: string): RunStateSnapshot | undefined {
			// The live shard IS the snapshot (RecordShard structurally extends
			// RunStateSnapshot): the watchdog mutates through the same object.
			return bySession.get(sessionId);
		},

		reattach(sessionId: string, runId: string, since: number): RunAttachment {
			const record = bySession.get(sessionId);
			if (record === undefined) {
				throw new RunRegistryMissError(sessionId);
			}
			if (record.runId !== runId) {
				throw new RunCursorMismatchError(runId, record.runId);
			}
			return attachRecord(record, since);
		},

		activeRecords(): RunStateSnapshot[] {
			// Unsettled shards, LIVE references — the watchdog's transitions must
			// land on the real record, never a copy.
			return [...bySession.values()].filter((record) => !record.settled);
		},

		markSlow(record: RunStateSnapshot): void {
			const shard = asShard(record);
			if (shard.settled || shard.status !== "running") {
				return;
			}
			shard.status = "slow";
			// The notice rides the SAME enqueue (one stamper) — but it is NOT
			// progress: a bump here would end-run the watchdog itself, flipping
			// the stall fresh with every scan.
			enqueue(shard, { type: "run.slow" }, false);
			console.error(
				`[run-slow] run ${shard.runId} (session ${shard.sessionId}) has made no progress — ` +
					"notice delivered to consumers; the run keeps executing (non-terminal).",
			);
		},

		resume(record: RunStateSnapshot): void {
			const shard = asShard(record);
			if (shard.status !== "slow") {
				return;
			}
			shard.status = "running";
			enqueue(shard, { type: "run.resumed" }, false);
		},

		stop(): void {
			if (pruneTimer !== undefined) {
				clearInterval(pruneTimer);
				pruneTimer = undefined;
			}
		},
	};
	return registry;
}
