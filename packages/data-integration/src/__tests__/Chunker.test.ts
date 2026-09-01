import { describe, it, expect } from "bun:test";
import { Chunker } from "../ingestion/unstructured/Chunker.js";

describe("Chunker", () => {
	it("should chunk text by paragraph", () => {
		const chunker = new Chunker(100, 20, "paragraph");
		const text = "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.";
		
		const chunks = chunker.chunk("doc1", text);

		expect(chunks.length).toBeGreaterThan(0);
		expect(chunks[0].documentId).toBe("doc1");
		expect(chunks[0].content).toContain("First paragraph");
	});

	it("should chunk text by sentence", () => {
		const chunker = new Chunker(50, 10, "sentence");
		const text = "First sentence. Second sentence. Third sentence.";
		
		const chunks = chunker.chunk("doc2", text);

		expect(chunks.length).toBeGreaterThan(0);
		expect(chunks.every(chunk => chunk.documentId === "doc2")).toBe(true);
	});

	it("should chunk text by fixed size", () => {
		const chunker = new Chunker(20, 5, "fixed");
		const text = "This is a longer text that should be split into multiple chunks.";
		
		const chunks = chunker.chunk("doc3", text);

		expect(chunks.length).toBeGreaterThan(1);
	});

	it("should include chunk metadata", () => {
		const chunker = new Chunker(100, 20);
		const text = "Sample text for chunking.";
		
		const chunks = chunker.chunk("doc4", text);

		expect(chunks[0].metadata).toBeDefined();
		expect(chunks[0].metadata?.chunkIndex).toBe(0);
		expect(chunks[0].metadata?.totalChunks).toBe(chunks.length);
	});

	it("should handle empty text", () => {
		const chunker = new Chunker(100, 20);
		const text = "";
		
		const chunks = chunker.chunk("doc5", text);

		expect(chunks).toHaveLength(0);
	});
});