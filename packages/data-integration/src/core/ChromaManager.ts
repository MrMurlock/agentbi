import { ChromaClient } from "chromadb";
import type { Config } from "@/config/schema";
import type { DocumentReference, DocumentChunk, DocumentMetadata } from "@/types";

export class ChromaManager {
	private client: ChromaClient | null = null;
	private config: Config["chroma"];
	private initialized = false;

	constructor(config: Config["chroma"] | undefined = undefined) {
		this.config = config || {
			host: "localhost",
			port: 8000,
			tls: false,
		};
	}

	async initialize(): Promise<void> {
		if (this.initialized) {
			return;
		}

		try {
			this.client = new ChromaClient({
				path: `${this.config.tls ? "https" : "http"}://${this.config.host}:${this.config.port}`,
			});

			await this.client.heartbeat();
			this.initialized = true;
		} catch (error) {
			throw new Error(`Failed to initialize ChromaDB: ${error}`);
		}
	}

	async createCollection(name: string, metadata?: Record<string, unknown>): Promise<void> {
		if (!this.client) {
			throw new Error("ChromaDB not initialized");
		}

		try {
			await this.client.createCollection({
				name,
				metadata: metadata as Record<string, string | number | boolean | string[] | number[]>,
			});
		} catch (error) {
			throw new Error(`Failed to create collection: ${error}`);
		}
	}

	async getCollection(name: string) {
		if (!this.client) {
			throw new Error("ChromaDB not initialized");
		}

		try {
			return await this.client.getCollection({
				name,
			});
		} catch (error) {
			throw new Error(`Failed to get collection: ${error}`);
		}
	}

	async addDocuments(
		collectionName: string,
		documents: DocumentChunk[],
	): Promise<DocumentReference[]> {
		if (!this.client) {
			throw new Error("ChromaDB not initialized");
		}

		try {
			const collection = await this.getCollection(collectionName);

			const ids = documents.map(d => d.id);
			const texts = documents.map(d => d.content);
			const metadatas = documents.map(d => Object.fromEntries(Object.entries(d.metadata || {})));

			await collection.add({
				ids,
				documents: texts,
				metadatas,
			});

			return documents.map(d => ({
				id: d.id,
				source: "chroma",
				collection: collectionName,
				documentId: d.documentId,
				title: d.metadata?.documentTitle,
				metadata: d.metadata as DocumentMetadata,
			}));
		} catch (error) {
			throw new Error(`Failed to add documents: ${error}`);
		}
	}

	async queryDocuments(
		collectionName: string,
		queryTexts: string[],
		nResults = 10,
	): Promise<{
		ids: string[][];
		documents: string[][];
		metadatas: Record<string, unknown>[][];
		distances: number[][];
	}> {
		if (!this.client) {
			throw new Error("ChromaDB not initialized");
		}

		try {
			const collection = await this.getCollection(collectionName);
			const results = await collection.query({
				queryTexts,
				nResults,
			});

			return {
				ids: results.ids,
				documents: results.documents as string[][],
				metadatas: results.metadatas as Record<string, unknown>[][],
				distances: results.distances as number[][],
			};
		} catch (error) {
			throw new Error(`Failed to query documents: ${error}`);
		}
	}

	async deleteDocument(collectionName: string, documentId: string): Promise<void> {
		if (!this.client) {
			throw new Error("ChromaDB not initialized");
		}

		try {
			const collection = await this.getCollection(collectionName);
			await collection.delete({
				where: { documentId },
			});
		} catch (error) {
			throw new Error(`Failed to delete document: ${error}`);
		}
	}

	async listCollections(): Promise<string[]> {
		if (!this.client) {
			throw new Error("ChromaDB not initialized");
		}

		try {
			const collections = await this.client.listCollections();
			return collections.map(c => c.name);
		} catch (error) {
			throw new Error(`Failed to list collections: ${error}`);
		}
	}

	async deleteCollection(name: string): Promise<void> {
		if (!this.client) {
			throw new Error("ChromaDB not initialized");
		}

		try {
			await this.client.deleteCollection({
				name,
			});
		} catch (error) {
			throw new Error(`Failed to delete collection: ${error}`);
		}
	}

	async close(): Promise<void> {
		this.client = null;
		this.initialized = false;
	}

	isInitialized(): boolean {
		return this.initialized;
	}
}