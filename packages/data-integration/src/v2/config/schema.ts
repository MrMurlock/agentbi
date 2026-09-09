import { z } from "zod";

export const configSchema = z.object({
	structured: z
		.object({
			databasePath: z.string().min(1).default("./data/bi.db"),
			readonly: z.boolean().default(false),
			memoryLimit: z.string().optional(),
			threads: z.number().int().positive().default(4),
		})
		.prefault({}),
	vector: z
		.object({
			host: z.string().min(1).default("localhost"),
			port: z.number().int().positive().default(8000),
			tls: z.boolean().default(false),
		})
		.prefault({}),
	ingestion: z
		.object({
			chunkSize: z.number().int().positive().default(1000),
			chunkOverlap: z.number().int().nonnegative().default(200),
			batchSize: z.number().int().positive().default(100),
			validateSchema: z.boolean().default(true),
		})
		.prefault({}),
});

export type DataIntegrationConfig = z.infer<typeof configSchema>;
export type StructuredEngineConfig = DataIntegrationConfig["structured"];
export type VectorEngineConfig = DataIntegrationConfig["vector"];
export type IngestionConfig = DataIntegrationConfig["ingestion"];

export type ConfigOverrides = {
	structured?: Partial<StructuredEngineConfig>;
	vector?: Partial<VectorEngineConfig>;
	ingestion?: Partial<IngestionConfig>;
};
