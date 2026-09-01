import type { IngestionResult, StructuredIngestionResult, UnstructuredIngestionResult } from "./result";

export type StructuredSource = {
    type: "csv" | "xlsx" | "xls",
    path: string,
    sheet?: string,
    content?: Buffer | string,
}

export type UnstructuredSource = {
    type: "pdf" | "doc" | "docx" | "txt" | "md",
    path: string,
    content?: Buffer | string,
}

export type DataSource = StructuredSource | UnstructuredSource;

export interface IngestionOptions {
	skipValidation?: boolean;
	overwrite?: boolean;
	batchSize?: number;
	onProgress?: (progress: number) => void;
	customMapping?: Record<string, string>;
}

export interface StructuredIngestionOptions extends IngestionOptions {
	targetTable?: string;
	schemaValidation?: boolean;
	detectTypes?: boolean;
	skipRows?: number;
	sheetName?: string;
	agentId: string;
	operationId: string;
}

export interface UnstructuredIngestionOptions extends IngestionOptions {
	collection?: string;
	chunkSize?: number;
	chunkOverlap?: number;
	chunkingStrategy?: "paragraph" | "sentence" | "token" | "fixed";
	extractMetadata?: boolean;
	customMetadata?: Record<string, unknown>;
}

export interface DataIntegration {
    ingest(source: DataSource, options?: IngestionOptions): Promise<IngestionResult>;
    ingestStructured(source: StructuredSource, options?: StructuredIngestionOptions): Promise<IngestionResult>;
    ingestUnstructured(source: UnstructuredSource, options?: UnstructuredIngestionOptions): Promise<IngestionResult>;
}

export type { IngestionResult, StructuredIngestionResult, UnstructuredIngestionResult };