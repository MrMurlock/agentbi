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

/** Extracts the first SQL keyword, skipping leading whitespace and comments. */
function leadingKeyword(sql: string): string {
	let position = 0;
	while (position < sql.length) {
		const character = sql[position];
		if (character === undefined) {
			break;
		}
		if (character === "-" && sql[position + 1] === "-") {
			while (position < sql.length && sql[position] !== "\n") {
				position += 1;
			}
			continue;
		}
		if (character === "/" && sql[position + 1] === "*") {
			position += 2;
			while (position < sql.length && !(sql[position] === "*" && sql[position + 1] === "/")) {
				position += 1;
			}
			position += 2;
			continue;
		}
		if (/\s/.test(character)) {
			position += 1;
			continue;
		}
		break;
	}
	const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(position));
	return match === null ? "" : match[0].toLowerCase();
}

/** True when a `;` appears outside string literals, quoted identifiers, and comments. */
function containsStatementTerminator(sql: string): boolean {
	let position = 0;
	while (position < sql.length) {
		const character = sql[position];
		if (character === undefined) {
			break;
		}
		if (character === "-" && sql[position + 1] === "-") {
			while (position < sql.length && sql[position] !== "\n") {
				position += 1;
			}
			continue;
		}
		if (character === "/" && sql[position + 1] === "*") {
			position += 2;
			while (position < sql.length && !(sql[position] === "*" && sql[position + 1] === "/")) {
				position += 1;
			}
			position += 2;
			continue;
		}
		if (character === "'" || character === '"') {
			const quote = character;
			position += 1;
			while (position < sql.length) {
				const inner = sql[position];
				if (inner === undefined) {
					break;
				}
				if (inner === quote && sql[position + 1] === quote) {
					position += 2;
					continue;
				}
				if (inner === quote) {
					position += 1;
					break;
				}
				position += 1;
			}
			continue;
		}
		if (character === ";") {
			return true;
		}
		position += 1;
	}
	return false;
}

/**
 * Static guard for the read-only probe: rejects empty input, any statement whose
 * first keyword is not SELECT/WITH, and multi-statement input. The engine's
 * parse-level LIMIT 0 wrap remains the authoritative check; this guard also
 * protects non-parsing adapters (e.g. the in-memory test store).
 */
export function assertSelectStatement(sql: string): void {
	if (sql.trim() === "") {
		throw new OperationError("Probe SQL must not be empty");
	}
	const keyword = leadingKeyword(sql);
	if (keyword !== "select" && keyword !== "with") {
		throw new OperationError(
			`Probe SQL must be a single read-only SELECT statement; received "${keyword === "" ? "unknown" : keyword}"`,
		);
	}
	if (containsStatementTerminator(sql)) {
		throw new OperationError(
			"Probe SQL must be a single read-only SELECT statement; multiple statements are not allowed",
		);
	}
}

export interface BoundNamedParameters {
	sql: string;
	parameters: unknown[];
}

/**
 * Binds `:name` placeholders to positional engine parameters. The scan is
 * quote/comment-aware and leaves `::` casts untouched, so only real placeholders
 * are replaced; missing values fail before any statement runs. Repeated
 * placeholders bind the same value at each occurrence.
 */
export function bindNamedParameters(sql: string, parameters: Record<string, unknown>): BoundNamedParameters {
	const bound: unknown[] = [];
	let result = "";
	let position = 0;

	while (position < sql.length) {
		const character = sql[position];
		if (character === undefined) {
			break;
		}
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
		if (character === ":") {
			// A `::` cast is never a placeholder: skip both colons.
			if (sql[position + 1] === ":" || sql[position - 1] === ":") {
				result += character;
				position += 1;
				continue;
			}
			const match = /^:[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(position));
			if (match !== null) {
				const name = match[0].slice(1);
				if (!(name in parameters) || parameters[name] === undefined) {
					throw new OperationError(`Missing value for probe parameter ":${name}"`);
				}
				result += "?";
				bound.push(parameters[name]);
				position += match[0].length;
				continue;
			}
		}
		result += character;
		position += 1;
	}

	return { sql: result, parameters: bound };
}
