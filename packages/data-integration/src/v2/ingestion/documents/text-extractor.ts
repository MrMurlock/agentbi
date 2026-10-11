// The pdf-parse library ships no typings; this ambient declaration (src/v2/types/pdf-parse.d.ts)
// is the only statement of its shape, so it is referenced from the importing module — a tsconfig
// in any other package that compiles this file then also sees the declaration (the repo-root
// `bun run check-types` trip). Triple-slash directives are only parsed at the top of the file.
/// <reference path="../../types/pdf-parse.d.ts" />

// mammoth extracts the raw text layer of .docx (OOXML) files; pure JS, runs under Bun as-is.
import mammoth from "mammoth";

import { IngestionError } from "../../kernel/errors";
import type { DocumentMetadata, DocumentSource } from "../../kernel/types";

// Bypasses pdf-parse's debug entrypoint (which runs when the module has no parent).
import pdfParse from "pdf-parse/lib/pdf-parse.js";

export interface ExtractedDocument {
	text: string;
	metadata?: DocumentMetadata;
}

export async function extractDocument(source: DocumentSource): Promise<ExtractedDocument> {
	switch (source.type) {
		case "pdf":
			return extractPdf(source);
		case "txt":
		case "md":
			return extractText(source);
		case "docx":
			return extractDocx(source);
		default:
			throw new IngestionError(`Unsupported document source type "${String(source.type)}"`);
	}
}

async function extractText(source: DocumentSource): Promise<ExtractedDocument> {
	const content = source.content ?? (source.path ? await Bun.file(source.path).text() : undefined);
	if (content === undefined) {
		throw new IngestionError(`Document source of type "${source.type}" requires "path" or "content"`);
	}
	return { text: normalizeText(content), metadata: { fileType: source.type } };
}

interface PdfParseInfo {
	Author?: string;
	Title?: string;
	[key: string]: unknown;
}

interface PdfParseMetadata {
	creationDate?: Date;
	modDate?: Date;
	[key: string]: unknown;
}

async function extractPdf(source: DocumentSource): Promise<ExtractedDocument> {
	if (source.path === undefined || source.path === "") {
		throw new IngestionError('PDF source requires "path"');
	}
	let buffer: Buffer;
	try {
		buffer = Buffer.from(await Bun.file(source.path).arrayBuffer());
	} catch (error) {
		throw new IngestionError(`Failed to read PDF file "${source.path}"`, { cause: error });
	}
	try {
		const parsed = (await pdfParse(buffer)) as {
			text: string;
			info?: PdfParseInfo;
			metadata?: PdfParseMetadata | null;
		};
		const metadata: DocumentMetadata = {
			filename: source.path.split(/[\\/]/).pop(),
			fileType: "pdf",
			...(typeof parsed.info?.Author === "string" ? { author: parsed.info.Author } : {}),
			...(parsed.metadata?.creationDate instanceof Date
				? { createdAt: parsed.metadata.creationDate.toISOString() }
				: {}),
		};
		return { text: normalizeText(parsed.text), metadata };
	} catch (error) {
		if (error instanceof IngestionError) {
			throw error;
		}
		throw new IngestionError(`Failed to parse PDF "${source.path}"`, { cause: error });
	}
}

async function extractDocx(source: DocumentSource): Promise<ExtractedDocument> {
	if (source.path === undefined || source.path === "") {
		throw new IngestionError('DOCX source requires "path"');
	}
	let buffer: Buffer;
	try {
		buffer = Buffer.from(await Bun.file(source.path).arrayBuffer());
	} catch (error) {
		throw new IngestionError(`Failed to read DOCX file "${source.path}"`, { cause: error });
	}
	try {
		const result = await mammoth.extractRawText({ buffer });
		const metadata: DocumentMetadata = {
			filename: source.path.split(/[\\/]/).pop(),
			fileType: "docx",
		};
		return { text: normalizeText(result.value), metadata };
	} catch (error) {
		if (error instanceof IngestionError) {
			throw error;
		}
		throw new IngestionError(`Failed to parse DOCX "${source.path}"`, { cause: error });
	}
}

function normalizeText(text: string): string {
	return text.replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim();
}
