export { chunkText, type DocumentChunkDraft } from "./chunker";
export { extractDocument, type ExtractedDocument } from "./text-extractor";

import type { IngestionConfig } from "../../config";
import type { DocumentMetadata, DocumentSource, IngestDocumentsOptions } from "../../kernel/types";
import { chunkText } from "./chunker";
import { extractDocument } from "./text-extractor";

export interface ProcessedDocument {
	chunks: { id: string; content: string; metadata: Record<string, unknown> }[];
}

/**
 * Full document pipeline: extraction -> chunking. Chunk ids are derived from
 * the collection, chunk text and position, so re-ingesting the same source
 * upserts deterministically instead of duplicating.
 *
 * `ingestion` is the package's own ingest configuration (the INGESTION_* env
 * values resolved by the facade); its values are the fallback half of the
 * option chains, so explicit per-call options still win.
 *
 * The metadata merge chain ends with the `source` stamp: extracted metadata,
 * then caller metadata (MINUS its `source` key, if any — see below), then chunk
 * positions, and LAST the caller's replace identity, `source.path` verbatim. The
 * stamp is authoritative — a caller-supplied `options.metadata.source` can never
 * survive the merge, so a mismatched stamping convention can never silently break
 * replace-by-source.
 */

/**
 * The caller's metadata on a COPY, with `source` removed. The strip is
 * unconditional (a pathless source has no stamp either): an inline blob must
 * never adopt a caller-supplied replace identity, because a later
 * `replaceSource` delete keyed on that value would match chunks of a blob that
 * has no file to replace. Spreading first keeps the caller's options object
 * unmutated — the value the module returns is metadata it renames, never a view
 * over the caller's argument.
 */
function withoutCallerSourceStamp(metadata: DocumentMetadata | undefined): Record<string, unknown> {
	if (metadata === undefined) {
		return {};
	}
	const copy: Record<string, unknown> = { ...metadata };
	delete copy.source;
	return copy;
}
export async function processDocumentSource(
	source: DocumentSource,
	options: IngestDocumentsOptions,
	collectionName: string,
	ingestion?: Pick<IngestionConfig, "chunkSize" | "chunkOverlap">,
): Promise<ProcessedDocument> {
	const extracted = await extractDocument(source);
	const chunkSize = options.chunkSize ?? ingestion?.chunkSize ?? 1000;
	const chunkOverlap = options.chunkOverlap ?? ingestion?.chunkOverlap ?? 200;
	const strategy = options.strategy ?? "paragraph";

	const drafts = chunkText(extracted.text, { size: chunkSize, overlap: chunkOverlap, strategy });
	return {
		chunks: drafts.map((draft) => ({
			id: `doc_${hashChunk(collectionName, draft.content, draft.index)}`,
			content: draft.content,
			metadata: {
				...extracted.metadata,
				...withoutCallerSourceStamp(options.metadata),
				chunk_index: draft.metadata.chunkIndex,
				total_chunks: draft.metadata.totalChunks,
				...(source.path !== undefined && source.path !== "" ? { source: source.path } : {}),
			},
		})),
	};
}

function hashChunk(collection: string, content: string, index: number): string {
	// Inline hash to avoid a circular import with the chroma engine module.
	let hash = 2166136261;
	const input = `${collection}#${index}#${content}`;
	for (let position = 0; position < input.length; position += 1) {
		hash ^= input.charCodeAt(position);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}
