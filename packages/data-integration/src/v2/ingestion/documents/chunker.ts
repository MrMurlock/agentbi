import type { ChunkingStrategy } from "../../kernel/types";

export interface DocumentChunkDraft {
	content: string;
	index: number;
	metadata: { chunkIndex: number; totalChunks: number };
}

function splitParagraphs(text: string): string[] {
	return text
		.split(/\n\s*\n/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

function splitSentences(text: string): string[] {
	return text
		.split(/(?<=[.!?])\s+/)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

function splitTokens(text: string): string[] {
	return text.split(/\s+/).filter((part) => part.length > 0);
}

/**
 * Chunks text into overlapping pieces under the configured size.
 * - paragraph / sentence: accumulate whole units; the next chunk starts with the
 *   last `overlap` units of the previous one.
 * - token: sliding window of `size` tokens with `overlap`-token overlap.
 * - fixed: character windows of `size` with `overlap`-character overlap.
 */
export function chunkText(
	text: string,
	options: { size: number; overlap: number; strategy: ChunkingStrategy },
): DocumentChunkDraft[] {
	const size = Math.max(1, options.size);
	const overlap = Math.min(Math.max(0, options.overlap), size - 1);

	if (options.strategy === "fixed") {
		return windows(splitFixed(text, size).flatMap((unit) => splitFixedWindows(text, size, overlap)));
	}
	if (options.strategy === "token") {
		return windows(tokenWindows(splitTokens(text), size, overlap));
	}

	const units = options.strategy === "paragraph" ? splitParagraphs(text) : splitSentences(text);
	const contents: string[] = [];
	let current: string[] = [];
	let currentLength = 0;

	const push = (parts: string[]) => {
		contents.push(parts.join(" "));
	};
	const tailUnits = (): string[] => current.slice(Math.max(0, current.length - overlap));

	for (const unit of units) {
		if (currentLength + unit.length + 1 > size && current.length > 0) {
			push(current);
			current = overlap > 0 ? tailUnits() : [];
			currentLength = current.join(" ").length;
		}
		current.push(unit);
		currentLength += unit.length + 1;
	}
	if (current.length > 0) {
		push(current);
	}

	return windows(contents);
}

function windows(contents: string[]): DocumentChunkDraft[] {
	const drafts = contents
		.map((content) => content.trim())
		.filter((content) => content.length > 0)
		.map((content, index) => ({
			content,
			index,
			metadata: { chunkIndex: index, totalChunks: 0 },
		}));
	const totalChunks = drafts.length;
	return drafts.map((draft) => ({ ...draft, metadata: { ...draft.metadata, totalChunks } }));
}

function tokenWindows(tokens: string[], size: number, overlap: number): string[] {
	const contents: string[] = [];
	let start = 0;
	while (start < tokens.length) {
		const slice = tokens.slice(start, start + size);
		if (slice.length > 0) {
			contents.push(slice.join(" "));
		}
		if (start + size >= tokens.length) {
			break;
		}
		start += size - overlap;
	}
	return contents;
}

function splitFixed(text: string, size: number): string[] {
	const units: string[] = [];
	for (let position = 0; position < text.length; position += size) {
		const unit = text.slice(position, position + size).trim();
		if (unit.length > 0) {
			units.push(unit);
		}
	}
	return units;
}

function splitFixedWindows(text: string, size: number, overlap: number): string[] {
	const contents: string[] = [];
	const step = Math.max(1, size - overlap);
	for (let position = 0; position < text.length; position += step) {
		const window = text.slice(position, position + size).trim();
		if (window.length > 0) {
			contents.push(window);
		}
		if (position + size >= text.length) {
			break;
		}
	}
	return contents;
}
