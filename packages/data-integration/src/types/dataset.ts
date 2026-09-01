export interface DatasetReference {
	id: string; // UUID interno generado por data-integration
	executionId?: string;

	source: "duckdb";
	agentId: string; // Definido por el agente (ej: "finanzas", "ventas", "inventario")
	operationId: string; // Definido por el agente (ej: "kpi_ventas", "analisis_productos")

	schema: {
		name: string;
		type: string;
	}[];

	rowCount: number;
}

export interface FilterCondition {
	field: string;
	operator: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "in" | "notIn" | "contains" | "startsWith" | "endsWith";
	value: unknown;
	logicalOperator?: "and" | "or";
}

export interface QueryDatasetInput {
	dataset: DatasetReference;
	query: string;
	parameters?: unknown[];
	agentId: string;
	operationId: string;
}

export interface FilterDatasetInput {
    dataset: DatasetReference;
    conditions: FilterCondition[];
    agentId: string;
    operationId: string;
}

export interface AggregateDatasetInput {
	dataset: DatasetReference;
	groupBy?: string[];
	aggregations: {
		[key: string]: {
			function: "sum" | "avg" | "count" | "min" | "max" | "stddev";
			field: string;
			alias?: string;
		};
	};
	orderBy?: {
		field: string;
		direction: "asc" | "desc";
	}[];
	limit?: number;
	agentId: string;
	operationId: string;
}

export interface JoinDatasetInput {
	leftDataset: DatasetReference;
	rightDataset: DatasetReference;
	joinType: "inner" | "left" | "right" | "full";
	on: {
		leftField: string;
		rightField: string;
	}[];
	agentId: string;
	operationId: string;
}

export interface SampleDatasetInput {
	dataset: DatasetReference;
	size: number;
	method?: "random" | "first" | "last";
	seed?: number;
	agentId: string;
	operationId: string;
}

export interface DescribeDatasetInput {
	dataset: DatasetReference;
	fields?: string[];
	agentId: string;
	operationId: string;
}

export interface DatasetDescription {
	dataset: DatasetReference;
	statistics: {
		[key: string]: {
			count: number;
			nullCount: number;
			uniqueCount?: number;
			min?: number;
			max?: number;
			mean?: number;
			median?: number;
			stddev?: number;
		};
	};
}

export interface DatasetOperations {
    query(
        input: QueryDatasetInput,
    ): Promise<DatasetReference>;

    filter(
        input: FilterDatasetInput,
    ): Promise<DatasetReference>;

    aggregate(
        input: AggregateDatasetInput,
    ): Promise<DatasetReference>;

    join(
        input: JoinDatasetInput,
    ): Promise<DatasetReference>;

    sample(
        input: SampleDatasetInput,
    ): Promise<DatasetReference>;

    describe(
        input: DescribeDatasetInput,
    ): Promise<DatasetDescription>;
}