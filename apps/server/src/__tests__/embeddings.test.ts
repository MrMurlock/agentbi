/**
 * The one conf-built embedding function — fully offline.
 *
 * No ollama, no chroma, no HF download anywhere in this suite: the transport is
 * an injected `fetch` (the builder's test seam), the retry budget is injected
 * `maxRetries: 0` so the fake-failure case completes in milliseconds instead of
 * stalling the runner's 5 s timeout (the default budget the production value
 * deliberately replaces would), and construction itself is asserted to contact
 * nothing — the chat-model construction-offline precedent, pinned again here.
 *
 * What is NOT proven without infra is the real wire's response shape against a
 * live ollama — the opt-in integration probe covers that; nothing here decides
 * anything the real server could contradict other than the request's contract.
 */

import { describe, expect, it } from "bun:test";
import type { ConfDefinition } from "config";
import { buildEmbeddingFunction } from "../embeddings";

/** The conf name every case pins, so a drift between fixture and assertion cannot hide. */
const MODEL = "embeddinggemma-2";

/** A compliant conf body with the optional embeddings section both present and absent. */
function conf(embeddings?: { provider: "ollama"; model: string }): ConfDefinition {
	const base: ConfDefinition = {
		domains: { count: 1 },
		llm: {
			orchestrator: { provider: "zen", model: "m" },
			subagents: { provider: "zen", model: "m" },
			kpiGenerator: { provider: "zen", model: "m" },
			reportWriter: { provider: "zen", model: "m" },
		},
	};
	return embeddings === undefined ? base : { ...base, embeddings };
}

/** One captured transport call, reduced to what the assertions speak about. */
interface CapturedCall {
	url: string;
	method: string;
	body: unknown;
}

/**
 * A `fetch` shaped like the builder's seam: records every call, then answers
 * from `embeddings` (200 + the ollama embed body) or throws `failWith`. Cast
 * rather than typed by hand — the seam's own type is the authority; this fake
 * only has to satisfy it at the one call site it is injected into.
 */
function fakeFetch(
	out: { calls: CapturedCall[]; embeddings?: number[][]; failWith?: Error },
): typeof fetch {
	return (async (input: unknown, init?: { method?: string; body?: unknown }) => {
		out.calls.push({
			url: String(input),
			method: init?.method ?? "GET",
			body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
		});
		if (out.failWith !== undefined) {
			throw out.failWith;
		}
		const response = new Response(JSON.stringify({ model: MODEL, embeddings: out.embeddings ?? [] }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
		return response;
	}) as unknown as typeof fetch;
}

describe("buildEmbeddingFunction", () => {
	it("is null-conf-safe and section-absent-safe — unconfigured is exactly `undefined`", () => {
		// Both spellings of "not opted in" hand the layer undefined, and chroma's
		// default-EF fallback applies untouched. Also the whole shape check: the
		// builder is ONE function over the conf, nothing else decides.
		expect(buildEmbeddingFunction(null)).toBeUndefined();
		expect(buildEmbeddingFunction(conf())).toBeUndefined();
	});

	it("constructs offline, then generate speaks the ollama wire contract", async () => {
		const out: { calls: CapturedCall[]; embeddings: number[][] } = { calls: [], embeddings: [[1, 0], [0, 1]] };
		const ef = buildEmbeddingFunction(conf({ provider: "ollama", model: MODEL }), {
			fetch: fakeFetch(out),
		});

		// Construction contacts nothing: not one transport call until a caller
		// asks for vectors. (chat-model's offline-construction precedent.)
		expect(out.calls).toHaveLength(0);
		expect(ef).toBeDefined();
		expect(typeof ef?.generate).toBe("function");

		// The chroma contract, on the wire: one POST, batched `{model, input}`,
		// and one vector per text back — in order.
		const vectors = await ef?.generate(["hn", "ingreso bruto"]);
		expect(out.calls).toHaveLength(1);
		expect(out.calls[0]?.method).toBe("POST");
		expect(out.calls[0]?.url.endsWith("/api/embed")).toBe(true);
		expect(out.calls[0]?.body).toEqual({ model: MODEL, truncate: false, input: ["hn", "ingreso bruto"] });
		expect(vectors).toEqual([
			[1, 0],
			[0, 1],
		]);
		expect(vectors).toHaveLength(2);
	});

	it("transport failure rejects naming model + host, cause preserved — fast at maxRetries 0", async () => {
		const cause = new Error("connect ECONNREFUSED (fake)");
		const out: { calls: CapturedCall[]; failWith?: Error } = { calls: [], failWith: cause };
		const ef = buildEmbeddingFunction(conf({ provider: "ollama", model: MODEL }), {
			fetch: fakeFetch(out),
			maxRetries: 0, // the injected budget: tests zero it so failure is immediate
		});

		const started = performance.now();
		let caught: unknown = null;
		try {
			await ef?.generate(["hn", "ingreso bruto"]);
		} catch (error) {
			caught = error;
		}
		const elapsed = performance.now() - started;

		// Loud, and named: the model from conf, and the host the request was
		// actually sent to (read off the capture, so the assertion holds under an
		// OLLAMA_BASE_URL override too). The cause travels with the message.
		expect(caught).toBeInstanceOf(Error);
		expect((caught as Error).message).toContain(`model '${MODEL}'`);
		expect((caught as Error).message).toContain(new URL(out.calls[0]?.url ?? "").origin);
		expect((caught as Error).cause).toBe(cause);
		// The injected budget is honored: one attempt, no backoff round — which is
		// what makes this case finish in milliseconds instead of red-by-timeout.
		expect(out.calls).toHaveLength(1);
		expect(elapsed).toBeLessThan(1000);
	});

	it("a short response is caught at the seam — count mismatch throws, vectors never pass through", async () => {
		// Three texts in, two vectors back: the exact corruption neither engine
		// checks (chroma validates count only on the query path, and the add path
		// pairs ids with vectors positionally for any width). The default-EF
		// wrap is the one place this slice owns, so it is the place it throws.
		const out: { calls: CapturedCall[]; embeddings: number[][] } = { calls: [], embeddings: [[0.1, 0.2], [0.3, 0.4]] };
		const ef = buildEmbeddingFunction(conf({ provider: "ollama", model: MODEL }), {
			fetch: fakeFetch(out),
			maxRetries: 0,
		});

		await expect(ef?.generate(["a", "b", "c"])).rejects.toThrow(
			`Embedding count mismatch for model '${MODEL}': 2 vectors for 3 texts`,
		);
		// And it is not rewrapped into a transport-failure story: the counts stay
		// in the message the caller reads.
		let caught: unknown = null;
		try {
			await ef?.generate(["a", "b", "c"]);
		} catch (error) {
			caught = error;
		}
		expect((caught as Error).message).toContain("count mismatch");
		expect((caught as Error).message).not.toContain("is ollama running");
	});
});
