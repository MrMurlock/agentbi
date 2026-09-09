import { configSchema, type ConfigOverrides, type DataIntegrationConfig } from "./schema";

export type { ConfigOverrides, DataIntegrationConfig, IngestionConfig, StructuredEngineConfig, VectorEngineConfig } from "./schema";
export { configSchema } from "./schema";

function optionalInt(value: string | undefined): number | undefined {
	if (value === undefined || value.trim() === "") {
		return undefined;
	}
	const parsed = Number(value);
	return Number.isInteger(parsed) ? parsed : undefined;
}

function optionalBool(value: string | undefined): boolean | undefined {
	if (value === undefined || value.trim() === "") {
		return undefined;
	}
	return value.trim().toLowerCase() === "true";
}

export function configFromEnv(): DataIntegrationConfig {
	return configSchema.parse({
		structured: {
			databasePath: process.env.DUCKDB_PATH,
			readonly: optionalBool(process.env.DUCKDB_READONLY),
			memoryLimit: process.env.DUCKDB_MEMORY_LIMIT,
			threads: optionalInt(process.env.DUCKDB_THREADS),
		},
		vector: {
			host: process.env.CHROMA_HOST,
			port: optionalInt(process.env.CHROMA_PORT),
			tls: optionalBool(process.env.CHROMA_TLS),
		},
		ingestion: {
			chunkSize: optionalInt(process.env.INGESTION_CHUNK_SIZE),
			chunkOverlap: optionalInt(process.env.INGESTION_CHUNK_OVERLAP),
			batchSize: optionalInt(process.env.INGESTION_BATCH_SIZE),
			validateSchema: optionalBool(process.env.INGESTION_VALIDATE_SCHEMA),
		},
	});
}

/**
 * Merges defaults <- environment variables <- explicit overrides and validates the result.
 */
export function resolveConfig(overrides?: ConfigOverrides): DataIntegrationConfig {
	const base = configFromEnv();

	if (!overrides) {
		return base;
	}

	return configSchema.parse({
		structured: { ...base.structured, ...overrides.structured },
		vector: { ...base.vector, ...overrides.vector },
		ingestion: { ...base.ingestion, ...overrides.ingestion },
	});
}
