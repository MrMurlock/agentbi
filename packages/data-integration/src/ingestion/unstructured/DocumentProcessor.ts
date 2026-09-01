import { TextExtractor } from "./TextExtractor";
import { Chunker } from "./Chunker";
import type { UnstructuredSource, UnstructuredIngestionOptions, DocumentChunk, DocumentMetadata } from "@/types";

export class DocumentProcessor {
	private textExtractor: TextExtractor;
	private chunker: Chunker;

	constructor(chunkSize = 1000, chunkOverlap = 200) {
		this.textExtractor = new TextExtractor();
		this.chunker = new Chunker(chunkSize, chunkOverlap);
	}

	async process(
		source: UnstructuredSource,
		options: UnstructuredIngestionOptions = {},
	): Promise<{
		chunks: DocumentChunk[];
		metadata: DocumentMetadata;
	}> {
		const text = await this.textExtractor.extract(source);
		const baseMetadata = await this.textExtractor.extractMetadata(source);

		if (options.chunkSize) {
			this.chunker.setChunkSize(options.chunkSize);
		}
		if (options.chunkOverlap) {
			this.chunker.setChunkOverlap(options.chunkOverlap);
		}
		if (options.chunkingStrategy) {
			this.chunker.setStrategy(options.chunkingStrategy);
		}

		const documentId = this.generateDocumentId(source);
		const chunks = this.chunker.chunk(documentId, text, {
			documentTitle: baseMetadata.filename,
			documentType: baseMetadata.fileType,
		});

		const metadata: DocumentMetadata = {
			...baseMetadata,
			...options.customMetadata,
			language: this.detectLanguage(text),
		};

		return { chunks, metadata };
	}

	private generateDocumentId(source: UnstructuredSource): string {
		if (source.path) {
			const filename = source.path.split("/").pop() || "unknown";
			return `doc_${filename}_${Date.now()}`;
		}
		return `doc_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
	}

	private detectLanguage(text: string): string {
		const sample = text.slice(0, 1000).toLowerCase();
		
		const spanishPatterns = /[áéíóúñ¿¡]/;
		const englishPatterns = /[a-z]+ing |[a-z]+tion |[a-z]+ment /;

		if (spanishPatterns.test(sample)) {
			return "es";
		}
		if (englishPatterns.test(sample)) {
			return "en";
		}

		return "unknown";
	}

	cleanText(text: string): string {
		return text
			.replace(/\s+/g, " ")
			.replace(/\n\s*\n/g, "\n\n")
			.trim();
	}

	extractStructuredInfo(text: string): {
		emails?: string[];
		phones?: string[];
		dates?: string[];
		urls?: string[];
	} {
		const result: {
			emails?: string[];
			phones?: string[];
			dates?: string[];
			urls?: string[];
		} = {};

		const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
		const phoneRegex = /\+?[\d\s-]{10,}/g;
		const dateRegex = /\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4}/g;
		const urlRegex = /https?:\/\/[^\s]+/g;

		const emails = text.match(emailRegex);
		const phones = text.match(phoneRegex);
		const dates = text.match(dateRegex);
		const urls = text.match(urlRegex);

		if (emails) result.emails = [...new Set(emails)];
		if (phones) result.phones = [...new Set(phones)];
		if (dates) result.dates = [...new Set(dates)];
		if (urls) result.urls = [...new Set(urls)];

		return result;
	}
}