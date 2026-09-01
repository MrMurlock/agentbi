export interface DocumentReference {
	id: string;
	source: "chroma";
	collection: string;
	documentId: string;
	title?: string;
	metadata?: DocumentMetadata;
}

export interface DocumentMetadata {
	filename?: string;
	fileType?: string;
	author?: string;
	createdAt?: string;
	updatedAt?: string;
	size?: number;
	language?: string;
	tags?: string[];
	customFields?: Record<string, unknown>;
}

export interface DocumentChunk {
	id: string;
	documentId: string;
	content: string;
	index: number;
	metadata?: ChunkMetadata;
}

export interface ChunkMetadata {
	documentTitle?: string;
	documentType?: string;
	chunkIndex: number;
	totalChunks: number;
	startPosition?: number;
	endPosition?: number;
	tokens?: number;
	customFields?: Record<string, unknown>;
	documentId?: string;
}

export interface DocumentSearchResult {
	document: DocumentReference;
	chunks: DocumentChunk[];
	scores: number[];
	metadata?: DocumentMetadata;
}

export interface SearchOptions {
	nResults?: number;
	where?: Record<string, unknown>;
	whereDocument?: Record<string, unknown>;
	include?: ("documents" | "embeddings" | "metadatas" | "distances")[];
}

export interface DocumentOperations {
	search(
		collection: string,
		query: string,
		options?: SearchOptions,
	): Promise<DocumentSearchResult[]>;

	getDocument(
		reference: DocumentReference,
	): Promise<DocumentChunk[]>;

	getDocumentMetadata(
		reference: DocumentReference,
	): Promise<DocumentMetadata>;

	addDocuments(
		collection: string,
		documents: DocumentChunk[],
	): Promise<DocumentReference[]>;

	deleteDocument(
		reference: DocumentReference,
	): Promise<void>;
}
