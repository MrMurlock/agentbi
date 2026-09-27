/**
 * The session invariant, pinned.
 *
 * `x-opencode-session` is what lets a retry continue a conversation instead of
 * re-sending the context. These tests exist because the failure mode is silent:
 * an id captured per call costs exactly as much as no session, and an id captured
 * once at module load would be shared by every run and leak state between
 * generations. Neither shows up as an error.
 */

import { describe, expect, test } from "bun:test";
import { createSessionId, createZenClient, type LLMRequest, type LLMTransport } from "../llm";

function recordingTransport(usage?: { promptTokens: number; completionTokens: number; totalTokens: number }) {
	const seen: LLMRequest[] = [];
	const transport: LLMTransport = async (request) => {
		seen.push(request);
		return { text: `reply ${seen.length}`, ...(usage === undefined ? {} : { usage }) };
	};
	return { seen, transport };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("session identity", () => {
	test("createSessionId returns a distinct UUID every time it is called", () => {
		const first = createSessionId();
		const second = createSessionId();
		expect(first).toMatch(UUID);
		expect(second).toMatch(UUID);
		expect(first).not.toBe(second);
	});

	test("one client is one session: every call it makes carries the same id", async () => {
		const { seen, transport } = recordingTransport();
		const client = createZenClient({ transport, apiKey: "test-key" });

		await client.generate("first prompt");
		await client.generate("retry: the engine said so-and-so");
		await client.generate("retry: still wrong");

		expect(seen).toHaveLength(3);
		expect(seen[0]?.sessionId).toBe(client.sessionId);
		expect(seen[1]?.sessionId).toBe(seen[0]?.sessionId);
		expect(seen[2]?.sessionId).toBe(seen[0]?.sessionId);
		// The invariant the cost win depends on: the id is created once, not per call.
		expect(new Set(seen.map((request) => request.sessionId)).size).toBe(1);
	});

	test("a new run gets a new session, so state cannot leak between generations", async () => {
		const { seen, transport } = recordingTransport();
		const firstRun = createZenClient({ transport, apiKey: "test-key" });
		const secondRun = createZenClient({ transport, apiKey: "test-key" });

		await firstRun.generate("run one");
		await secondRun.generate("run two");

		expect(firstRun.sessionId).not.toBe(secondRun.sessionId);
		expect(seen[0]?.sessionId).toBe(firstRun.sessionId);
		expect(seen[1]?.sessionId).toBe(secondRun.sessionId);
	});

	test("an explicitly supplied session id is used verbatim, so a caller can thread one", async () => {
		const { seen, transport } = recordingTransport();
		const client = createZenClient({ transport, apiKey: "test-key", sessionId: "11111111-2222-3333-4444-555555555555" });

		await client.generate("only call");

		expect(client.sessionId).toBe("11111111-2222-3333-4444-555555555555");
		expect(seen[0]?.sessionId).toBe("11111111-2222-3333-4444-555555555555");
	});

	test("creating a client without an API key is refused rather than silently anonymous", () => {
		const previous = process.env.OPENCODE_API_KEY;
		delete process.env.OPENCODE_API_KEY;
		try {
			expect(() => createZenClient({ transport: async () => ({ text: "" }) })).toThrow(/OPENCODE_API_KEY/);
		} finally {
			if (previous !== undefined) {
				process.env.OPENCODE_API_KEY = previous;
			}
		}
	});
});

describe("usage accounting", () => {
	test("records the tokens for each call separately, so a retry can be compared with a first call", async () => {
		const { transport } = recordingTransport({ promptTokens: 100, completionTokens: 20, totalTokens: 120 });
		const client = createZenClient({ transport, apiKey: "test-key" });

		await client.generate("context and everything");
		await client.generate("short retry");

		expect(client.calls).toHaveLength(2);
		expect(client.calls[0]?.usage).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 120 });
		expect(client.calls[1]?.usage?.promptTokens).toBe(100);
		// What the pilot sends is the thing the session makes unnecessary to repeat.
		expect(client.calls[1]?.prompt.length).toBeLessThan(client.calls[0]?.prompt.length ?? 0);
	});

	test("a call with no usage reported is recorded without inventing numbers", async () => {
		const { transport } = recordingTransport();
		const client = createZenClient({ transport, apiKey: "test-key" });

		await client.generate("no usage here");

		expect(client.calls[0]?.usage).toBeUndefined();
	});
});
