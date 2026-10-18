/**
 * The stall watchdog (run-visibility card, slice 3): ONE 60 s interval over
 * the registry's UNSETTLED runs.
 *
 * Transition lanes, both NON-terminal by construction:
 * - `now − lastProgressAt > slowTimeout` on a `running` run → status `slow`
 *   + a `run.slow` notice frame (enqueued through the registry's ONE stamp
 *   site) + one stderr line for the operator. NEVER a `run.failed`, never
 *   an abort, the run keeps executing.
 * - progress resumed (the record's `lastProgressAt` jumped fresh) on a
 *   `slow` run → status back to `running` + a `run.resumed` frame.
 *
 * Equivalence, on purpose: one long single LLM call between supersteps WILL
 * flip a run to `slow` and hold it there — a visible non-terminal notice,
 * not an accident (the card states this as intended behavior).
 *
 * The interval is started by the composition (main.ts) and CLEARED in
 * serve.ts's graceful-stop path, beside `server.stop(true)`. It is unref'd:
 * an idle timer must not hold a short-lived process (a suite) open.
 */

import type { RunRegistry } from "./run-registry";

export interface RunWatchdog {
	start(): void;
	stop(): void;
	/**
	 * One manual scan — the suites' seam: inject a `now` and drive the
	 * transitions without a wall-clock minute. `start()` runs the SAME scan.
	 */
	tick(): void;
}

export interface RunWatchdogOptions {
	registry: RunRegistry;
	/** The stall window; conf `run.slowTimeoutSec` composed to ms by the caller. */
	slowTimeoutMs: number;
	/** The scan cadence; default 60 s. */
	cadenceMs?: number;
	/** Injectable clock for the suites. */
	now?: () => number;
}

export function createRunWatchdog(options: RunWatchdogOptions): RunWatchdog {
	const cadenceMs = options.cadenceMs ?? 60_000;
	const now = options.now ?? (() => Date.now());
	let timer: ReturnType<typeof setInterval> | undefined;

	function tick(): void {
		const at = now();
		for (const record of options.registry.activeRecords()) {
			const idle = at - record.lastProgressAt;
			if (idle > options.slowTimeoutMs) {
				// markSlow no-ops unless the run is `running` — a run already
				// `slow` stays `slow` (no duplicate notice per scan).
				options.registry.markSlow(record);
			} else if (record.status === "slow") {
				options.registry.resume(record);
			}
		}
	}

	const watchdog: RunWatchdog = {
		start(): void {
			if (timer !== undefined) {
				return;
			}
			// Dispatch THROUGH the object's face — a suite spying on `tick`
			// observes the real cadence (the dispatched property reference).
			timer = setInterval(() => watchdog.tick(), cadenceMs);
			timer.unref?.();
		},
		stop(): void {
			if (timer !== undefined) {
				clearInterval(timer);
				timer = undefined;
			}
		},
		tick,
	};
	return watchdog;
}
