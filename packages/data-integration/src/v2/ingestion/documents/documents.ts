export { chunkText, type DocumentChunkDraft } from "./chunker";
export { extractDocument, type ExtractedDocument } from "./text-extractor";

import type { DocumentSource, IngestDocumentsOptions } from "../../kernel/types";
import { chunkText } from "./chunker";
import { extractDocument } from "./text-extractor";

export interface ProcessedDocument {
	chunks: { id: string; content: string; metadata: Record<string, unknown> }[];
}

/**
 * Full document pipeline: extraction -> chunking. Chunk ids are derived from
 * the collection, chunk text and position, so re-ingesting the same source
 * upserts deterministically instead of duplicating.
 */
export async function processDocumentSource(
	source: DocumentSource,
	options: IngestDocumentsOptions,
	collectionName: string,
): Promise<ProcessedDocument> {
	const extracted = await extractDocument(source);
	const chunkSize = options.chunkSize ?? 1000;
	const chunkOverlap = options.chunkOverlap ?? 200;
	const strategy = options.strategy ?? "paragraph";

	const drafts = chunkText(extracted.text, { size: chunkSize, overlap: chunkOverlap, strategy });
	return {
		chunks: drafts.map((draft) => ({
			id: `doc_${hashChunk(collectionName, draft.content, draft.index)}`,
			content: draft.content,
			metadata: {
				...extracted.metadata,
				...options.metadata,
				chunk_index: draft.metadata.chunkIndex,
				total_chunks: draft.metadata.totalChunks,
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
