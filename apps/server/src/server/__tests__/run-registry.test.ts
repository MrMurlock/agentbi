/**
 * The run registry, offline: the fan-out hub's own contracts at the module
 * seam — stamp-at-enqueue, drop-oldest-with-gap, replay/reattach cursors,
 * the eager driver's terminal bookkeeping (touch exactly once on run.done,
 * zero consumers included), and the rejection-freedom assertion the card
 * demands (a REAL `runEventStream` over a broken-open agent reaches its
 * failed terminal with no unhandled process rejection). Route-level 409
 * lives in `runs.test.ts`; the slow/resume lanes live in `run-watchdog.test.ts`.
 */

import { describe, expect, jest, test } from "bun:test";
import type { DeepAgent } from "deepagents";
import type { RunEvent, RunEventDraft } from "../../agents/run-events";
import { runEventStream } from "../../agents/run-stream";
import { createRunRegistry, RunCursorMismatchError, RunRegistryMissError, type RunRegistryOptions } from "../run-registry";

/** One scripted run: decorated legs → drafts (identity-less, registry-stamped at enqueue). */
function drafts(plan: [string, Record<string, unknown>][]): AsyncIterable<RunEventDraft> {
	return (async function* () {
		for (const [type, rest] of plan) {
			yield { type, ...rest } as RunEventDraft;
		}
	})();
}

/** A registry harness: a touch log, and a FIFO of scripted series the produce face replays per `start`. */
function harness(opts?: Partial<RunRegistryOptions>): {
	registry: ReturnType<typeof createRunRegistry>;
	touches: { sessionId: string; answer: string }[];
	play: (plan: [string, Record<string, unknown>][]) => void;
} {
	const touches: { sessionId: string; answer: string }[] = [];
	const queued: AsyncIterable<RunEventDraft>[] = [];
	const registry = createRunRegistry({
		produce: (): AsyncIterable<RunEventDraft> => {
			const played = queued.shift();
			if (played === undefined) {
				throw new Error("test harness: no scripted series to play for this run");
			}
			return played;
		},
		touch: async (sessionId: string, answer: string): Promise<void> => {
			touches.push({ sessionId, answer });
		},
		now: () => Date.now(),
		ringCap: 1000,
		...opts,
	});
	return { registry, touches, play: (plan) => queued.push(drafts(plan)) };
}

/** Drain an attachment to its terminal, collecting the stamped envelopes. */
async function drain(attachment: { live: AsyncIterable<RunEvent> }): Promise<RunEvent[]> {
	const events: RunEvent[] = [];
	for await (const event of attachment.live) {
		events.push(event);
		if (event.type === "run.done" || event.type === "run.failed") {
			break;
		}
	}
	return events;
}

describe("run registry — stamp at enqueue (the ONE stamper)", () => {
	test("drafts are stamped runId/threadId/seq at enqueue; the state snapshot tracks lastSeq and the terminal", async () => {
		const { registry, play } = harness();
		play([
			["run.start", {}],
			["tool.start", { callId: "c1", name: "list_kpis", emitter: "root" }],
			["run.done", { answer: "listo" }],
		]);
		const events = await drain(registry.start("s-1", "¿cómo?"));

		expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
		expect(new Set(events.map((event) => event.runId)).size).toBe(1);
		expect(events.every((event) => event.threadId === "s-1")).toBe(true);
		const state = registry.lookup("s-1");
		expect(state?.status).toBe("done");
		expect(state?.lastSeq).toBe(3);
		expect(state?.error).toBeUndefined();
		expect(state?.runId).toBe(events[0]?.runId);
	});

	test("the producer yields NO identity: runId/threadId/seq arrive ONLY from the record's stamp", async () => {
		const { registry, play } = harness();
		play([
			["run.start", {}],
			["run.failed", { error: "boom" }],
		]);
		const events = await drain(registry.start("s-2", "?"));
		expect(events.map((event) => event.type)).toEqual(["run.start", "run.failed"]);
		expect(events[1]?.runId).toBe(events[0]?.runId);
		expect((events[1] as { error: string }).error).toBe("boom");
	});

	test("a failed terminal leaves error in state and touches NOTHING", async () => {
		const { registry, touches, play } = harness();
		play([
			["run.start", {}],
			["run.failed", { error: "boom" }],
		]);
		await drain(registry.start("s-fail", "p"));
		const state = registry.lookup("s-fail");
		expect(state?.status).toBe("failed");
		expect(state?.error).toBe("boom");
		expect(state?.lastSeq).toBe(2);
		expect(touches).toEqual([]);
	});
});

describe("run registry — the bounded ring and the resumable gap", () => {
	test("overflow drops the OLDEST frame but keeps advancing seq (drop-oldest-with-gap)", async () => {
		const { registry, play } = harness({ ringCap: 2, pruneIntervalMs: 3_600_000 });
		play([
			["run.start", {}],
			["tool.start", { callId: "c1", name: "t", emitter: "root" }],
			["tool.end", { callId: "c1", emitter: "root", status: "ok" }],
			["tool.start", { callId: "c2", name: "t", emitter: "root" }],
			["run.done", { answer: "fin" }],
		]);
		const live = await drain(registry.start("s-ring", "p"));
		expect(live.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5]);
		// The replay holds only the LAST cap entries — the dropped seqs 1..3
		// are a GAP (oldest available = 4), which the frontend detects and
		// resyncs, never treating it as the stream's death.
		const runId = registry.lookup("s-ring")?.runId ?? "";
		expect(registry.reattach("s-ring", runId, 0).replay.map((entry) => entry.seq)).toEqual([4, 5]);
		// seq keeps ADVANCING through the drop (resumability by construction).
		expect(live.at(-1)?.seq).toBe(5);
	});
});

describe("run registry — reattach cursors", () => {
	test("reattach replays seq > since; the buffered terminal rides the replay too", async () => {
		const { registry, play } = harness();
		play([
			["run.start", {}],
			["tool.start", { callId: "c1", name: "t", emitter: "root" }],
			["run.done", { answer: "fin" }],
		]);
		await drain(registry.start("s-cursor", "p"));
		const runId = registry.lookup("s-cursor")?.runId ?? "";
		const late = registry.reattach("s-cursor", runId, 2);
		expect(late.replay.map((entry) => entry.seq)).toEqual([3]);
		expect(JSON.parse(late.replay[0]?.serialized ?? "").answer).toBe("fin");
		// nothing left live — the terminal was already buffered
		expect(await drain(late)).toEqual([]);
	});

	test("cursor validation: unknown session-run misses; wrong runId mismatches (the two typed errors)", () => {
		const { registry, play } = harness();
		play([["run.start", {}]]);
		registry.start("s-live", "p");
		expect(() => registry.reattach("s-ghost", "run-x", 0)).toThrow(RunRegistryMissError);
		expect(() => registry.reattach("s-live", "run-other", 0)).toThrow(RunCursorMismatchError);
		const runId = registry.lookup("s-live")?.runId ?? "";
		expect(registry.reattach("s-live", runId, 0).replay).toEqual([]);
	});
});

describe("run registry — the driver's terminal bookkeeping", () => {
	test("run.done → touch(answer) EXACTLY ONCE, zero consumers included", async () => {
		const { registry, touches, play } = harness();
		play([
			["run.start", {}],
			["run.done", { answer: "la respuesta" }],
		]);
		// The primary attachment is never consumed — the run still settles and still touches.
		registry.start("s-touch", "p");
		await new Promise((r) => setTimeout(r, 20));
		expect(registry.lookup("s-touch")?.status).toBe("done");
		expect(touches).toEqual([{ sessionId: "s-touch", answer: "la respuesta" }]);
	});

	test("a throwing touch never breaks the record (log-free swallow, the old pump's rule)", async () => {
		const touches: string[] = [];
		const registry = createRunRegistry({
			produce: (): AsyncIterable<RunEventDraft> =>
				drafts([
					["run.start", {}],
					["run.done", { answer: "la respuesta" }],
				]),
			touch: async (): Promise<void> => {
				touches.push("x");
				throw new Error("persistence went away mid-touch");
			},
			now: () => Date.now(),
		});
		registry.start("s-throw", "p");
		await new Promise((r) => setTimeout(r, 20));
		expect(touches).toEqual(["x"]); // fired, exactly once
		expect(registry.lookup("s-throw")?.status).toBe("done"); // the record still settled
	});

	test("supersede keeps ONE record per session; the terminal record stays state-readable", async () => {
		const { registry, play } = harness();
		play([
			["run.start", {}],
			["run.done", { answer: "uno" }],
		]);
		registry.start("s-super", "one");
		await new Promise((r) => setTimeout(r, 20));
		const firstRunId = registry.lookup("s-super")?.runId;
		play([
			["run.start", {}],
			["run.done", { answer: "dos" }],
		]);
		registry.start("s-super", "two");
		await new Promise((r) => setTimeout(r, 20));
		expect(registry.lookup("s-super")?.runId).not.toBe(firstRunId);
		expect(registry.lookup("s-super")?.status).toBe("done");
		// prior record's own driver still settled against ITS series: one touch per run
	});
});

describe("run registry — consumer detach never breaks the run", () => {
	test("a consumer breaking mid-empty-queue-wait settles immediately (no wedge), the run keeps producing", async () => {
		// The gated producer: the run starts before any frame exists — the
		// consumer attaches into an empty queue AND an empty buffer, the first
		// frame arrives after, and the terminal never arrives within the test
		// (the second gate stays shut) — the client drop seen from the pump side.
		const release: { start: () => void; terminal: () => void } = {
			start: (): void => undefined,
			terminal: (): void => undefined,
		};
		const producer = (async function* (): AsyncGenerator<RunEventDraft> {
			await new Promise<void>((ok) => {
				release.start = ok;
			});
			yield { type: "run.start" } as RunEventDraft;
			await new Promise<void>((ok) => {
				release.terminal = ok;
			});
			yield { type: "run.done", answer: "tardío" } as RunEventDraft;
		})();
		const gated = createRunRegistry({
			produce: (): AsyncIterable<RunEventDraft> => producer,
			touch: async (): Promise<void> => undefined,
			now: () => Date.now(),
		});
		gated.start("s-drop", "p");
		await new Promise((r) => setTimeout(r, 10));
		const runId = gated.lookup("s-drop")?.runId ?? "";
		const late = gated.reattach("s-drop", runId, 0);
		const iterator = late.live[Symbol.asyncIterator]();
		// First frame: released through the first gate.
		release.start();
		const first = await iterator.next();
		expect(first.value?.type).toBe("run.start");
		// The pump's abort path: detach FIRST (settling the pending wait), the
		// break lands right after — no hang behind the run's next frame.
		const breakStart = performance.now();
		late.detach?.();
		const closed = await iterator.next();
		expect(performance.now() - breakStart).toBeLessThan(1000);
		expect(closed.done).toBe(true);
		// The gated run's terminal released AFTER the break: the run itself is
		// untouched — it still ran to its own terminal with zero consumers.
		release.terminal();
		await new Promise((r) => setTimeout(r, 20));
		expect(gated.lookup("s-drop")?.status).toBe("done");
	});
});

describe("run registry — the driver's rejection-freedom is a PROPERTY, asserted with a broken agent", () => {
	test(
		"a REAL runEventStream whose stream open rejects drives the registry to its failed terminal — " +
			"the driver promise never rejects, no unhandledRejection escapes (Bun would exit 1)",
		async () => {
			const rejections: unknown[] = [];
			const observer = (reason: unknown): void => {
				rejections.push(reason);
			};
			process.on("unhandledRejection", observer);
			jest.spyOn(console, "error").mockImplementation(() => undefined);
			try {
				const broken = {
					stream: (): Promise<never> => Promise.reject(new Error("o grafo não abriu")),
				} as unknown as DeepAgent;
				const registry = createRunRegistry({
					produce: (
						threadId: string,
						prompt: string,
						onProgress: { touch(): void },
					): AsyncIterable<RunEventDraft> => runEventStream(broken, prompt, threadId, onProgress),
					touch: async (): Promise<void> => undefined,
					now: () => Date.now(),
				});
				registry.start("s-broken", "pregunta");
				await new Promise((r) => setTimeout(r, 20));
				expect(registry.lookup("s-broken")?.status).toBe("failed");
				expect(registry.lookup("s-broken")?.error).toBe("o grafo não abriu");
				// The buffered series is reattachable and carries the terminal as a FRAME.
				const runId = registry.lookup("s-broken")?.runId ?? "";
				const attachment = registry.reattach("s-broken", runId, 0);
				expect(attachment.replay.map((entry) => entry.type)).toEqual(["run.start", "run.failed"]);
				expect(rejections).toHaveLength(0);
			} finally {
				process.off("unhandledRejection", observer);
				jest.restoreAllMocks();
			}
		},
	);
});
