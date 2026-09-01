import { z } from "zod";

export const configSchema = z.object({
	duckdb: z.object({
		databasePath: z.string().default("./data/bi.db"),
		readonly: z.boolean().default(false),
		memoryLimit: z.string().optional(),
		threads: z.number().default(4),
	}).optional(),

	chroma: z.object({
		host: z.string().default("localhost"),
		port: z.number().default(8000),
		tls: z.boolean().default(false),
	}).optional(),

	ingestion: z.object({
		chunkSize: z.number().default(1000),
		chunkOverlap: z.number().default(200),
		batchSize: z.number().default(100),
		validateSchema: z.boolean().default(true),
	}).optional(),

	embeddings: z.object({
		model: z.string().default("all-MiniLM-L6-v2"),
		dimension: z.number().default(384),
	}).optional(),
});

export type Config = z.infer<typeof configSchema>;