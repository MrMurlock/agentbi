import pdfParse from "pdf-parse";
import type { UnstructuredSource } from "@/types";

export class TextExtractor {
	async extract(source: UnstructuredSource): Promise<string> {
		switch (source.type) {
			case "pdf":
				return await this.extractPDF(source);
			case "txt":
				return await this.extractText(source);
			case "md":
				return await this.extractMarkdown(source);
			case "doc":
			case "docx":
				throw new Error("DOC/DOCX not yet supported");
			default:
				throw new Error(`Unsupported file type: ${source.type}`);
		}
	}

	private async extractPDF(source: UnstructuredSource): Promise<string> {
		let buffer: Buffer;

		if (source.content) {
			buffer = Buffer.isBuffer(source.content) 
				? source.content 
				: Buffer.from(source.content);
		} else {
			const file = globalThis.Bun.file(source.path);
			buffer = Buffer.from(await file.arrayBuffer());
		}

		const data = await pdfParse(buffer);
		return data.text;
	}

	private async extractText(source: UnstructuredSource): Promise<string> {
		if (source.content) {
			return Buffer.isBuffer(source.content) 
				? source.content.toString("utf-8") 
				: source.content;
		}

		const file = globalThis.Bun.file(source.path);
		return await file.text();
	}

	private async extractMarkdown(source: UnstructuredSource): Promise<string> {
		return await this.extractText(source);
	}

	async extractMetadata(source: UnstructuredSource): Promise<{
		filename?: string;
		fileType: string;
		size?: number;
		createdAt?: string;
	}> {
		const metadata: {
			filename?: string;
			fileType: string;
			size?: number;
			createdAt?: string;
		} = {
			fileType: source.type,
		};

		if (!source.content && source.path) {
			const file = globalThis.Bun.file(source.path);
			metadata.filename = source.path.split("/").pop();
			metadata.size = file.size;
			metadata.createdAt = new Date(file.lastModified).toISOString();
		}

		return metadata;
	}
}