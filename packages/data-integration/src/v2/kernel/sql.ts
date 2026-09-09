import { OperationError } from "./errors";

/** Quotes an identifier so table/view/column names are injection-safe in SQL. */
export function quoteIdentifier(name: string): string {
	return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Formats a value as a canonically-escaped SQL literal for embedding in
 * self-contained statements (materialized view definitions cannot hold
 * parameter placeholders). Injection-safe by construction: strings escape
 * single quotes by doubling; numbers must be finite; other types are rejected.
 */
export function formatLiteral(value: unknown): string {
	if (value === null || value === undefined) {
		return "NULL";
	}
	if (typeof value === "boolean") {
		return value ? "TRUE" : "FALSE";
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			throw new OperationError(`Cannot format non-finite number as literal: ${value}`);
		}
		return String(value);
	}
	if (typeof value === "bigint") {
		return value.toString();
	}
	if (typeof value === "string") {
		return `'${value.replaceAll("'", "''")}'`;
	}
	throw new OperationError(`Cannot format value of type ${typeof value} as literal`);
}

/** Validates and inlines a non-negative integer quantity (LIMIT/OFFSET/sample size). */
export function inlineCount(value: number, name: string): string {
	if (!Number.isInteger(value) || value < 0) {
		throw new OperationError(`${name} must be a non-negative integer, got ${value}`);
	}
	return String(value);
}

/**
 * Replaces positional `?` placeholders with canonically-escaped literals, used only
 * to materialize self-contained view definitions (a query-derived reference used as
 * a parent of typed operations). String literals and quoted identifiers are copied
 * verbatim so `?` characters inside them are never treated as placeholders.
 */
export function inlineParameters(sql: string, parameters: unknown[]): string {
	let result = "";
	let paramIndex = 0;
	let position = 0;

	while (position < sql.length) {
		const character = sql[position];
		if (character === undefined) {
			break;
		}
		// Comments never contain parameter placeholders.
		if (character === "-" && sql[position + 1] === "-") {
			while (position < sql.length && sql[position] !== "\n") {
				result += sql[position];
				position += 1;
			}
			continue;
		}
		if (character === "/" && sql[position + 1] === "*") {
			result += "/*";
			position += 2;
			while (position < sql.length && !(sql[position] === "*" && sql[position + 1] === "/")) {
				result += sql[position];
				position += 1;
			}
			result += "*/";
			position += 2;
			continue;
		}
		if (character === "'" || character === '"') {
			const quote = character;
			result += quote;
			position += 1;
			while (position < sql.length) {
				const inner = sql[position];
				if (inner === undefined) {
					break;
				}
				if (inner === quote && sql[position + 1] === quote) {
					result += quote + quote;
					position += 2;
					continue;
				}
				if (inner === quote) {
					result += quote;
					position += 1;
					break;
				}
				result += inner;
				position += 1;
			}
			continue;
		}
		if (character === "?") {
			const value = parameters[paramIndex];
			if (paramIndex >= parameters.length || value === undefined) {
				throw new OperationError(`Missing parameter value for placeholder ${paramIndex + 1}`);
			}
			result += formatLiteral(value);
			paramIndex += 1;
			position += 1;
			continue;
		}
		result += character;
		position += 1;
	}

	if (paramIndex < parameters.length) {
		throw new OperationError("More parameter values supplied than placeholders in SQL");
	}
	return result;
}
