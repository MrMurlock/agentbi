import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { chunkText } from "../ingestion/documents/chunker";
import { extractDocument } from "../ingestion/documents/text-extractor";
import { DataIntegration } from "../kernel/facade";
import { MemoryVectorStore } from "../engines/memory/vector-store";
import { ChromaVectorEngine } from "../engines/chroma/vector-engine";
import { IngestionError } from "../kernel/errors";
import { MemoryStructuredStore } from "../engines/memory/structured-store";

let dir: string;

afterEach(() => {
	if (dir) {
		rmSync(dir, { recursive: true, force: true });
	}
});

function buildPdf(lines: string[]): Buffer {
	const contents = `BT /F1 12 Tf 20 700 Td 16 TL ${lines
		.map((line, index) => `${index > 0 ? "0 -16 Td " : ""}(${line}) Tj`)
		.join(" ")} ET`;
	const objects = [
		"<</Type/Catalog/Pages 2 0 R>>",
		"<</Type/Pages/Kids[3 0 R]/Count 1>>",
		"<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
		`<</Length ${contents.length}>>stream\n${contents}\nendstream`,
		"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
	];
	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [];
	objects.forEach((body, index) => {
		offsets.push(pdf.length);
		pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xrefPosition = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (const offset of offsets) {
		pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefPosition}\n%%EOF\n`;
	return Buffer.from(pdf, "latin1");
}

describe("chunker strategies", () => {
	test("paragraph strategy accumulates whole paragraphs", () => {
		const chunks = chunkText("alpha one\n\nbeta two\n\ngamma three", {
			size: 12,
			overlap: 0,
			strategy: "paragraph",
		});
		expect(chunks[0]?.content).toBe("alpha one");
		expect(chunks[1]?.content).toBe("beta two");
		expect(chunks[2]?.content).toBe("gamma three");
		for (const chunk of chunks) {
			expect(chunk.metadata.totalChunks).toBe(3);
			expect(chunk.metadata.chunkIndex).toBe(chunk.index);
		}
	});

	test("sentence strategy splits on terminators", () => {
		const chunks = chunkText("First goes here. Second goes here too. Third!", {
			size: 20,
			overlap: 0,
			strategy: "sentence",
		});
		expect(chunks.length).toBeGreaterThanOrEqual(2);
		expect(chunks[0]?.content).toContain("First goes here");
	});

	test("token strategy slides windows with overlap", () => {
		const tokens = Array.from({ length: 10 }, (_, index) => `w${index}`);
		const chunks = chunkText(tokens.join(" "), { size: 4, overlap: 2, strategy: "token" });
		expect(chunks[0]?.content).toBe("w0 w1 w2 w3");
		expect(chunks[1]?.content).toBe("w2 w3 w4 w5");
	});

	test("fixed strategy produces char windows with overlap", () => {
		const chunks = chunkText("abcdefghij", { size: 4, overlap: 2, strategy: "fixed" });
		expect(chunks[0]?.content).toBe("abcd");
		expect(chunks[1]?.content).toBe("cdef");
	});

	test("empty text produces no chunks", () => {
		expect(chunkText("   \n\n  ", { size: 10, overlap: 0, strategy: "paragraph" })).toEqual([]);
	});
});

describe("document extraction", () => {
	test("txt content extracts directly", async () => {
		const extracted = await extractDocument({ type: "txt", content: "hello\n\nworld" });
		expect(extracted.text).toBe("hello\n\nworld");
		expect(extracted.metadata?.fileType).toBe("txt");
	});

	test("pdf fixture extracts text and file metadata", async () => {
		dir = mkdtempSync(join(tmpdir(), "di-pdf-"));
		const path = join(dir, "report.pdf");
		await Bun.write(path, buildPdf(["quarterly revenue report", "line two"]));
		const extracted = await extractDocument({ type: "pdf", path });
		expect(extracted.text).toContain("quarterly revenue report");
		expect(extracted.text).toContain("line two");
		expect(extracted.metadata?.fileType).toBe("pdf");
		expect(extracted.metadata?.filename).toBe("report.pdf");
	});

	test("pdf without a path is rejected", async () => {
		await expect(extractDocument({ type: "pdf" })).rejects.toBeInstanceOf(IngestionError);
	});
});

describe("facade: documents over the vector fake (no infra)", () => {
	function makeFacade(): { data: DataIntegration; vector: MemoryVectorStore } {
		dir = mkdtempSync(join(tmpdir(), "di-docs-"));
		const vector = new MemoryVectorStore();
		const data = new DataIntegration({
			engines: { vector, structured: new MemoryStructuredStore() },
		});
		return { data, vector };
	}

	test("ingestDocuments chunks, stores and returns document references", async () => {
		const { data } = makeFacade();
		try {
			const references = await data.ingestDocuments(
				{ type: "txt", content: "alpha beta\n\ngamma delta epsilon" },
				{ collection: "docs", chunkSize: 12, chunkOverlap: 0, strategy: "paragraph" },
			);
			expect(references.length).toBeGreaterThanOrEqual(2);
			for (const reference of references) {
				expect(reference.collection).toBe("docs");
				expect(reference.documentId.startsWith("doc_")).toBe(true);
				expect(reference.id).toBe(reference.documentId);
			}
			const search = await data.search("docs", "gamma delta", { nResults: 2 });
			expect(search.hits[0]?.content).toContain("gamma");
		} finally {
			await data.close();
		}
	});

	test("re-ingesting the same source upserts deterministically (no duplicates)", async () => {
		const { data } = makeFacade();
		try {
			const source = { type: "txt" as const, content: "stable content for upsert" };
			const first = await data.ingestDocuments(source, { collection: "docs" });
			const second = await data.ingestDocuments(source, { collection: "docs" });
			expect(second.map((reference) => reference.id)).toEqual(first.map((reference) => reference.id));
			const all = await data.search("docs", "stable content", { nResults: 10 });
			expect(all.hits).toHaveLength(1);
		} finally {
			await data.close();
		}
	});

	test("empty extraction is rejected", async () => {
		const { data } = makeFacade();
		try {
			await expect(
				data.ingestDocuments({ type: "txt", content: "   " }, { collection: "docs" }),
			).rejects.toBeInstanceOf(IngestionError);
		} finally {
			await data.close();
		}
	});
});

describe("chroma engine: custom embedding function (recording stub client)", () => {
	test("custom embedding function is passed to collections; absence falls back to default", async () => {
		const recorded: (unknown | undefined)[] = [];
		const stubCollection = { upsert: async () => {}, query: async () => ({ ids: [[]], documents: [[]] }) };
		const makeClient = () =>
			({
				getOrCreateCollection: async (args: { name: string; embeddingFunction?: unknown }) => {
					recorded.push(args.embeddingFunction);
					return stubCollection;
				},
				heartbeat: async () => 1,
			}) as never;

		const customFn = { generate: async (texts: string[]) => texts.map(() => [1, 2, 3]) } as never;
		const withCustom = new ChromaVectorEngine({ host: "localhost", port: 1, tls: false }, customFn, makeClient());
		await withCustom.ensureCollection("c1");
		expect(recorded[0]).toBe(customFn);
		await withCustom.close();

		const withoutCustom = new ChromaVectorEngine({ host: "localhost", port: 1, tls: false }, undefined, makeClient());
		await withoutCustom.ensureCollection("c2");
		expect(recorded[1]).toBeUndefined();
		await withoutCustom.close();
	});
});

describe("chroma engine: opt-in integration (real service)", () => {
	const chromaReachable = async (): Promise<boolean> =>
		fetch("http://localhost:8000/api/v2/heartbeat", { signal: AbortSignal.timeout(400) })
			.then(() => true)
			.catch(() => false);

	test("real chroma ingest + search round-trip", async () => {
		if (!(await chromaReachable())) {
			return; // skipped: Chroma service not running; asserted in integration verification (Task 11)
		}
		dir = mkdtempSync(join(tmpdir(), "di-chroma-"));
		const engine = new ChromaVectorEngine({ host: "localhost", port: 8000, tls: false }, undefined);
		try {
			await engine.initialize();
			const collection = `di_test_${Date.now()}`;
			const references = await engine.addDocuments(collection, [
				{ content: "inventory levels report" },
				{ content: "quarterly revenue report" },
			]);
			expect(references).toHaveLength(2);
			const search = await engine.search(collection, "revenue", { nResults: 2 });
			expect(search.hits[0]?.content).toContain("revenue");
		} finally {
			await engine.close();
		}
	});
});
