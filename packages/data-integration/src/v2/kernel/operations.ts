import type {
	AggregationSpec,
	ColumnSchema,
	DataReference,
	FilterCondition,
	JoinCondition,
	JoinType,
	LineageNode,
	OperationSpec,
	OrderSpec,
	SampleMethod,
} from "./types";
import { OperationError } from "./errors";
import { formatLiteral, inlineCount, quoteIdentifier } from "./sql";

/** Internal deterministic view name for a derived reference (per reference id). */
export function derivedViewName(id: string): string {
	return `di_view_${id.replaceAll(/[^a-zA-Z0-9_]/g, "")}`;
}

export function requireFields(fields: string[], schema: ColumnSchema[], context: string): void {
	const known = new Set(schema.map((column) => column.name));
	for (const field of fields) {
		if (!known.has(field)) {
			throw new OperationError(`Unknown field "${field}" in ${context}; known fields: ${[...known].join(", ")}`);
		}
	}
}

const OPERATOR_SQL: Record<FilterCondition["operator"], string> = {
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

function likePattern(operator: FilterCondition["operator"], value: unknown): string {
	const text = String(value);
	if (operator === "contains") {
		return `%${text}%`;
	}
	if (operator === "startsWith") {
		return `${text}%`;
	}
	return `%${text}`;
}

export function buildFilterSelect(relation: string, conditions: FilterCondition[]): { sql: string } {
	const clauses = conditions.map((condition) => {
		const operator = OPERATOR_SQL[condition.operator];
		let valueClause: string;

		// SQL NULL never satisfies = or !=; null equality is expressed with IS (NOT) NULL.
		if (condition.value === null && (condition.operator === "eq" || condition.operator === "ne")) {
			const isNullOperator = condition.operator === "eq" ? "IS NULL" : "IS NOT NULL";
			return `${quoteIdentifier(condition.field)} ${isNullOperator}`;
		}

		if (condition.operator === "in" || condition.operator === "notIn") {
			const values = Array.isArray(condition.value) ? condition.value : [condition.value];
			if (values.length === 0) {
				valueClause = condition.operator === "in" ? "(SELECT NULL WHERE FALSE)" : "(SELECT NULL WHERE TRUE)";
			} else {
				valueClause = `(${values.map((value) => formatLiteral(value)).join(", ")})`;
			}
		} else if (
			condition.operator === "contains" ||
			condition.operator === "startsWith" ||
			condition.operator === "endsWith"
		) {
			valueClause = formatLiteral(likePattern(condition.operator, condition.value));
		} else {
			valueClause = formatLiteral(condition.value);
		}
		return `${quoteIdentifier(condition.field)} ${operator} ${valueClause}`;
	});

	let sql = `SELECT * FROM ${quoteIdentifier(relation)}`;
	if (clauses.length > 0 && clauses[0] !== undefined) {
		const parts = [clauses[0]];
		for (let index = 1; index < conditions.length; index += 1) {
			const condition = conditions[index];
			const clause = clauses[index];
			if (condition !== undefined && clause !== undefined) {
				parts.push(`${(condition.logicalOperator ?? "and").toUpperCase()} ${clause}`);
			}
		}
		sql += ` WHERE ${parts.join(" ")}`;
	}

	return { sql };
}

export function buildAggregateSelect(
	relation: string,
	groupBy: string[],
	aggregations: AggregationSpec[],
	orderBy: OrderSpec[],
	limit: number | undefined,
): { sql: string } {
	const selectParts: string[] = [];

	for (const field of groupBy) {
		selectParts.push(quoteIdentifier(field));
	}
	for (const aggregation of aggregations) {
		selectParts.push(
			`${aggregation.fn.toUpperCase()}(${aggregation.field === "*" ? "*" : quoteIdentifier(aggregation.field)}) AS ${quoteIdentifier(aggregation.alias ?? aggregation.field)}`,
		);
	}

	let sql = `SELECT ${selectParts.join(", ")} FROM ${quoteIdentifier(relation)}`;
	if (groupBy.length > 0) {
		sql += ` GROUP BY ${groupBy.map(quoteIdentifier).join(", ")}`;
	}
	if (orderBy.length > 0) {
		sql += ` ORDER BY ${orderBy
			.map((order) => `${quoteIdentifier(order.field)} ${order.direction.toUpperCase()}`)
			.join(", ")}`;
	}
	if (limit !== undefined) {
		sql += ` LIMIT ${inlineCount(limit, "aggregate limit")}`;
	}
	return { sql };
}

function uniqueRightName(candidate: string, taken: Set<string>): string {
	let name = `${candidate}_right`;
	while (taken.has(name)) {
		name = `${name}_right`;
	}
	return name;
}

export function buildJoinSelect(
	left: { relation: string; schema: ColumnSchema[] },
	right: { relation: string; schema: ColumnSchema[] },
	joinType: JoinType,
	on: JoinCondition[],
): { sql: string; schema: ColumnSchema[] } {
	const taken = new Set(left.schema.map((column) => column.name));
	const rightAliases = new Map<string, string>();
	for (const column of right.schema) {
		if (taken.has(column.name)) {
			const aliased = uniqueRightName(column.name, taken);
			rightAliases.set(column.name, aliased);
			taken.add(aliased);
		}
	}

	const selectParts: string[] = [];
	for (const column of left.schema) {
		selectParts.push(`l.${quoteIdentifier(column.name)}`);
	}
	for (const column of right.schema) {
		const alias = rightAliases.get(column.name);
		selectParts.push(
			alias !== undefined ? `r.${quoteIdentifier(column.name)} AS ${quoteIdentifier(alias)}` : `r.${quoteIdentifier(column.name)}`,
		);
	}

	const onClause = on
		.map((condition) => `l.${quoteIdentifier(condition.leftField)} = r.${quoteIdentifier(condition.rightField)}`)
		.join(" AND ");

	const sql = `SELECT ${selectParts.join(", ")} FROM ${quoteIdentifier(left.relation)} AS l ${joinType.toUpperCase()} JOIN ${quoteIdentifier(right.relation)} AS r ON ${onClause}`;

	const schema: ColumnSchema[] = [
		...left.schema.map((column) => ({ name: column.name, type: column.type })),
		...right.schema.map((column) => ({ name: rightAliases.get(column.name) ?? column.name, type: column.type })),
	];

	return { sql, schema };
}

export function buildSampleSelect(
	relation: string,
	size: number,
	method: SampleMethod,
	stableColumn: string | undefined,
	seed: number | undefined,
): { sql: string; needsCount: boolean } {
	const validatedSize = inlineCount(size, "sample size");
	if (method === "first") {
		return { sql: `SELECT * FROM ${quoteIdentifier(relation)} LIMIT ${validatedSize}`, needsCount: false };
	}
	if (method === "last") {
		// Views have no stable rowid; "last" is computed by the caller as count - size offset.
		return {
			sql: `SELECT * FROM ${quoteIdentifier(relation)} LIMIT ${validatedSize} OFFSET @offset@`,
			needsCount: true,
		};
	}
	// Deterministic pseudo-random ordering: hash() of a stable column (plus the seed)
	// is repeatable across reads and sessions, unlike random() which re-evaluates per read.
	const hashArgs =
		stableColumn === undefined
			? []
			: [quoteIdentifier(stableColumn), ...(seed !== undefined ? [formatLiteral(seed)] : [])];
	const hashExpression = hashArgs.length > 0 ? `hash(${hashArgs.join(", ")})` : "random()";
	const stableTiebreak = stableColumn !== undefined ? `, ${quoteIdentifier(stableColumn)}` : "";
	return {
		sql: `SELECT * FROM ${quoteIdentifier(relation)} ORDER BY ${hashExpression}${stableTiebreak} LIMIT ${validatedSize}`,
		needsCount: false,
	};
}

export function staticSchemaForOperation(operation: OperationSpec, parents: LineageNode[]): ColumnSchema[] {
	switch (operation.kind) {
		case "filter":
		case "sample": {
			return parents[0]?.schema ?? [];
		}
		case "join": {
			const left = parents[0]?.schema ?? [];
			const right = parents[1]?.schema ?? [];
			const taken = new Set(left.map((column) => column.name));
			const merged = left.map((column) => ({ ...column }));
			for (const column of right) {
				const name = taken.has(column.name) ? uniqueRightName(column.name, taken) : column.name;
				taken.add(name);
				merged.push({ name, type: column.type });
			}
			return merged;
		}
		case "aggregate": {
			const parentSchema = parents[0]?.schema ?? [];
			const typeOf = (field: string) => parentSchema.find((column) => column.name === field)?.type ?? "VARCHAR";
			const parts: ColumnSchema[] = operation.groupBy.map((field) => ({ name: field, type: typeOf(field) }));
			for (const aggregation of operation.aggregations) {
				const type =
					aggregation.fn === "count"
						? "BIGINT"
						: aggregation.fn === "avg" || aggregation.fn === "stddev"
							? "DOUBLE"
							: typeOf(aggregation.field);
				parts.push({ name: aggregation.alias ?? aggregation.field, type });
			}
			return parts;
		}
		case "query": {
			return [];
		}
		case "ingest": {
			return [];
		}
	}
}
