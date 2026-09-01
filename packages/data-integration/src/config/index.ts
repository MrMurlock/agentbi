import { configSchema, type Config } from "./schema";

export type { Config };

const defaultConfig: Config = {
	duckdb: {
		databasePath: process.env.DUCKDB_PATH || "./data/bi.db",
		readonly: process.env.DUCKDB_READONLY === "true",
		memoryLimit: process.env.DUCKDB_MEMORY_LIMIT,
		threads: parseInt(process.env.DUCKDB_THREADS || "4", 10),
	},
	chroma: {
		host: process.env.CHROMA_HOST || "localhost",
		port: parseInt(process.env.CHROMA_PORT || "8000", 10),
		tls: process.env.CHROMA_TLS === "true",
	},
	ingestion: {
		chunkSize: parseInt(process.env.INGESTION_CHUNK_SIZE || "1000", 10),
		chunkOverlap: parseInt(process.env.INGESTION_CHUNK_OVERLAP || "200", 10),
		batchSize: parseInt(process.env.INGESTION_BATCH_SIZE || "100", 10),
		validateSchema: process.env.INGESTION_VALIDATE_SCHEMA !== "false",
	},
	embeddings: {
		model: process.env.EMBEDDINGS_MODEL || "all-MiniLM-L6-v2",
		dimension: parseInt(process.env.EMBEDDINGS_DIMENSION || "384", 10),
	},
};

export function getConfig(customConfig?: Partial<Config>): Config {
	const mergedConfig = { ...defaultConfig, ...customConfig };
	return configSchema.parse(mergedConfig);
}

export function loadConfigFromEnv(): Config {
	return getConfig();
}