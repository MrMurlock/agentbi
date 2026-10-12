import { ChromaClient, ChromaNotFoundError, type Collection, type EmbeddingFunction, type Metadata, type Where, type WhereDocument } from "chromadb";
import { DefaultEmbeddingFunction } from "@chroma-core/default-embed";
import type { VectorStore } from "../../kernel/ports";
import type { VectorEngineConfig } from "../../config";
import type {
	DocumentReference,
	VectorDocument,
	VectorSearchHit,
	VectorSearchOptions,
	VectorSearchResult,
} from "../../kernel/types";
import { InitializationError, OperationError } from "../../kernel/errors";
import { createHash } from "node:crypto";

export type { EmbeddingFunction } from "chromadb";

export function chunkId(collection: string, content: string, index: number, totalPass: number): string {
	const hash = createHash("sha256").update(`${collection}#${totalPass}#${index}#${content}`).digest("hex").slice(0, 16);
	return `doc_${hash}`;
}

function sanitizeMetadata(metadata: Record<string, unknown> | undefined): Metadata | undefined {
	if (!metadata) {
		return undefined;
	}
	const sanitized: Record<string, string | number | boolean> = {};
	for (const [key, value] of Object.entries(metadata)) {
		if (value === null || value === undefined) {
			continue;
		}
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			sanitized[key] = value;
		} else if (Array.isArray(value)) {
			sanitized[key] = value.map((entry) => String(entry)).join(",");
		} else if (typeof value === "object") {
			sanitized[key] = JSON.stringify(value);
		} else {
			sanitized[key] = String(value);
		}
	}
	return sanitized;
}

export class ChromaVectorEngine implements VectorStore {
	private client: ChromaClient | null = null;
	private collections = new Map<string, Collection>();
	private defaultEmbedding: EmbeddingFunction | undefined;

	/**
	 * Embedding ownership (spec FR-22): a custom function is used as-is; without
	 * one, chroma's official default (ONNX MiniLM via @chroma-core/default-embed)
	 * is the fallback — chroma 3.5 no longer ships one built in.
	 */
	private embedding(): EmbeddingFunction | undefined {
		return this.embeddingFunction ?? this.defaultEmbedding;
	}

	constructor(
		private readonly config: VectorEngineConfig,
		private readonly embeddingFunction: EmbeddingFunction | undefined,
		client?: ChromaClient,
	) {
		if (client !== undefined) {
			this.client = client;
		}
	}

	async initialize(): Promise<void> {
		if (this.client) {
			return;
		}
		try {
			this.client = new ChromaClient({
				host: this.config.host,
				port: this.config.port,
				ssl: this.config.tls,
			});
			await this.client.heartbeat();
			if (this.embeddingFunction === undefined) {
				this.defaultEmbedding = new DefaultEmbeddingFunction() as unknown as EmbeddingFunction;
			}
		} catch (error) {
			this.client = null;
			throw new InitializationError(
				`Failed to initialize Chroma engine at ${this.config.host}:${this.config.port}`,
				{ cause: error },
			);
		}
	}

	private async collection(name: string): Promise<Collection> {
		const cached = this.collections.get(name);
		if (cached) {
			return cached;
		}
		const client = this.client;
		if (!client) {
			throw new InitializationError("Chroma engine is not initialized");
		}
		const embedding = this.embedding();
		const collection = await client.getOrCreateCollection({
			name,
			...(embedding !== undefined ? { embeddingFunction: embedding } : {}),
		});
		this.collections.set(name, collection);
		return collection;
	}

	/**
	 * Resolves an EXISTING collection via client.getCollection, which chromadb
	 * documents as throwing when the collection is missing (ChromaNotFoundError,
	 * its 404 mapping). Deliberately different from `collection()`: resolving a
	 * collection for a read (search/delete) must not CREATE an empty one.
	 */
	private async existingCollection(name: string): Promise<Collection> {
		const cached = this.collections.get(name);
		if (cached) {
			return cached;
		}
		const client = this.client;
		if (!client) {
			throw new InitializationError("Chroma engine is not initialized");
		}
		const embedding = this.embedding();
		return client.getCollection({
			name,
			...(embedding !== undefined ? { embeddingFunction: embedding } : {}),
		});
	}

	async ensureCollection(name: string): Promise<void> {
		await this.collection(name);
	}

	async addDocuments(collectionName: string, documents: VectorDocument[]): Promise<DocumentReference[]> {
		const collection = await this.collection(collectionName);
		const ids: string[] = [];
		const contents: string[] = [];
		const metadatas: Metadata[] = [];

		for (let index = 0; index < documents.length; index += 1) {
			const document = documents[index];
			if (!document) {
				continue;
			}
			ids.push(document.id ?? chunkId(collectionName, document.content, index, documents.length));
			contents.push(document.content);
			const metadata = sanitizeMetadata(document.metadata);
			if (metadata) {
				metadatas.push(metadata);
			}
		}

		if (ids.length === 0) {
			return [];
		}

		await collection.upsert({
			ids,
			documents: contents,
			...(metadatas.length === ids.length ? { metadatas } : {}),
		});

		return ids.map((id, index) => ({
			id,
			collection: collectionName,
			documentId: id,
			metadata: documents[index]?.metadata as DocumentReference["metadata"],
		}));
	}

	async search(collectionName: string, query: string, options: VectorSearchOptions): Promise<VectorSearchResult> {
		// Engine parity with the memory store: a search on an unknown collection
		// rejects instead of silently creating an empty one.
		let collection: Collection;
		try {
			collection = await this.existingCollection(collectionName);
		} catch (error) {
			if (isChromaNotFoundError(error)) {
				throw new OperationError(`Unknown collection "${collectionName}"`);
			}
			throw error;
		}
		const result = await collection.query({
			queryTexts: [query],
			nResults: options.nResults ?? 10,
			// Filters are passthrough structures from the caller (chroma Where/WhereDocument shape).
			...(options.where !== undefined ? { where: options.where as Where } : {}),
			...(options.whereDocument !== undefined ? { whereDocument: options.whereDocument as WhereDocument } : {}),
		});

		const hits: VectorSearchHit[] = [];
		const ids = result.ids[0] ?? [];
		const documents = result.documents?.[0] ?? [];
		const metadatas = result.metadatas?.[0] ?? [];
		const distances = result.distances?.[0] ?? [];
		for (let index = 0; index < ids.length; index += 1) {
			const id = ids[index];
			if (id === undefined) {
				continue;
			}
			const distance = distances[index];
			hits.push({
				documentId: id,
				content: documents[index] ?? "",
				score: typeof distance === "number" ? Math.max(0, 1 - distance) : 0,
				metadata: metadatas[index] as VectorSearchHit["metadata"],
			});
		}
		return { hits };
	}

	/**
	 * Deletes chunks whose metadata matches the flat equality `where`, keeping
	 * the engine translation of the filter inside the adapter. Collection
	 * resolution is getCollection-based, and only ChromaNotFoundError (the 404
	 * mapping for a missing collection) reads as "0 deleted" — before any count
	 * is taken — while a transient connection error or any other failure has to
	 * propagate, never masquerade as a successful zero-count.
	 *
	 * The return is the ARITHMETIC DELTA of count() around the delete: the
	 * deployed compose server is 1.0.0, whose `/delete` returns `{}` with no
	 * count on the wire, so the client's own `deleted ?? 0` always reports 0
	 * (even on real deletions). The delta is the only honest number; it races
	 * only under concurrent writers (a row inserted between the two counts).
	 *
	 * An EMPTY `where` is rejected with a uniform OperationError BEFORE collection
	 * resolution and any store effect: chromadb 3.5's own client already refuses a
	 * zero-key where (its `validateWhere` throws on key count != 1), but only after
	 * this adapter has resolved the collection and paid one count() round-trip,
	 * with the failure outside this package's error taxonomy. Guarding here makes
	 * the seam uniformly typed with zero wasted round-trips.
	 */
	async deleteDocuments(collectionName: string, where: Record<string, string | number | boolean>): Promise<number> {
		if (Object.keys(where).length === 0) {
			throw new OperationError(
				"deleteDocuments requires a non-empty where: an empty filter would match every metadata-bearing document (delete-all hazard)",
			);
		}
		let collection: Collection;
		try {
			collection = await this.existingCollection(collectionName);
		} catch (error) {
			if (isChromaNotFoundError(error)) {
				return 0;
			}
			throw error;
		}
		const countBefore = await collection.count();
		await collection.delete({ where: where as Where });
		const countAfter = await collection.count();
		// Deletion lowers the collection count; the honest number is the drop.
		return Math.max(0, countBefore - countAfter);
	}

	async status(): Promise<boolean> {
		if (!this.client) {
			return false;
		}
		try {
			await this.client.heartbeat();
			return true;
		} catch {
			return false;
		}
	}

	async close(): Promise<void> {
		this.collections.clear();
		this.client = null;
	}
}

function isChromaNotFoundError(error: unknown): boolean {
	return error instanceof ChromaNotFoundError;
}
