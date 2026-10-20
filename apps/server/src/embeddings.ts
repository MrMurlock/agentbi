/**
 * The one conf-built embedding function.
 *
 * An `embeddings:` section in `conf.yaml` (`packages/config`'s schema is the
 * shape's authority) orders the data layer's embeddings: this module is the
 * **only** caller-visible place the identity in conf becomes a working
 * transport, and the app keeps that transport here — `data-integration` sees a
 * `EmbeddingFunction` through its pre-existing seam and learns nothing about
 * ollama, conf or yaml.
 *
 * SLICE 4 does not call this — it inherits the EF `main` already threaded
 * (query-time embedding flows through the engine). SLICE 3's CLI calls it with
 * `readConf(paths.confRoot)` of the SAME conf location (the reader exported from the
 * `config` barrel), so ingest-time and query-time embeddings come from the
 * same function or search is garbage. One builder, one conf read, one vector
 * identity.
 */

import { OllamaEmbeddings } from "@langchain/ollama";
import type { EmbeddingFunction } from "chromadb";
import type { ConfDefinition } from "config";

/**
 * Test seams, and nothing else. `fetch` replaces the transport; `maxRetries`
 * zeroes the caller's retry budget — the production value is **pinned at 1**
 * below and never defaulted from the library: `Embeddings` → `AsyncCaller`
 * defaults `maxRetries ?? 6` over p-retry's 1000 ms × factor-2 backoff with no
 * status filtering, which would stall a production failure 1–2 minutes before
 * the loud rejection (and deny a unit test its 5 s timeout). Neither seam
 * exists for an operator to set; both are internal.
 */
export interface EmbeddingInjects {
	fetch?: typeof fetch;
	maxRetries?: number;
}

/**
 * Build the EF the conf names, or `undefined` when there is nothing to build.
 *
 * Null-conf-safe and section-absent-safe: `null` means "no conf.yaml" and an
 * absent section means "not opted in" — both hand the layer ``undefined``, and
 * chroma's own `DefaultEmbeddingFunction` fallback applies exactly as it does
 * without this module. Construction contacts nothing (the chat-model
 * precedent): no network happens until a caller's first `generate`.
 *
 * The wrapper owns three invariants a slice-3/4 caller must never re-learn:
 *
 * - **The chroma batch contract, enforced.** `generate(texts)` returns exactly
 *   one vector per text — `vectors.length === texts.length` or a named throw.
 *   Neither engine checks width: chromadb validates count ONLY on the query
 *   path (`length !== 1`), and the add path pairs ids with vectors positionally
 *   for any width, so a short or reordered response from the server would
 *   silently misalign vectors against chunk ids — undetectable ingest
 *   corruption. The check lives here because this is the one seam this version
 *   owns.
 * - **Loud failure, cause preserved.** Transport failure rethrows naming the
 *   model and the resolved host (the lib's `localhost:11434` default, overridable
 *   by its own `OLLAMA_BASE_URL` mechanism — infra, never conf) — never an
 *   empty array or a bare wrapped message. There is no in-code fallback to
 *   another provider: the conf names the transport or the default applies.
 * - **The count-mismatch throw is not rewrapped.** It is *also* a generate
 *   failure, and the catch below would happily restyle it; the identity rethrow
 *   keeps the counts in the message instead.
 */
export function buildEmbeddingFunction(
	conf: ConfDefinition | null,
	inject?: EmbeddingInjects,
): EmbeddingFunction | undefined {
	const section = conf?.embeddings;
	if (!section) {
		return undefined; // chroma's DefaultEmbeddingFunction fallback applies, exactly as before this module existed
	}
	const embedder = new OllamaEmbeddings({
		model: section.model,
		// PINNED, not defaulted (see EmbeddingInjects for the budget this avoids).
		maxRetries: inject?.maxRetries ?? 1,
		fetch: inject?.fetch,
	});
	return {
		generate: async (texts: string[]) => {
			try {
				const vectors = await embedder.embedDocuments(texts);
				// The N-for-N invariant, owned HERE because neither engine checks it.
				if (vectors.length !== texts.length) {
					throw new Error(
						`Embedding count mismatch for model '${section.model}': ${vectors.length} vectors for ` +
							`${texts.length} texts — refusing to pair them against chunk ids; is ollama corrupting ` +
							"the response?",
					);
				}
				return vectors;
			} catch (cause) {
				if (cause instanceof Error && cause.message.startsWith("Embedding count mismatch")) {
					throw cause;
				}
				throw new Error(
					`Embedding failed for model '${section.model}' at '${embedder.baseUrl}' — is ollama running, ` +
						"and is the model pulled? (conf.yaml embeddings section)",
					{ cause },
				);
			}
		},
	};
}
