import type { DatasetReference } from "./dataset";
import type { DocumentReference } from "./document";

export interface StructuredIngestionResult {
	type: "structured";
	dataset: DatasetReference;
}

export interface UnstructuredIngestionResult {
	type: "unstructured";
	documents: DocumentReference[];
}

export type IngestionResult =
	| StructuredIngestionResult
	| UnstructuredIngestionResult;
