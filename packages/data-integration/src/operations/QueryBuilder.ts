import type { FilterCondition, DatasetReference } from "@/types";
import type { DuckDBManager } from "@/core";

export class QueryBuilder {
	private duckdbManager: DuckDBManager;
	private agentId: string;
	private operationId: string;
	private viewName: string; // Actual view name for SQL queries
	private filters: FilterCondition[] = [];
	private joins: JoinClause[] = [];
	private aggregations: AggregationClause[] = [];
	private groupByFields: string[] = [];
	private orderByFields: OrderClause[] = [];
	private limitValue?: number;
	private sampleSize?: number;
	private sampleMethod?: "random" | "first" | "last";
	private sampleSeed?: number;

	constructor(duckdbManager: DuckDBManager, agentId: string, operationId: string, viewName: string) {
		this.duckdbManager = duckdbManager;
		this.agentId = agentId;
		this.operationId = operationId;
		this.viewName = viewName;
	}

	filter(conditions: FilterCondition[]): QueryBuilder {
		this.filters = [...this.filters, ...conditions];
		return this;
	}

	join(
		rightRelation: string,
		onConditions: { leftField: string; rightField: string }[],
		joinType: "inner" | "left" | "right" | "full" = "inner",
	): QueryBuilder {
		this.joins.push({
			relation: rightRelation,
			on: onConditions,
			type: joinType,
		});
		return this;
	}

	aggregate(
		aggregations: Record<string, { function: string; field: string; alias?: string }>,
	): QueryBuilder {
		Object.entries(aggregations).forEach(([alias, config]) => {
			this.aggregations.push({
				function: config.function as AggregationFunction,
				field: config.field,
				alias: config.alias || alias,
			});
		});
		return this;
	}

	groupBy(fields: string[]): QueryBuilder {
		this.groupByFields = [...this.groupByFields, ...fields];
		return this;
	}

	orderBy(field: string, direction: "asc" | "desc" = "asc"): QueryBuilder {
		this.orderByFields.push({ field, direction });
		return this;
	}

	limit(value: number): QueryBuilder {
		this.limitValue = value;
		return this;
	}

	sample(size: number, method: "random" | "first" | "last" = "random", seed?: number): QueryBuilder {
		this.sampleSize = size;
		this.sampleMethod = method;
		this.sampleSeed = seed;
		return this;
	}

	async execute(): Promise<DatasetReference> {
		const query = this.buildQuery();
		const tempViewName = `temp_${this.agentId}_${this.operationId}_${Date.now()}`;

		try {
			await this.duckdbManager.createTable(`
				CREATE TEMP VIEW ${tempViewName} AS ${query}
			`);

			const reference = await this.duckdbManager.createDatasetReference(this.agentId, this.operationId, tempViewName);
			return reference;
		} catch (error) {
			throw new Error(`Failed to execute query: ${error}`);
		}
	}

	async getData(): Promise<Record<string, unknown>[]> {
		const query = this.buildQuery();
		return await this.duckdbManager.query(query);
	}

	private buildQuery(): string {
		let query = "SELECT ";

		if (this.aggregations.length > 0) {
			query += this.buildAggregationSelect();
		} else {
			query += this.buildSelect();
		}

		query += ` FROM ${this.viewName}`;

		if (this.joins.length > 0) {
			query += this.buildJoins();
		}

		if (this.filters.length > 0) {
			query += this.buildWhere();
		}

		if (this.groupByFields.length > 0) {
			query += this.buildGroupBy();
		}

		if (this.aggregations.length > 0 && this.groupByFields.length === 0) {
			// Add implicit GROUP BY if aggregations without grouping
		}

		if (this.orderByFields.length > 0) {
			query += this.buildOrderBy();
		}

		if (this.limitValue) {
			query += ` LIMIT ${this.limitValue}`;
		}

		if (this.sampleSize) {
			query = this.buildSampleQuery(query);
		}

		return query;
	}

	private buildSelect(): string {
		if (this.joins.length === 0) {
			return "*";
		}

		const columns: string[] = [`${this.viewName}.*`];
		this.joins.forEach(join => {
			columns.push(`${join.relation}.*`);
		});

		return columns.join(", ");
	}

	private buildAggregationSelect(): string {
		const parts: string[] = [];

		if (this.groupByFields.length > 0) {
			parts.push(...this.groupByFields);
		}

		this.aggregations.forEach(agg => {
			parts.push(`${agg.function}(${agg.field}) AS ${agg.alias}`);
		});

		return parts.join(", ");
	}

	private buildJoins(): string {
		return this.joins.map(join => {
			const onClause = join.on
				.map(condition => `${this.viewName}.${condition.leftField} = ${join.relation}.${condition.rightField}`)
				.join(" AND ");

			return ` ${join.type.toUpperCase()} JOIN ${join.relation} ON ${onClause}`;
		}).join("");
	}

	private buildWhere(): string {
		const conditions = this.filters.map(filter => this.buildFilterCondition(filter));
		return ` WHERE ${conditions.join(" AND ")}`;
	}

	private buildFilterCondition(filter: FilterCondition): string {
		const operatorMap: Record<FilterCondition["operator"], string> = {
			eq: "=",
			ne: "!=",
			gt: ">",
			gte: ">=",
			lt: "<",
			lte: "<=",
			in: "IN",
			notIn: "NOT IN",
			contains: "LIKE",
			startsWith: "LIKE",
			endsWith: "LIKE",
		};

		const operator = operatorMap[filter.operator];
		let valueClause: string;

		if (filter.operator === "in" || filter.operator === "notIn") {
			const values = Array.isArray(filter.value) ? filter.value : [filter.value];
			valueClause = `(${values.map(v => this.formatValue(v)).join(", ")})`;
		} else if (filter.operator === "contains") {
			valueClause = this.formatValue(`%${filter.value}%`);
		} else if (filter.operator === "startsWith") {
			valueClause = this.formatValue(`${filter.value}%`);
		} else if (filter.operator === "endsWith") {
			valueClause = this.formatValue(`%${filter.value}`);
		} else {
			valueClause = this.formatValue(filter.value);
		}

		return `${filter.field} ${operator} ${valueClause}`;
	}

	private formatValue(value: unknown): string {
		if (value === null || value === undefined) {
			return "NULL";
		}
		if (typeof value === "string") {
			return `'${value.replace(/'/g, "''")}'`;
		}
		if (typeof value === "boolean") {
			return value ? "TRUE" : "FALSE";
		}
		return String(value);
	}

	private buildGroupBy(): string {
		return ` GROUP BY ${this.groupByFields.join(", ")}`;
	}

	private buildOrderBy(): string {
		return ` ORDER BY ${this.orderByFields.map(o => `${o.field} ${o.direction.toUpperCase()}`).join(", ")}`;
	}

	private buildSampleQuery(baseQuery: string): string {
		switch (this.sampleMethod) {
			case "random":
				const seedClause = this.sampleSeed ? `(${this.sampleSeed})` : "";
				return `SELECT * FROM (${baseQuery}) TABLESAMPLE SYSTEM (${this.sampleSize}) REPEATABLE ${seedClause}`;
			case "first":
				return `SELECT * FROM (${baseQuery}) LIMIT ${this.sampleSize}`;
			case "last":
				return `SELECT * FROM (${baseQuery} ORDER BY rowid DESC LIMIT ${this.sampleSize}) ORDER BY rowid ASC`;
			default:
				return baseQuery;
		}
	}

	reset(): QueryBuilder {
		this.filters = [];
		this.joins = [];
		this.aggregations = [];
		this.groupByFields = [];
		this.orderByFields = [];
		this.limitValue = undefined;
		this.sampleSize = undefined;
		this.sampleMethod = undefined;
		this.sampleSeed = undefined;
		return this;
	}
}

interface JoinClause {
	relation: string;
	on: { leftField: string; rightField: string }[];
	type: "inner" | "left" | "right" | "full";
}

interface AggregationClause {
	function: AggregationFunction;
	field: string;
	alias: string;
}

interface OrderClause {
	field: string;
	direction: "asc" | "desc";
}

type AggregationFunction = "sum" | "avg" | "count" | "min" | "max" | "stddev";