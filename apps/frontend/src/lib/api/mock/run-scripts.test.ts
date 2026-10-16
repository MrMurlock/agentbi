/**
 * The slice-1 vocabulary test: the scripted run series are the mock's whole
 * fidelity story, so this suite pins the card's run-stream contract against
 * them — envelope shape, one strictly-1-based increasing `seq` per series,
 * exactly one terminal per series (and the pinned terminal per script), the
 * `callId` correlation, the `emitter` spellings, and the `plot:<16hex>` token
 * the success script's answer must carry.
 */

import { describe, expect, test } from "bun:test";
import type { RunEvent } from "../types.js";
import {
	MOCK_ANSWER_PLOT_TOKEN,
	MOCK_SUCCESS_PLOT_ID,
	stampRunScript,
} from "./run-scripts.js";

/** The emitted series in one order, exactly what the mock plays to the consumer. */
function series(script: "success" | "failed"): RunEvent[] {
	return stampRunScript(script, { runId: "run-test-1", threadId: "thread-test-1" });
}

/** The series' two possible closers, one per series — nothing else may end a run. */
function isTerminal(event: RunEvent): boolean {
	return event.type === "run.done" || event.type === "run.failed";
}

/** One strictly-1-based increasing envelope per series; `seq` is stamped by construction, asserted from the result. */
function assertEnvelope(events: RunEvent[]): void {
	expect(events.length).toBeGreaterThan(0);
	expect(events[0]?.seq).toBe(1);
	for (let index = 1; index < events.length; index++) {
		const previous = events[index - 1];
		const current = events[index];
		expect(previous).toBeDefined();
		expect(current).toBeDefined();
		if (!previous || !current) throw new Error("indexing bug in the assertion itself");
		expect(current.seq).toBe(previous.seq + 1);
	}
	for (const event of events) {
		// The envelope every event carries: one source of runId/threadId truth.
		expect(event.runId).toBe("run-test-1");
		expect(event.threadId).toBe("thread-test-1");
	}
}

/** emitters are spelled root | domain-<id> | redactor — never free prose. */
function assertEmitterSpelling(emitter: string): void {
	expect(["root", "redactor"].includes(emitter) || emitter.startsWith("domain-")).toBe(true);
}

describe("mock run scripts · the pinned run-event vocabulary", () => {
	test("success script: run stamped envelope, full vocabulary, one run.done terminal", () => {
		const events = series("success");
		expect(events).toHaveLength(18);
		assertEnvelope(events);
		expect(events.map((event) => event.type)).toEqual([
			"run.start",
			"reasoning.delta",
			"message.delta",
			"tool.start",
			"tool.end",
			"subagent.start",
			"tool.start",
			"tool.end",
			"subagent.end",
			"message.delta",
			"subagent.start",
			"tool.start",
			"tool.end",
			"subagent.end",
			"message.delta",
			"tool.start",
			"tool.end",
			"run.done",
		]);
		// Exactly ONE terminal, and it is last.
		expect(events.filter(isTerminal)).toHaveLength(1);
		expect(events[events.length - 1]?.type).toBe("run.done");
	});

	test("success script: the answer carries the plot:<16hex> token the chat view will render", () => {
		const done = series("success").find((event): event is Extract<RunEvent, { type: "run.done" }> => event.type === "run.done");
		expect(done).toBeDefined();
		if (!done) throw new Error("unreachable");
		expect(done.answer).toContain(MOCK_ANSWER_PLOT_TOKEN);
		expect(done.answer).toMatch(new RegExp(`plot:[a-f0-9]{16}`));
		expect(MOCK_SUCCESS_PLOT_ID).toMatch(/^[a-f0-9]{16}$/);
	});

	test("success script: interleaved text + reasoning deltas share one message lifecycle", () => {
		const events = series("success");
		const textDeltas = events.filter((event): event is Extract<RunEvent, { type: "message.delta" }> => event.type === "message.delta");
		const reasoningDeltas = events.filter(
			(event): event is Extract<RunEvent, { type: "reasoning.delta" }> => event.type === "reasoning.delta",
		);
		expect(textDeltas.length).toBeGreaterThanOrEqual(2);
		expect(reasoningDeltas.length).toBeGreaterThanOrEqual(1);
		const messageIds = new Set(
			[...textDeltas, ...reasoningDeltas].map((event) => event.messageId),
		);
		// One message lifecycle for the whole scripted turn.
		expect(messageIds.size).toBe(1);
	});

	test("success script: two tool rounds correlation-narrowed by callId; tool.end carries NO name; emitters spelled root|domain-*", () => {
		const events = series("success");
		const starts = events.filter((event): event is Extract<RunEvent, { type: "tool.start" }> => event.type === "tool.start");
		const ends = events.filter((event): event is Extract<RunEvent, { type: "tool.end" }> => event.type === "tool.end");
		expect(starts.length).toBeGreaterThanOrEqual(2);
		expect(ends.length).toBeGreaterThanOrEqual(2);
		// Correlation: every end matches its start's callId AND emitter.
		for (const end of ends) {
			const matching = starts.find((start) => start.callId === end.callId);
			expect(matching).toBeDefined();
			expect(matching?.emitter).toBe(end.emitter);
			expect(Object.hasOwn(end, "name")).toBe(false);
			// Emitters are pinned spellings, and a root emitter never borrows a domain name.
			assertEmitterSpelling(end.emitter);
			expect(end.status === "ok" || end.status === "error").toBe(true);
		}
		// The emitters the scripted vocabulary exercises, across the two rounds.
		expect(starts.map((start) => start.emitter)).toContain("root");
		expect(starts.map((start) => start.emitter)).toContain("domain-ventas");
	});

	test("success script: TWO subagent rounds to the SAME name, one start/end pair per round, both status ok", () => {
		const events = series("success");
		const starts = events.filter((event): event is Extract<RunEvent, { type: "subagent.start" }> => event.type === "subagent.start");
		const ends = events.filter((event): event is Extract<RunEvent, { type: "subagent.end" }> => event.type === "subagent.end");
		// The repeat-dispatch dedup case, authored end-to-end: two delegations
		// to one subagent, each with its own start/end pair, in ONE strictly
		// increasing series (assertEnvelope above pins the seq order).
		expect(starts).toHaveLength(2);
		expect(ends).toHaveLength(2);
		expect(new Set(starts.map((start) => start.name))).toEqual(new Set(["domain-ventas"]));
		expect(starts[0]?.name).toBe("domain-ventas");
		expect(starts[1]?.name).toBe("domain-ventas");
		expect(ends.map((end) => end.name)).toEqual(["domain-ventas", "domain-ventas"]);
		expect(ends.every((end) => end.status === "ok")).toBe(true);
		// The envelope carries only the name — no per-dispatch id on either side.
		for (const pair of [starts[0], starts[1], ends[0], ends[1]]) {
			expect(Object.keys(pair ?? {}).filter((key) => !["type", "runId", "seq", "threadId", "name", "status"].includes(key))).toEqual([]);
		}
	});

	test("failed script: short series, one run.failed terminal, no run.done member anywhere", () => {
		const events = series("failed");
		assertEnvelope(events);
		expect(events.filter(isTerminal)).toHaveLength(1);
		expect(events[events.length - 1]?.type).toBe("run.failed");
		expect(events.some((event) => event.type === "run.done")).toBe(false);
		const failed = events[events.length - 1];
		if (failed?.type !== "run.failed") throw new Error("unreachable");
		expect(failed.error.trim().length).toBeGreaterThan(0);
	});

	test("both series: every event is a union member — the discriminated discriminator set, no foreign types", () => {
		const LEGAL = new Set([
			"run.start",
			"message.delta",
			"reasoning.delta",
			"tool.start",
			"tool.end",
			"subagent.start",
			"subagent.end",
			"run.done",
			"run.failed",
		]);
		for (const event of [...series("success"), ...series("failed")]) {
			expect(LEGAL.has(event.type)).toBe(true);
			// The envelope fields never go empty on a real series.
			expect(event.runId.length).toBeGreaterThan(0);
			expect(event.threadId.length).toBeGreaterThan(0);
		}
	});
});
