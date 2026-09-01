import type { DocumentChunk, ChunkMetadata } from "@/types";

export class Chunker {
	private chunkSize: number;
	private chunkOverlap: number;
	private strategy: "paragraph" | "sentence" | "token" | "fixed";

	constructor(
		chunkSize = 1000,
		chunkOverlap = 200,
		strategy: "paragraph" | "sentence" | "token" | "fixed" = "paragraph",
	) {
		this.chunkSize = chunkSize;
		this.chunkOverlap = chunkOverlap;
		this.strategy = strategy;
	}

	chunk(
		documentId: string,
		content: string,
		metadata?: Partial<ChunkMetadata>,
	): DocumentChunk[] {
		switch (this.strategy) {
			case "paragraph":
				return this.chunkByParagraph(documentId, content, metadata);
			case "sentence":
				return this.chunkBySentence(documentId, content, metadata);
			case "token":
				return this.chunkByToken(documentId, content, metadata);
			case "fixed":
				return this.chunkByFixed(documentId, content, metadata);
			default:
				return this.chunkByParagraph(documentId, content, metadata);
		}
	}

	private chunkByParagraph(
		documentId: string,
		content: string,
		metadata?: Partial<ChunkMetadata>,
	): DocumentChunk[] {
		const paragraphs = content.split(/\n\s*\n/);
		const chunks: DocumentChunk[] = [];
		let currentChunk = "";
		let chunkIndex = 0;

		for (const paragraph of paragraphs) {
			const trimmedParagraph = paragraph.trim();
			if (!trimmedParagraph) continue;

			if (currentChunk.length + trimmedParagraph.length > this.chunkSize && currentChunk.length > 0) {
				chunks.push(this.createChunk(documentId, currentChunk, chunkIndex, paragraphs.length, metadata));
				chunkIndex++;
				currentChunk = trimmedParagraph;
			} else {
				currentChunk += (currentChunk ? "\n\n" : "") + trimmedParagraph;
			}
		}

		if (currentChunk) {
			chunks.push(this.createChunk(documentId, currentChunk, chunkIndex, paragraphs.length, metadata));
		}

		return chunks;
	}

	private chunkBySentence(
		documentId: string,
		content: string,
		metadata?: Partial<ChunkMetadata>,
	): DocumentChunk[] {
		const sentences = content.match(/[^.!?]+[.!?]+/g) || [content];
		const chunks: DocumentChunk[] = [];
		let currentChunk = "";
		let chunkIndex = 0;

		for (const sentence of sentences) {
			const trimmedSentence = sentence.trim();
			if (!trimmedSentence) continue;

			if (currentChunk.length + trimmedSentence.length > this.chunkSize && currentChunk.length > 0) {
				chunks.push(this.createChunk(documentId, currentChunk, chunkIndex, sentences.length, metadata));
				chunkIndex++;
				currentChunk = trimmedSentence;
			} else {
				currentChunk += (currentChunk ? " " : "") + trimmedSentence;
			}
		}

		if (currentChunk) {
			chunks.push(this.createChunk(documentId, currentChunk, chunkIndex, sentences.length, metadata));
		}

		return chunks;
	}

	private chunkByToken(
		documentId: string,
		content: string,
		metadata?: Partial<ChunkMetadata>,
	): DocumentChunk[] {
		const tokens = content.split(/\s+/);
		const chunks: DocumentChunk[] = [];
		let chunkIndex = 0;
		let startIndex = 0;

		while (startIndex < tokens.length) {
			const endIndex = Math.min(startIndex + this.chunkSize, tokens.length);
			const chunkTokens = tokens.slice(startIndex, endIndex);
			const chunkContent = chunkTokens.join(" ");

			chunks.push(this.createChunk(
				documentId,
				chunkContent,
				chunkIndex,
				Math.ceil(tokens.length / this.chunkSize),
				metadata,
			));

			startIndex = endIndex - Math.floor(this.chunkOverlap / 4);
			chunkIndex++;
		}

		return chunks;
	}

	private chunkByFixed(
		documentId: string,
		content: string,
		metadata?: Partial<ChunkMetadata>,
	): DocumentChunk[] {
		const chunks: DocumentChunk[] = [];
		const totalChunks = Math.ceil(content.length / (this.chunkSize - this.chunkOverlap));

		for (let i = 0; i < totalChunks; i++) {
			const start = i * (this.chunkSize - this.chunkOverlap);
			const end = Math.min(start + this.chunkSize, content.length);
			const chunkContent = content.slice(start, end);

			chunks.push(this.createChunk(documentId, chunkContent, i, totalChunks, metadata));
		}

		return chunks;
	}

	private createChunk(
		documentId: string,
		content: string,
		chunkIndex: number,
		totalChunks: number,
		metadata?: Partial<ChunkMetadata>,
	): DocumentChunk {
		const chunkMetadata: ChunkMetadata = {
			...metadata,
			chunkIndex,
			totalChunks,
			tokens: this.estimateTokens(content),
		};

		return {
			id: `${documentId}_chunk_${chunkIndex}`,
			documentId,
			content,
			index: chunkIndex,
			metadata: chunkMetadata,
		};
	}

	private estimateTokens(text: string): number {
		return Math.ceil(text.length / 4);
	}

	setChunkSize(size: number): void {
		this.chunkSize = size;
	}

	setChunkOverlap(overlap: number): void {
		this.chunkOverlap = overlap;
	}

	setStrategy(strategy: "paragraph" | "sentence" | "token" | "fixed"): void {
		this.strategy = strategy;
	}
}