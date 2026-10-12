import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { ChromaClient, ChromaNotFoundError } from "chromadb";
import JSZip from "jszip";
import { chunkText } from "../ingestion/documents/chunker";
import { extractDocument } from "../ingestion/documents/text-extractor";
import { processDocumentSource } from "../ingestion/documents/documents";
import { DataIntegration } from "../kernel/facade";
import { MemoryVectorStore } from "../engines/memory/vector-store";
import { ChromaVectorEngine } from "../engines/chroma/vector-engine";
import { IngestionError, OperationError } from "../kernel/errors";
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

/**
 * Synthetic .docx built with jszip (mammoth's own dependency): the OPC package
 * wrapper plus word/document.xml with two text paragraphs. Kept in-test so the
 * fixture is committed size-zero and still exercises the real mammoth path
 * under Bun — this test is the locked mammoth-under-Bun smoke.
 */
async function buildDocx(lines: string[]): Promise<Buffer> {
	const zip = new JSZip();
	zip.file(
		"[Content_Types].xml",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
	);
	zip.folder("_rels")?.file(
		".rels",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
	);
	zip.folder("word")?.file(
		"document.xml",
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines
			.map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`)
			.join("")}</w:body></w:document>`,
	);
	return zip.generateAsync({ type: "nodebuffer" });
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

	test("docx fixture extracts text via mammoth (the Bun smoke)", async () => {
		dir = mkdtempSync(join(tmpdir(), "di-docx-"));
		const path = join(dir, "report.docx");
		await Bun.write(path, await buildDocx(["quarterly revenue breakdown", "warehouse inventory levels"]));
		const extracted = await extractDocument({ type: "docx", path });
		expect(extracted.text).toContain("quarterly revenue breakdown");
		expect(extracted.text).toContain("warehouse inventory levels");
		expect(extracted.metadata?.fileType).toBe("docx");
		expect(extracted.metadata?.filename).toBe("report.docx");
	});

	test("docx without a path is rejected", async () => {
		await expect(extractDocument({ type: "docx" })).rejects.toBeInstanceOf(IngestionError);
	});

	test("corrupt docx is a per-file IngestionError", async () => {
		dir = mkdtempSync(join(tmpdir(), "di-docx-bad-"));
		const path = join(dir, "broken.docx");
		await Bun.write(path, Buffer.from("this is not a zip archive"));
		await expect(extractDocument({ type: "docx", path })).rejects.toBeInstanceOf(IngestionError);
	});
});

describe("document pipeline defaults and stamping", () => {
	test("ingest config fills the fallback of the option chains", async () => {
		const processed = await processDocumentSource({ type: "txt", content: "a b c d e f" }, { strategy: "token" }, "coll", {
			chunkSize: 3,
			chunkOverlap: 0,
		});
		expect(processed.chunks.map((chunk) => chunk.content)).toEqual(["a b c", "d e f"]);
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

	test("every chunk is stamped with the source path as the LAST merge step, overriding the caller", async () => {
		const { data } = makeFacade();
		try {
			const path = join(dir, "note.txt");
			await Bun.write(path, "alpha grains\n\nbeta grains");
			const references = await data.ingestDocuments(
				{ type: "txt", path },
				{
					collection: "docs",
					chunkSize: 15,
					chunkOverlap: 0,
					metadata: { source: "caller-supplied", fileType: "custom" },
				},
			);
			expect(references.length).toBeGreaterThanOrEqual(2);
			for (const reference of references) {
				expect(reference.metadata?.source).toBe(path);
				// The stamp is authoritative over options.metadata.source, while the
				// caller's other metadata still wins over the extracted metadata.
				expect(reference.metadata?.fileType).toBe("custom");
			}
		} finally {
			await data.close();
		}
	});

	test("pathless sources carry no source stamp", async () => {
		const { data } = makeFacade();
		try {
			const references = await data.ingestDocuments(
				{ type: "txt", content: "inline content only" },
				{ collection: "docs" },
			);
			expect(references).toHaveLength(1);
			expect(references[0]?.metadata && "source" in references[0].metadata).toBe(false);
		} finally {
			await data.close();
		}
	});

	test("a pathless source never inherits a caller-supplied options.metadata.source (F1)", async () => {
		const { data } = makeFacade();
		try {
			const callerOptions: { collection: string; metadata: { source: string; custom: string } } = {
				collection: "docs",
				metadata: { source: "caller-supplied", custom: "kept" },
			};
			const references = await data.ingestDocuments(
				{ type: "txt", content: "inline content stamps nothing" },
				callerOptions,
			);
			expect(references).toHaveLength(1);
			// The strip is unconditional: no path means no replace identity at all,
			// not the caller's — a later replaceSource could otherwise match chunks
			// of an inline blob that has no file behind it.
			expect(references[0]?.metadata && "source" in references[0].metadata).toBe(false);
			// The rest of the caller's metadata still merges normally.
			expect(references[0]?.metadata && "custom" in references[0].metadata).toBe(true);
			// And the strip runs on a COPY: the caller's options object is unmutated.
			expect(callerOptions.metadata.source).toBe("caller-supplied");
			expect(callerOptions.metadata.custom).toBe("kept");
		} finally {
			await data.close();
		}
	});

	test("INGESTION_CHUNK_SIZE env value becomes the default chunk size (explicit options still win, with a differing count)", async () => {
		const previous = process.env.INGESTION_CHUNK_SIZE;
		process.env.INGESTION_CHUNK_SIZE = "3";
		try {
			const { data } = makeFacade();
			try {
				// Ten tokens so the env-derived and explicit windows differ visibly:
				// size 3 makes 4 chunks; size 5 makes 2.
				const content = "t01 t02 t03 t04 t05 t06 t07 t08 t09 t10";
				// No explicit chunkSize: the env-derived config value must apply.
				const envApplied = await data.ingestDocuments(
					{ type: "txt", content },
					{ collection: "env", strategy: "token", chunkOverlap: 0 },
				);
				expect(envApplied).toHaveLength(4);
				expect(envApplied[0]?.metadata && envApplied[0].metadata.total_chunks).toBe(4);
				// An explicit chunkSize 5 on the SAME content overrides the
				// env-derived default, and the explicit run chunks DIFFERENTLY —
				// the env fallback demonstrably applied, not a tautology.
				const explicit = await data.ingestDocuments(
					{ type: "txt", content },
					{ collection: "env", strategy: "token", chunkOverlap: 0, chunkSize: 5 },
				);
				expect(explicit).toHaveLength(2);
				expect(explicit.length).not.toBe(envApplied.length);
			} finally {
				await data.close();
			}
		} finally {
			if (previous === undefined) {
				delete process.env.INGESTION_CHUNK_SIZE;
			} else {
				process.env.INGESTION_CHUNK_SIZE = previous;
			}
		}
	});
});

describe("facade: replaceSource (edit-in-place semantics on the vector fake)", () => {
	/** Test adapter that counts how many calls reached the wrapped store. */
	class CountingVectorStore extends MemoryVectorStore {
		storeCalls = 0;
		override async ensureCollection(name: string): Promise<void> {
			this.storeCalls += 1;
			return super.ensureCollection(name);
		}
	}

	function makeFacade(): { data: DataIntegration; vector: CountingVectorStore } {
		dir = mkdtempSync(join(tmpdir(), "di-replace-"));
		const vector = new CountingVectorStore();
		const data = new DataIntegration({
			engines: { vector, structured: new MemoryStructuredStore() },
		});
		return { data, vector };
	}

	test("re-ingesting a changed file with replaceSource deletes only that source's chunks", async () => {
		const { data } = makeFacade();
		try {
			const path = join(dir, "report.txt");
			await Bun.write(path, "stale fill paragraph one\n\nstale fill paragraph two");
			await data.ingestDocuments({ type: "txt", path }, { collection: "docs", chunkSize: 30, replaceSource: true });
			const searchFirst = await data.search("docs", "stale fill", { nResults: 10 });
			expect(searchFirst.hits).toHaveLength(2);

			await Bun.write(path, "freshly edited paragraph three");
			const second = await data.ingestDocuments({ type: "txt", path }, { collection: "docs", chunkSize: 30, replaceSource: true });
			expect(second).toHaveLength(1);
			const searchSecond = await data.search("docs", "stale fill freshly", { nResults: 10 });
			expect(searchSecond.hits).toHaveLength(1);
			expect(searchSecond.hits[0]?.content).toBe("freshly edited paragraph three");
		} finally {
			await data.close();
		}
	});

	test("a failed re-import (zero chunks) leaves the previous chunks intact", async () => {
		const { data } = makeFacade();
		try {
			const path = join(dir, "report.txt");
			await Bun.write(path, "original saved paragraph");
			await data.ingestDocuments({ type: "txt", path }, { collection: "docs" });

			await Bun.write(path, "   ");
			await expect(
				data.ingestDocuments({ type: "txt", path }, { collection: "docs", replaceSource: true }),
			).rejects.toBeInstanceOf(IngestionError);
			const search = await data.search("docs", "original saved paragraph", { nResults: 10 });
			expect(search.hits).toHaveLength(1);
		} finally {
			await data.close();
		}
	});

	test("replaceSource on a pathless source is refused before any store call", async () => {
		const { data, vector } = makeFacade();
		try {
			await expect(
				data.ingestDocuments({ type: "txt", content: "inline blob" }, { collection: "docs", replaceSource: true }),
			).rejects.toBeInstanceOf(IngestionError);
			expect(vector.storeCalls).toBe(0);
		} finally {
			await data.close();
		}
	});

	test("replaceSource defaults to false: no deletion, today's append behaviour unchanged", async () => {
		const { data } = makeFacade();
		try {
			const path = join(dir, "report.txt");
			await Bun.write(path, "deterministic paragraph");
			await data.ingestDocuments({ type: "txt", path }, { collection: "docs" });
			await Bun.write(path, "different paragraph second version");
			await data.ingestDocuments({ type: "txt", path }, { collection: "docs" });
			const search = await data.search("docs", "paragraph", { nResults: 10 });
			expect(search.hits.length).toBe(2);
		} finally {
			await data.close();
		}
	});
});

describe("chroma engine: custom embedding function (recording stub client)", () => {
	test("custom embedding function is passed to collections; absence falls back to default", async () => {
		const recorded: (unknown | undefined)[] = [];
		const stubCollection = { upsert: async () => ({}), query: async () => ({ ids: [[]], documents: [[]] }) };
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

describe("memory + chroma engines: an empty where is illegal (F3)", () => {
	test("memory: deleteDocuments(c, {}) rejects OperationError before any store effect", async () => {
		const vector = new MemoryVectorStore();
		try {
			await vector.ensureCollection("docs");
			await vector.addDocuments("docs", [{ content: "first", metadata: { source: "/a" } }]);
			// The guard fires on a populated collection: no vacuous delete-all.
			await expect(vector.deleteDocuments("docs", {})).rejects.toBeInstanceOf(OperationError);
			expect(await vector.deleteDocuments("docs", { source: "/a" })).toBe(1);
			// And it fires BEFORE the collection resolution: an unknown collection
			// names the unlawful where, it does not read as a silent zero.
			await expect(vector.deleteDocuments("never-created", {})).rejects.toBeInstanceOf(OperationError);
		} finally {
			await vector.close();
		}
	});

	test("chroma: deleteDocuments(c, {}) rejects OperationError before collection resolution (no round-trips)", async () => {
		let clientTouches = 0;
		const engine = new ChromaVectorEngine(
			{ host: "localhost", port: 1, tls: false },
			undefined,
			{
				getCollection: async (args: { name: string }) => {
					clientTouches += 1;
					return {};
				},
				heartbeat: async () => 1,
			} as never,
		);
		// The uniform OperationError replaces the client's own ChromaValueError
		// (which would only throw after the getCollection + count round-trips).
		await expect(engine.deleteDocuments("whatever", {})).rejects.toBeInstanceOf(OperationError);
		// Guard first: the client is never consulted for an unlawful where.
		expect(clientTouches).toBe(0);
		await engine.close();
	});
});

describe("chroma engine: deleteDocuments and search parity (stub client)", () => {
	/** A minimal stub of the chromadb client surface these methods touch. */
	function makeStubClient(
		getCollection: (args: { name: string }) => Promise<unknown>,
		getOrCreateCollection?: (args: { name: string }) => Promise<unknown>,
	): ChromaClient {
		return {
			getCollection,
			...(getOrCreateCollection ? { getOrCreateCollection } : {}),
			heartbeat: async () => 1,
		} as never;
	}

	test("search rejects on a collection that was never created; addDocuments still creates it", async () => {
		const stubCollection = {
			upsert: async () => ({}),
			query: async () => ({ ids: [[]], documents: [[]], metadatas: [[]], distances: [[]] }),
		};
		const engine = new ChromaVectorEngine(
			{ host: "localhost", port: 1, tls: false },
			undefined,
			makeStubClient(
				async (args: { name: string }) => {
					throw new ChromaNotFoundError(`no such collection "${args.name}"`);
				},
				async () => stubCollection,
			),
		);
		try {
			await expect(engine.search("absent", "query", {})).rejects.toBeInstanceOf(OperationError);
			// The exact template both engines reject a missing collection with — the
			// tool the app keys to (rag-s4) rides THIS string; a paraphrase would
			// silently break that key.
			await expect(engine.search("absent", "query", {})).rejects.toThrow(/Unknown collection "absent"/);
			await expect(engine.addDocuments("absent", [{ content: "creates here" }])).resolves.toHaveLength(1);
			// After addDocuments resolved the collection, search on it no longer rejects.
			await expect(engine.search("absent", "creates", {})).resolves.toHaveProperty("hits");
		} finally {
			await engine.close();
		}
	});

	test("deleteDocuments maps ONLY ChromaNotFoundError to zero; every other failure propagates", async () => {
		let notFoundCollectionTouches = 0;
		const notFoundEngine = new ChromaVectorEngine(
			{ host: "localhost", port: 1, tls: false },
			undefined,
			makeStubClient(async (args: { name: string }) => {
				notFoundCollectionTouches += 1;
				throw new ChromaNotFoundError(`no such collection "${args.name}"`);
			}),
		);

		let outageHits = 0;
		const outageEngine = new ChromaVectorEngine(
			{ host: "localhost", port: 1, tls: false },
			undefined,
			makeStubClient(async () => {
				outageHits += 1;
				throw new Error("connection refused");
			}),
		);

		// Simulates a real deletion: count() reflects the rows the delete removed.
		// The wire's `deleted` field carries a decoy value to prove the adapter
		// discards it (server 1.0.0 omits the count; the delta is the truth).
		let collectionCount = 4;
		let removedByDelete = 2;
		const normalEngine = new ChromaVectorEngine(
			{ host: "localhost", port: 1, tls: false },
			undefined,
			makeStubClient(async () => ({
				count: async () => collectionCount,
				delete: async () => {
					collectionCount -= removedByDelete;
					return { deleted: 999 };
				},
			})),
		);

		try {
			await expect(notFoundEngine.deleteDocuments("absent", { source: "/x" })).resolves.toBe(0);
			// The not-found map happens at resolution: no count is ever taken.
			expect(notFoundCollectionTouches).toBe(1);
			await expect(outageEngine.deleteDocuments("absent", { source: "/x" })).rejects.toThrow("connection refused");
			expect(outageHits).toBeGreaterThanOrEqual(1);
			await expect(normalEngine.deleteDocuments("exists", { source: "/x" })).resolves.toBe(2);
			removedByDelete = 0;
			await expect(normalEngine.deleteDocuments("exists", { source: "/x" })).resolves.toBe(0);
		} finally {
			await notFoundEngine.close();
			await outageEngine.close();
			await normalEngine.close();
		}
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
