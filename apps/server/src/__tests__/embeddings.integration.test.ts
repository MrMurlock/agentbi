/**
 * The REAL-ollama pass of the embedding builder. Opt-in by infra availability —
 * the file probes the host BEFORE constructing anything, so a down ollama bails
 * cleanly and `bun --filter=server run test` (`bun test src`, which sweeps this
 * file — there is no `test:unit` split server-side) fails nothing when the
 * compose stack is off. Probe precedent: slice 1's `chroma.integration.test.ts`.
 *
 * Two up-states, both asserted (today's state is the second): the model pulled
 * proves the success path AND the N-for-N invariant against the real server;
 * up-but-not-pulled proves the loud named rejection IS the failure mode.
 * `maxRetries: 0` in both, so neither stalls the runner's timeout.
 */

import { describe, expect, it } from "bun:test";
import type { ConfDefinition } from "config";
import { buildEmbeddingFunction } from "../embeddings";

/** The default endpoint is the lib's own (`localhost:11434`) unless its `OLLAMA_BASE_URL` runs. */
const HOST = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";
/** The model the example conf names — the pulled-or-not question is about exactly this. */
const MODEL = "embeddinggemma-2";

/** A compliant conf naming the integration model, as `main` would read one. */
function conf(): ConfDefinition {
	return {
		domains: { count: 1 },
		llm: {
			orchestrator: { provider: "zen", model: "m" },
			subagents: { provider: "zen", model: "m" },
			kpiGenerator: { provider: "zen", model: "m" },
			reportWriter: { provider: "zen", model: "m" },
		},
		embeddings: { provider: "ollama", model: MODEL },
	};
}

/**
 * Probe only: names the up-state, touches no engine and no builder. `null` when
 * the host is down or answered with anything but a healthy `/api/tags` body.
 */
function ollamaProbe(): Promise<{ models: string[] } | null> {
	const parsed = fetch(`${HOST}/api/tags`, { signal: AbortSignal.timeout(500) })
		.then(async (response) => {
			if (!response.ok) {
				return null;
			}
			const body = (await response.json()) as { models?: { name?: string }[] };
			return { models: (body.models ?? []).map((entry) => entry.name ?? "") };
		})
		.catch(() => null);
	return parsed;
}

const probe = await ollamaProbe();
const pulled = probe?.models.some((name) => name === MODEL || name.startsWith(`${MODEL}:`)) === true;

if (probe === null) {
	describe.skip("embeddings integration (real ollama) — host is down, bailed before any construction", () => {});
} else if (pulled) {
	describe("embeddings integration (real ollama, model pulled)", () => {
		it("generate proves the success path and the N-for-N invariant on the real wire", async () => {
			const ef = buildEmbeddingFunction(conf(), { maxRetries: 0 });
			expect(ef).toBeDefined();

			const texts = ["hn", "ingreso bruto"];
			const vectors = await ef?.generate(texts);

			// The N-for-N invariant — against the real server, not just the fake:
			// exactly one vector per text, because chroma pairs ids with vectors
			// positionally and this slice's seam refuses any other width.
			expect(vectors).toHaveLength(texts.length);

			// Shape: every vector is a full row of finite numbers, all the same
			// dimension — one embedding space, not per-text silhouette.
			for (const vector of vectors ?? []) {
				expect(Array.isArray(vector)).toBe(true);
				expect(vector.every((component) => typeof component === "number" && Number.isFinite(component))).toBe(
					true,
				);
			}
			const dimensions = vectors?.[0]?.length ?? 0;
			expect(dimensions).toBeGreaterThan(0);
			for (const vector of vectors ?? []) {
				expect(vector).toHaveLength(dimensions);
			}

			// And two DISTINCT texts cannot share a vector — the cheap semantic
			// proof that the model produced embeddings, not one repeated value.
			const [first, second] = vectors ?? [];
			expect(first?.some((component, index) => component !== second?.[index])).toBe(true);
		}, 15_000); // a cold ollama may take seconds to load the model into memory; this is the only generous timeout.
	});
} else {
	describe("embeddings integration (real ollama, model NOT pulled)", () => {
		it("generate rejects loudly, naming the model — the stated operator failure mode, not a silent one", async () => {
			const ef = buildEmbeddingFunction(conf(), { maxRetries: 0 });
			expect(ef).toBeDefined();

			const started = performance.now();
			let caught: unknown = null;
			try {
				await ef?.generate(["hn", "ingreso bruto"]);
			} catch (error) {
				caught = error;
			}

			// The builder's own wrap: the model from conf is named, the host is
			// named, and the cause (ollama's "not found, try pulling it first")
			// travels with it. Never an empty array, never a bare wrapped message.
			expect(caught).toBeInstanceOf(Error);
			expect((caught as Error).message).toContain(`model '${MODEL}'`);
			expect((caught as Error).message).toContain(new URL(HOST).origin);
			expect(caught as Error).toHaveProperty("cause");
			// Exactly one attempt at the injected budget: fast, no backoff round.
			expect(performance.now() - started).toBeLessThan(1000);
		}, 5_000);
	});
}
