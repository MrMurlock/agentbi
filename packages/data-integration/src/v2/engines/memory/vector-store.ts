import type {
	DocumentReference,
	VectorDocument,
	VectorSearchHit,
	VectorSearchOptions,
	VectorSearchResult,
} from "../../kernel/types";
import { OperationError } from "../../kernel/errors";
import type { VectorStore } from "../../kernel/ports";

interface StoredDocument {
	content: string;
	metadata?: Record<string, unknown>;
}

function tokenize(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((token) => token.length > 0);
}

/**
 * In-memory vector store fake with deterministic token-overlap scoring.
 * Records whether a custom search embedding path was used (for adapter tests).
 */
export class MemoryVectorStore implements VectorStore {
	private collections = new Map<string, Map<string, StoredDocument>>();
	private sequence = 0;
	customEmbeddingUsed = false;

	private collection(name: string): Map<string, StoredDocument> {
		const existing = this.collections.get(name);
		if (!existing) {
			throw new OperationError(`Unknown collection "${name}"`);
		}
		return existing;
	}

	async ensureCollection(name: string): Promise<void> {
		if (!this.collections.has(name)) {
			this.collections.set(name, new Map());
		}
	}

	async addDocuments(collection: string, documents: VectorDocument[]): Promise<DocumentReference[]> {
		await this.ensureCollection(collection);
		const bucket = this.collection(collection);
		const references: DocumentReference[] = [];

		for (const document of documents) {
			this.sequence += 1;
			const id = document.id ?? `doc_${this.sequence}`;
			bucket.set(id, { content: document.content, metadata: document.metadata });
			references.push({
				id,
				collection,
				documentId: id,
				metadata: document.metadata as DocumentReference["metadata"],
			});
		}

		return references;
	}

	async search(collection: string, query: string, options: VectorSearchOptions): Promise<VectorSearchResult> {
		this.customEmbeddingUsed = true;
		const bucket = this.collection(collection);
		const queryTokens = new Set(tokenize(query));

		const hits: VectorSearchHit[] = [];
		for (const [documentId, stored] of bucket) {
			const documentTokens = tokenize(stored.content);
			const matched = documentTokens.filter((token) => queryTokens.has(token)).length;
			const score = queryTokens.size === 0 ? 0 : matched / documentTokens.length;
			hits.push({ documentId, content: stored.content, score, metadata: stored.metadata });
		}

		hits.sort((left, right) => right.score - left.score || left.documentId.localeCompare(right.documentId));

		const limit = options.nResults ?? 10;
		return { hits: hits.slice(0, limit) };
	}

	async status(): Promise<boolean> {
		return true;
	}

	async close(): Promise<void> {
		this.collections.clear();
	}
}
