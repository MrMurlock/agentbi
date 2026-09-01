import type {
	DocumentOperations,
	DocumentReference,
	DocumentChunk,
	DocumentMetadata,
	DocumentSearchResult,
	SearchOptions,
} from "@/types";
import type { ChromaManager } from "@/core";

export class ChromaDocumentOperations implements DocumentOperations {
	private chromaManager: ChromaManager;

	constructor(chromaManager: ChromaManager) {
		this.chromaManager = chromaManager;
	}

	async search(
		collection: string,
		query: string,
		options: SearchOptions = {},
	): Promise<DocumentSearchResult[]> {
		const nResults = options.nResults || 10;
		const queryTexts = [query];

		const results = await this.chromaManager.queryDocuments(
			collection,
			queryTexts,
			nResults,
		);

		return this.formatSearchResults(collection, results);
	}

	async getDocument(reference: DocumentReference): Promise<DocumentChunk[]> {
		const collection = await this.chromaManager.getCollection(reference.collection);
		
		const results = await collection.get({
			where: { documentId: reference.documentId },
		});

		return results.documents.map((doc, index) => ({
			id: results.ids[index] || `chunk_${index}`,
			documentId: reference.documentId,
			content: doc || "",
			index,
			metadata: results.metadatas[index] as any,
		}));
	}

	async getDocumentMetadata(reference: DocumentReference): Promise<DocumentMetadata> {
		const chunks = await this.getDocument(reference);
		
		if (chunks.length === 0) {
			throw new Error("Document not found");
		}

		return chunks[0].metadata as DocumentMetadata;
	}

	async addDocuments(
		collection: string,
		documents: DocumentChunk[],
	): Promise<DocumentReference[]> {
		return await this.chromaManager.addDocuments(collection, documents);
	}

	async deleteDocument(reference: DocumentReference): Promise<void> {
		await this.chromaManager.deleteDocument(reference.collection, reference.documentId);
	}

	async createCollection(name: string, metadata?: Record<string, unknown>): Promise<void> {
		await this.chromaManager.createCollection(name, metadata);
	}

	async listCollections(): Promise<string[]> {
		return await this.chromaManager.listCollections();
	}

	async deleteCollection(name: string): Promise<void> {
		await this.chromaManager.deleteCollection(name);
	}

	private formatSearchResults(
		collection: string,
		results: {
			ids: string[][];
			documents: string[][];
			metadatas: Record<string, unknown>[][];
			distances: number[][];
		},
	): DocumentSearchResult[] {
		const searchResults: DocumentSearchResult[] = [];

		if (!results.ids[0] || results.ids[0].length === 0) {
			return searchResults;
		}

		for (let i = 0; i < results.ids[0].length; i++) {
		 const chunkId = results.ids[0][i] || `chunk_${i}`;
		 const content = results.documents[0][i] || "";
		 const metadata = results.metadatas[0][i] as unknown as DocumentChunk["metadata"];
		 const score = results.distances[0][i] || 0;

		 const documentId = (metadata as any)?.documentId || chunkId.split("_chunk_")[0];

		 const documentReference: DocumentReference = {
			 id: documentId,
			 source: "chroma",
			 collection,
			 documentId,
			 title: (metadata as any)?.documentTitle,
			 metadata: metadata as unknown as DocumentMetadata,
		 };

		 const chunk: DocumentChunk = {
			 id: chunkId,
			 documentId,
			 content,
			 index: (metadata as any)?.chunkIndex || 0,
			 metadata,
		 };

		 searchResults.push({
			 document: documentReference,
			 chunks: [chunk],
			 scores: [score],
			 metadata: metadata as unknown as DocumentMetadata,
		 });
		}

		return searchResults;
	}
}