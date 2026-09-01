import type {
	DatasetOperations,
	DatasetReference,
	QueryDatasetInput,
	FilterDatasetInput,
	AggregateDatasetInput,
	JoinDatasetInput,
	SampleDatasetInput,
	DescribeDatasetInput,
	DatasetDescription,
} from "@/types";
import type { DuckDBManager } from "@/core";
import { QueryBuilder } from "./QueryBuilder";

export class DuckDBDatasetOperations implements DatasetOperations {
	private duckdbManager: DuckDBManager;

	constructor(duckdbManager: DuckDBManager) {
		this.duckdbManager = duckdbManager;
	}

	async query(input: QueryDatasetInput): Promise<DatasetReference> {
		try {
			return await this.duckdbManager.queryReference(
				input.query,
				input.agentId,
				input.operationId,
				input.parameters,
			);
		} catch (error) {
			throw new Error(`Query execution failed: ${error}`);
		}
	}

	async filter(input: FilterDatasetInput): Promise<DatasetReference> {
		// Get the temp view name from the reference
		const tempViewName = this.duckdbManager.getReferenceManager().getTempViewName(input.dataset.id);
		if (!tempViewName) {
			throw new Error("Dataset reference not found or expired");
		}

		const builder = new QueryBuilder(
			this.duckdbManager,
			input.agentId,
			input.operationId,
			tempViewName,
		);

		return await builder.filter(input.conditions).execute();
	}

	async aggregate(input: AggregateDatasetInput): Promise<DatasetReference> {
		// Get the temp view name from the reference
		const tempViewName = this.duckdbManager.getReferenceManager().getTempViewName(input.dataset.id);
		if (!tempViewName) {
			throw new Error("Dataset reference not found or expired");
		}

		const builder = new QueryBuilder(
			this.duckdbManager,
			input.agentId,
			input.operationId,
			tempViewName,
		);

		if (input.groupBy) {
			input.groupBy.forEach(field => builder.groupBy([field]));
		}

		const aggregations: Record<string, { function: string; field: string; alias?: string }> = {};
		Object.entries(input.aggregations).forEach(([alias, config]) => {
			aggregations[alias] = {
				function: config.function,
				field: config.field,
				alias: config.alias || alias,
			};
		});

		builder.aggregate(aggregations);

		if (input.orderBy) {
			input.orderBy.forEach(order => {
				builder.orderBy(order.field, order.direction);
			});
		}

		if (input.limit) {
			builder.limit(input.limit);
		}

		return await builder.execute();
	}

	async join(input: JoinDatasetInput): Promise<DatasetReference> {
		// Get the temp view name from the left dataset reference
		const leftViewName = this.duckdbManager.getReferenceManager().getTempViewName(input.leftDataset.id);
		const rightViewName = this.duckdbManager.getReferenceManager().getTempViewName(input.rightDataset.id);
		
		if (!leftViewName || !rightViewName) {
			throw new Error("Dataset reference not found or expired");
		}

		const builder = new QueryBuilder(
			this.duckdbManager,
			input.agentId,
			input.operationId,
			leftViewName,
		);

		builder.join(
			rightViewName,
			input.on,
			input.joinType,
		);

		return await builder.execute();
	}

	async sample(input: SampleDatasetInput): Promise<DatasetReference> {
		// Get the temp view name from the reference
		const tempViewName = this.duckdbManager.getReferenceManager().getTempViewName(input.dataset.id);
		if (!tempViewName) {
			throw new Error("Dataset reference not found or expired");
		}

		const builder = new QueryBuilder(
			this.duckdbManager,
			input.agentId,
			input.operationId,
			tempViewName,
		);

		builder.sample(input.size, input.method, input.seed);
		return await builder.execute();
	}

	async describe(input: DescribeDatasetInput): Promise<DatasetDescription> {
		const dataset = input.dataset;
		const fieldsToAnalyze = input.fields || dataset.schema.map(s => s.name);

		const statistics: DatasetDescription["statistics"] = {};

		// Get the temp view name from the reference
		const tempViewName = this.duckdbManager.getReferenceManager().getTempViewName(dataset.id);
		const viewName = tempViewName || dataset.operationId;

		for (const field of fieldsToAnalyze) {
			const fieldSchema = dataset.schema.find(s => s.name === field);
			if (!fieldSchema) continue;

			const stats = await this.getFieldStatistics(viewName, field, fieldSchema.type);
			statistics[field] = stats;
		}

		return {
			dataset,
			statistics,
		};
	}

	private async getFieldStatistics(
		tableName: string,
		field: string,
		fieldType: string,
	): Promise<{
		count: number;
		nullCount: number;
		uniqueCount?: number;
		min?: number;
		max?: number;
		mean?: number;
		median?: number;
		stddev?: number;
	}> {
		const baseStats = await this.duckdbManager.query(`
			SELECT
				COUNT(*) as count,
				COUNT(CASE WHEN ${field} IS NULL THEN 1 END) as null_count,
				COUNT(DISTINCT ${field}) as unique_count
			FROM ${tableName}
		`);

		const result: {
			count: number;
			nullCount: number;
			uniqueCount?: number;
			min?: number;
			max?: number;
			mean?: number;
			median?: number;
			stddev?: number;
		} = {
			count: (baseStats[0]?.count as number) || 0,
			nullCount: (baseStats[0]?.null_count as number) || 0,
			uniqueCount: (baseStats[0]?.unique_count as number) || undefined,
		};

		if (fieldType.includes("INTEGER") || fieldType.includes("DOUBLE") || fieldType.includes("NUMERIC")) {
			const numericStats = await this.duckdbManager.query(`
				SELECT
					MIN(${field}) as min_val,
					MAX(${field}) as max_val,
					AVG(${field}) as mean_val,
					MEDIAN(${field}) as median_val,
					STDDEV(${field}) as stddev_val
				FROM ${tableName}
				WHERE ${field} IS NOT NULL
			`);

			if (numericStats[0]) {
				result.min = numericStats[0].min_val as number;
				result.max = numericStats[0].max_val as number;
				result.mean = numericStats[0].mean_val as number;
				result.median = numericStats[0].median_val as number;
				result.stddev = numericStats[0].stddev_val as number;
			}
		}

		return result;
	}

	async getData(reference: DatasetReference): Promise<Record<string, unknown>[]> {
		const tempViewName = this.duckdbManager.getReferenceManager().getTempViewName(reference.id);
		const viewName = tempViewName || reference.operationId;
		return await this.duckdbManager.query(`SELECT * FROM ${viewName}`);
	}

	async getDataPage(
		reference: DatasetReference,
		page: number,
		pageSize: number,
	): Promise<{
		data: Record<string, unknown>[];
		total: number;
		page: number;
		pageSize: number;
		totalPages: number;
	}> {
		const tempViewName = this.duckdbManager.getReferenceManager().getTempViewName(reference.id);
		const viewName = tempViewName || reference.operationId;
		const offset = (page - 1) * pageSize;

		const [data, totalResult] = await Promise.all([
			this.duckdbManager.query(`
				SELECT * FROM ${viewName}
				LIMIT ${pageSize} OFFSET ${offset}
			`),
			this.duckdbManager.query(`
				SELECT COUNT(*) as total FROM ${viewName}
			`),
		]);

		const total = (totalResult[0]?.total as number) || 0;
		const totalPages = Math.ceil(total / pageSize);

		return {
			data,
			total,
			page,
			pageSize,
			totalPages,
		};
	}

	async getDataSample(reference: DatasetReference, size: number): Promise<Record<string, unknown>[]> {
		const tempViewName = this.duckdbManager.getReferenceManager().getTempViewName(reference.id);
		const viewName = tempViewName || reference.operationId;
		return await this.duckdbManager.query(`
			SELECT * FROM ${viewName}
			ORDER BY RANDOM()
			LIMIT ${size}
		`);
	}
}