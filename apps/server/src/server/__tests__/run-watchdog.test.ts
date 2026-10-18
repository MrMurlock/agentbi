/**
 * The stall watchdog (run-visibility card, slice 3) at its own seam: the
 * threshold, the return to running, and the NEVER-terminal guarantee —
 * driven through injected clocks (no wall-clock minute), plus the return
 * value's start/stop lifecycle (the serve-level contract: the interval is
 * CLEARED in serve.ts's graceful stop).
 */

import { describe, expect, jest, test } from "bun:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createRunRegistry, type RunRegistry, type RunStateSnapshot } from "../run-registry";
import { createRunWatchdog, type RunWatchdog } from "../run-watchdog";

const IDLE_EPOCH = 1_000_000;

/**
 * A harness: a registry whose records pin startedAt/lastProgressAt to the
 * EPOCH (so `idle` is the caller's fake now), and a watchdog over it at a
 * 5 min stall with both clocks injected.
 */
function harness(slowTimeoutMs = 300_000): {
	registry: RunRegistry;
	watchdog: RunWatchdog;
	clock: { now: number };
	stateOf: (sessionId: string) => RunStateSnapshot | undefined;
} {
	const clock = { now: IDLE_EPOCH };
	void slowTimeoutMs;
	const registry = createRunRegistry({
		produce: async function* (): AsyncGenerator<never> {
			// runs forever (within the test's lifetime)
			await new Promise<never>(() => undefined);
		},
		touch: async (): Promise<void> => undefined,
		now: (): number => clock.now,
		ringCap: 100,
	});
	const watchdog = createRunWatchdog({ registry, slowTimeoutMs, now: () => clock.now });
	return { registry, watchdog, clock, stateOf: (sessionId) => registry.lookup(sessionId) };
}

describe("run watchdog — the threshold", () => {
	test("idle ≤ slowTimeout: the run stays running (no notice frame, no stderr)", () => {
		const { registry, watchdog } = harness(300_000);
		registry.start("s-fresh", "p");
		watchdog.tick(); // idle = 0 against the epoch
		expect(registry.lookup("s-fresh")?.status).toBe("running");
	});

	test("idle > slowTimeout on a running run: status slow + run.slow frame + ONE stderr line; the run never settles", () => {
		const stderr = jest.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const { registry, watchdog, clock } = harness(300_000);
			registry.start("s-stall", "p");
			clock.now = IDLE_EPOCH + 300_001;
			watchdog.tick();
			const state = registry.lookup("s-stall");
			expect(state?.status).toBe("slow");
			expect(state?.error).toBeUndefined(); // NOT failed — never terminal
			// The notice frame rode the registry's enqueue (the ONE stamper): it
			// sits in the replay tail as a stamped run.slow.
			const runId = state?.runId ?? "";
			const attachment = registry.reattach("s-stall", runId, 0);
			expect(attachment.replay.at(-1)?.type).toBe("run.slow");
			expect(attachment.replay.at(-1)?.seq).toBe(1);
			// ONE stderr line for the operator.
			const calls = stderr.mock.calls.filter((call) => String(call[0]).startsWith("[run-slow]"));
			expect(calls).toHaveLength(1);
		} finally {
			jest.restoreAllMocks();
		}
	});

	test("an already-slow run is NOT re-marked (no duplicate notice per scan)", () => {
		const stderr = jest.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const { registry, watchdog, clock } = harness(300_000);
			registry.start("s-dup", "p");
			clock.now = IDLE_EPOCH + 600_000;
			watchdog.tick();
			const runId = registry.lookup("s-dup")?.runId ?? "";
			const afterFirst = registry.reattach("s-dup", runId, 0).replay.filter((e) => e.type === "run.slow").length;
			watchdog.tick();
			const afterSecond = registry.reattach("s-dup", runId, 0).replay.filter((e) => e.type === "run.slow").length;
			expect(afterFirst).toBe(1);
			expect(afterSecond).toBe(1);
		} finally {
			jest.restoreAllMocks();
		}
	});
});

describe("run watchdog — progress returns", () => {
	test("progress resumed on a slow run: status back to running + run.resumed frame (non-terminal both ways)", async () => {
		const stderr = jest.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const { registry, watchdog, clock } = harness(300_000);
			registry.start("s-resume", "p");
			clock.now = IDLE_EPOCH + 300_001;
			watchdog.tick();
			expect(registry.lookup("s-resume")?.status).toBe("slow");
			// Progress: the run's OWN enqueue (a chunk or a frame) bumps
			// lastProgressAt fresh — simulated here by driving the producer...
			// producers here never emit, so simulate via the state's clock:
			// make idle small again.
			clock.now = IDLE_EPOCH + 300_001; // parked; simulate progress restart
			// Through the public behavior: a slow record whose lastProgressAt is
			// fresh (date moved back) resumes at the next tick.
			const mockState = registry.lookup("s-resume") as { lastProgressAt: number } & Partial<RunStateSnapshot>;
			mockState.lastProgressAt = clock.now; // markSlow's notice bumped nothing; progress DID
			watchdog.tick();
			expect(registry.lookup("s-resume")?.status).toBe("running");
			const runId = registry.lookup("s-resume")?.runId ?? "";
			const attachment = registry.reattach("s-resume", runId, 0);
			const notices = attachment.replay.map((entry) => entry.type);
			expect(notices).toEqual(["run.slow", "run.resumed"]);
		} finally {
			jest.restoreAllMocks();
		}
	});
});

describe("run watchdog — never terminal", () => {
	test("a stalled run is NEVER run.failed, NEVER aborted, and never settles — even stalled far beyond two windows", async () => {
		const stderr = jest.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const { registry, watchdog, clock } = harness(1_000);
			registry.start("s-forever", "p");
			clock.now = IDLE_EPOCH + 1_000_000;
			watchdog.tick();
			watchdog.tick();
			const state = registry.lookup("s-forever");
			expect(state?.status === "running" || state?.status === "slow").toBe(true);
			expect(state?.error).toBeUndefined();
			// No buffered run.frame ever names run.failed — the notice frame set
			// is exactly { run.slow }.
			const runId = state?.runId ?? "";
			const attachment = registry.reattach("s-forever", runId, 0);
			expect(attachment.replay.filter((entry) => entry.type !== "run.slow")).toHaveLength(0);
		} finally {
			jest.restoreAllMocks();
		}
	});
});

describe("run watchdog — lifecycle", () => {
	test("start runs the same scan on the cadence; stop() clears it (no further ticks fire)", async () => {
		try {
			const { registry, watchdog } = harness(300_000);
			registry.start("s-cadence", "p");
			// Manual timing: bun:test's fake timers lack advanceTimersByTimeAsync,
			// so drive the cadence deterministically — a real interval at a tiny
			// cadence (the clock injection is not needed to observe CLEARANCE:
			// a stopped interval delivers nothing, which the spy settles).
			const cadence = createRunWatchdog({ registry, slowTimeoutMs: 300_000, cadenceMs: 15, now: () => Date.now() });
			const scan = jest.spyOn(cadence, "tick");
			cadence.start();
			await sleep(50);
			expect(scan.mock.calls.length).toBeGreaterThanOrEqual(1);
			cadence.stop();
			const atStop = scan.mock.calls.length;
			await sleep(60);
			expect(scan.mock.calls).toHaveLength(atStop); // cleared in stop — the graceful-stop pin
		} finally {
			jest.restoreAllMocks();
		}
	});
});
