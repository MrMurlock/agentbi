import { describe, expect, test } from "bun:test";
import { resolveConfig } from "../config";
import { configSchema } from "../config/schema";

describe("configSchema", () => {
	test("yields full defaults from an empty input", () => {
		const config = configSchema.parse({});
		expect(config.structured.databasePath).toBe("./data/bi.db");
		expect(config.structured.threads).toBe(4);
		expect(config.structured.readonly).toBe(false);
		expect(config.vector.host).toBe("localhost");
		expect(config.vector.port).toBe(8000);
		expect(config.vector.tls).toBe(false);
		expect(config.ingestion.chunkSize).toBe(1000);
		expect(config.ingestion.chunkOverlap).toBe(200);
		expect(config.ingestion.batchSize).toBe(100);
		expect(config.ingestion.validateSchema).toBe(true);
	});

	test("rejects invalid values", () => {
		expect(() => configSchema.parse({ structured: { threads: 0 } })).toThrow();
		expect(() => configSchema.parse({ structured: { threads: 1.5 } })).toThrow();
		expect(() => configSchema.parse({ structured: { databasePath: "" } })).toThrow();
		expect(() => configSchema.parse({ ingestion: { chunkOverlap: -1 } })).toThrow();
	});
});

describe("resolveConfig", () => {
	test("applies explicit overrides over env over defaults", () => {
		const config = resolveConfig({ structured: { databasePath: "/tmp/test.db", threads: 8 } });
		expect(config.structured.databasePath).toBe("/tmp/test.db");
		expect(config.structured.threads).toBe(8);
		expect(config.vector.port).toBe(8000);
		expect(config.ingestion.chunkSize).toBe(1000);
	});

	test("a blank environment variable means not configured, so the default stands", () => {
		// The .env template ships its keys as `KEY=""`; a blank copy of it must
		// resolve to the defaults exactly like an unset key would.
		const saved = process.env.DUCKDB_PATH;
		process.env.DUCKDB_PATH = "";
		try {
			const config = resolveConfig();
			expect(config.structured.databasePath).toBe("./data/bi.db");
		} finally {
			process.env.DUCKDB_PATH = saved;
		}
	});

	test("validates merged results (invalid override rejected)", () => {
		expect(() => resolveConfig({ vector: { port: 0 } })).toThrow();
	});

	test("contains no embeddings section", () => {
		const config = resolveConfig();
		expect("embeddings" in config).toBe(false);
	});
});
