import type { EmbeddingFunction } from "chromadb";
import { describe } from "bun:test";
import { vectorStoreContractSuite } from "../testing/lineage-vector-contracts";
import { ChromaVectorEngine } from "../engines/chroma/vector-engine";

/**
 * The repo's first `*.integration.test.ts`: the REAL-Chroma pass of the shared
 * vector-store contract suite. Opt-in by infra availability — the file probes
 * the service BEFORE constructing any engine, so a down Chroma bails cleanly
 * and `bun run test` (which sweeps this file, since the package's `test` script
 * is bare `bun test`) fails nothing when the compose stack is off.
 *
 * Probe precedent: documents-vector.test.ts's inline `chromaReachable`.
 * Embeddings: a deterministic token-hash bag (hash each token into a fixed-dim
 * vector with a saturating weight) — exact-match text ranks first WITHOUT the
 * ~86 MB DefaultEmbeddingFunction download; this file is the ONLY place the
 * contract suite runs, and no test here touches the network for embeddings.
 */
const CHROMA_HOST = process.env.CHROMA_HOST ?? "localhost";
const CHROMA_PORT = Number.parseInt(process.env.CHROMA_PORT ?? "8000", 10);

const chromaReachable = async (): Promise<boolean> =>
	fetch(`http://${CHROMA_HOST}:${CHROMA_PORT}/api/v2/heartbeat`, { signal: AbortSignal.timeout(400) })
		.then(() => true)
		.catch(() => false);

if (!(await chromaReachable())) {
	describe.skip("chroma integration (real service)", () => {});
} else {
	vectorStoreContractSuite(
		async () => {
			const engine = new ChromaVectorEngine(
				{ host: CHROMA_HOST, port: CHROMA_PORT, tls: false },
				tokenHashBagEmbedding(),
			);
			await engine.initialize();
			return { store: engine, dispose: async () => engine.close() };
		},
		`di_int_${Date.now()}`,
	);
}

/**
 * Token-hash bag: every lowercase token is FNV-1a hashed into one of 64 slots,
 * saturating at weight 1. Same-text documents sit identically in this space and
 * token-matched queries score above unrelated ones, so the suite's ranking
 * assertions measure real behavior on real Chroma instead of tautology.
 */
function tokenHashBagEmbedding(): EmbeddingFunction {
	const dimensions = 64;
	return {
		generate: async (texts: string[]) =>
			texts.map((text) => {
				const vector = new Array<number>(dimensions).fill(0);
				for (const token of text.toLowerCase().split(/[^a-z0-9]+/).filter((part) => part.length > 0)) {
					let hash = 2166136261;
					for (let position = 0; position < token.length; position += 1) {
						hash ^= token.charCodeAt(position);
						hash = Math.imul(hash, 16777619);
					}
					vector[Math.abs(hash) % dimensions] = Math.min(1, (vector[Math.abs(hash) % dimensions] ?? 0) + 0.5);
				}
				return vector;
			}),
	};
}
