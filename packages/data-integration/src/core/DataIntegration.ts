import type {
	DataIntegration,
	DataSource,
	StructuredSource,
	UnstructuredSource,
	IngestionResult,
	StructuredIngestionResult,
	UnstructuredIngestionResult,
	StructuredIngestionOptions,
	UnstructuredIngestionOptions,

	DatasetOperations,
	DatasetReference,

	DocumentOperations,
} from "@/types";
import type { Config } from "@/config/schema";
import { DuckDBManager } from "./DuckDBManager";
import { ChromaManager } from "./ChromaManager";
import { DuckDBDatasetOperations, ChromaDocumentOperations, QueryBuilder } from "@/operations";
import { ExcelParser, CSVParser, SchemaMapper, DocumentProcessor } from "@/ingestion";
import { getConfig } from "@/config";

export class DataIntegrationService implements DataIntegration {
	private duckdbManager: DuckDBManager;
	private chromaManager: ChromaManager;
	private datasetOperations: DuckDBDatasetOperations;
	private documentOperations: ChromaDocumentOperations;
	private config: Config;
	private initialized = false;

	constructor(config?: Partial<Config>) {
		this.config = getConfig(config);
		this.duckdbManager = new DuckDBManager(this.config.duckdb);
		this.chromaManager = new ChromaManager(this.config.chroma);
		this.datasetOperations = new DuckDBDatasetOperations(this.duckdbManager);
		this.documentOperations = new ChromaDocumentOperations(this.chromaManager);
	}

	async initialize(): Promise<void> {
		if (this.initialized) {
			return;
		}

		try {
			await this.duckdbManager.initialize();
			await this.chromaManager.initialize();
			this.initialized = true;
		} catch (error) {
			throw new Error(`Failed to initialize DataIntegration: ${error}`);
		}
	}

	async ingest(source: DataSource, options?: any): Promise<IngestionResult> {
		if (!this.initialized) {
			await this.initialize();
		}

		const structuredTypes = new Set(["csv", "xlsx", "xls"]);

		if ("type" in source && structuredTypes.has(source.type)) {
			return await this.ingestStructured(source as StructuredSource, options as StructuredIngestionOptions);
		} else {
			return await this.ingestUnstructured(source as UnstructuredSource, options);
		}
	}

	async ingestStructured(
		source: StructuredSource,
		options: StructuredIngestionOptions,
	): Promise<IngestionResult> {
		if (!this.initialized) {
			await this.initialize();
		}

		if (!options.agentId || !options.operationId) {
			throw new Error("agentId and operationId are required for structured ingestion");
		}

		let data: Record<string, unknown>[];
		let tableName = options.targetTable || this.inferTableName(source);

		try {
			if (source.type === "csv") {
				const parser = new CSVParser();
				data = await parser.parse(source);
			} else {
				const parser = new ExcelParser();
				data = await parser.parse(source);
			}

			if (data.length === 0) {
				throw new Error("No data found in source");
			}

			const mapper = new SchemaMapper();
			const mappedData = mapper.mapData(tableName, data, options.customMapping);

			if (options.detectTypes !== false) {
				const schema = mapper.generateTableSchema(tableName, mappedData[0]);
				await this.duckdbManager.createTable(schema);
			}

			const datasetReference = await this.duckdbManager.insertData(
				tableName,
				mappedData,
				options.agentId,
				options.operationId,
			);

			const result: StructuredIngestionResult = {
				type: "structured",
				dataset: datasetReference,
			};

			return result;
		} catch (error) {
			throw new Error(`Structured ingestion failed: ${error}`);
		}
	}

	async ingestUnstructured(
		source: UnstructuredSource,
		options: UnstructuredIngestionOptions = {},
	): Promise<IngestionResult> {
		if (!this.initialized) {
			await this.initialize();
		}

		try {
			const processor = new DocumentProcessor(
				this.config.ingestion?.chunkSize,
				this.config.ingestion?.chunkOverlap,
			);

			const { chunks, metadata } = await processor.process(source, options);

			const collectionName = options.collection || "default";

			const collections = await this.chromaManager.listCollections();
			if (!collections.includes(collectionName)) {
				await this.chromaManager.createCollection(collectionName, {
					type: "documents",
					createdAt: new Date().toISOString(),
				});
			}

			const documentReferences = await this.chromaManager.addDocuments(collectionName, chunks);

			const result: UnstructuredIngestionResult = {
				type: "unstructured",
				documents: documentReferences,
			};

			return result;
		} catch (error) {
			throw new Error(`Unstructured ingestion failed: ${error}`);
		}
	}

	getDatasetOperations(): DatasetOperations {
		return this.datasetOperations;
	}

	getDocumentOperations(): DocumentOperations {
		return this.documentOperations;
	}

	createQueryBuilder(agentId: string, operationId: string, viewName: string): QueryBuilder {
		return new QueryBuilder(this.duckdbManager, agentId, operationId, viewName);
	}

	async healthCheck(): Promise<{
		duckdb: boolean;
		chroma: boolean;
		overall: boolean;
	}> {
		const duckdbHealthy = this.duckdbManager.isInitialized();
		const chromaHealthy = this.chromaManager.isInitialized();

		return {
			duckdb: duckdbHealthy,
			chroma: chromaHealthy,
			overall: duckdbHealthy && chromaHealthy,
		};
	}

	async close(): Promise<void> {
		await this.duckdbManager.close();
		await this.chromaManager.close();
		this.initialized = false;
	}

	private inferTableName(source: StructuredSource): string {
		if (source.path) {
			const filename = source.path.split("/").pop() || "unknown";
			const baseName = filename.replace(/\.(xlsx|xls|csv)$/i, "");
			return baseName.toLowerCase().replace(/[^a-z0-9_]/g, "_");
		}
		return `imported_table_${Date.now()}`;
	}

	async importOperationalDatabase(
		schemaPath: string,
		excelPath: string,
		agentId: string = "operational",
	): Promise<Record<string, DatasetReference>> {
		if (!this.initialized) {
			await this.initialize();
		}

		const results: Record<string, DatasetReference> = {};

		try {
			const schemaContent = await globalThis.Bun.file(schemaPath).text();
			await this.duckdbManager.executeScript(schemaContent);

			const excelParser = new ExcelParser();
			const sheetNames = await excelParser.getSheetNames({ type: "xlsx", path: excelPath });

			for (const sheetName of sheetNames) {
				const source: StructuredSource = {
					type: "xlsx",
					path: excelPath,
					sheet: sheetName,
				};

				const result = await this.ingestStructured(source, {
					targetTable: sheetName.toLowerCase(),
					detectTypes: false,
					agentId: agentId,
					operationId: `import_${sheetName.toLowerCase()}`,
				});

				if (result.type === "structured") {
					results[sheetName] = result.dataset;
				}
			}

			return results;
		} catch (error) {
			throw new Error(`Operational database import failed: ${error}`);
		}
	}
}