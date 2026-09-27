/**
 * SQL Validator (package-private)
 *
 * Dependency-free structural validator for parameterized KPI SQL, so the reader
 * and the writer apply the exact same structural checks without either of them
 * depending on the other's machinery.
 *
 * This is intentionally a lightweight, regex-based validator — not a full SQL
 * parser. It checks structure, common typos, dangerous patterns (as warnings)
 * and parameter-placeholder presence. A caller that needs a hard guarantee
 * escalates the warnings it cares about to rejections.
 */

/** Outcome of one structural SQL check. */
interface SQLValidationResult {
	/** Whether the SQL is structurally valid */
	valid: boolean;
	/** Structural errors, if any */
	errors: string[];
	/** Warnings about the SQL (e.g., potential performance issues) */
	warnings: string[];
	/** Parsed or normalized SQL */
	normalizedSQL?: string;
}

/**
 * Basic SQL syntax validator
 * Performs basic validation without full SQL parsing
 */
export class SQLValidator {
	/**
	 * Basic SQL syntax validation
	 * Checks for common SQL syntax errors
	 */
	static validate(sql: string): SQLValidationResult {
		const errors: string[] = [];
		const warnings: string[] = [];

		// Remove comments and normalize whitespace
		const normalizedSQL = this.normalizeSQL(sql);

		// Check for basic SQL structure
		if (!this.hasValidStructure(normalizedSQL)) {
			errors.push("SQL query does not appear to have a valid SELECT structure");
		}

		// Check for common syntax errors
		this.checkCommonErrors(normalizedSQL, errors, warnings);

		// Check for potential SQL injection patterns
		this.checkSecurityIssues(normalizedSQL, warnings);

		// Check for parameter placeholders
		this.checkParameterPlaceholders(normalizedSQL, warnings);

		return {
			valid: errors.length === 0,
			errors,
			warnings,
			normalizedSQL,
		};
	}

	private static normalizeSQL(sql: string): string {
		return sql
			.replace(/--.*$/gm, "") // Remove single-line comments
			.replace(/\/\*[\s\S]*?\*\//g, "") // Remove multi-line comments
			.replace(/\s+/g, " ") // Normalize whitespace
			.trim();
	}

	private static hasValidStructure(sql: string): boolean {
		const upperSQL = sql.toUpperCase();
		return upperSQL.includes("SELECT") && (upperSQL.includes("FROM") || upperSQL.includes("WITH"));
	}

	private static checkCommonErrors(sql: string, errors: string[], warnings: string[]): void {
		const upperSQL = sql.toUpperCase();

		// Check for unbalanced parentheses
		const openParens = (sql.match(/\(/g) || []).length;
		const closeParens = (sql.match(/\)/g) || []).length;
		if (openParens !== closeParens) {
			errors.push(`Unbalanced parentheses: ${openParens} opening, ${closeParens} closing`);
		}

		// Check for SELECT without FROM (except in subqueries)
		if (upperSQL.includes("SELECT") && !upperSQL.includes("FROM") && !upperSQL.includes("WITH")) {
			errors.push("SELECT statement without FROM clause");
		}

		// Check for common typos
		if (upperSQL.includes("FORM ")) {
			errors.push("Possible typo: 'FORM' instead of 'FROM'");
		}

		// Check for missing commas in SELECT lists
		const selectMatch = sql.match(/SELECT\s+(.+?)\s+FROM/i);
		if (selectMatch && selectMatch[1]) {
			const selectList = selectMatch[1];
			// Simple heuristic: check for column names without commas
			const columns = selectList.split(",").map((c) => c.trim());
			if (columns.length === 1 && selectList.includes(" ")) {
				warnings.push("SELECT list might be missing commas between columns");
			}
		}
	}

	private static checkSecurityIssues(sql: string, warnings: string[]): void {
		// Check for potentially dangerous patterns
		const dangerousPatterns = [
			/DROP\s+TABLE/i,
			/DELETE\s+FROM/i,
			/TRUNCATE/i,
			/ALTER\s+TABLE/i,
			/EXEC\s*\(/i,
			/EVAL\s*\(/i,
		];

		for (const pattern of dangerousPatterns) {
			if (pattern.test(sql)) {
				warnings.push(`Potentially dangerous SQL pattern detected: ${pattern}`);
			}
		}
	}

	private static checkParameterPlaceholders(sql: string, warnings: string[]): void {
		// Check for various parameter placeholder styles
		const placeholderPatterns = [
			/:\w+/g, // Named parameters (SQLite style)
			/\?\w+/g, // Named parameters (ODBC style)
			/\?/g, // Positional parameters
			/\$\d+/g, // PostgreSQL style
		];

		let hasPlaceholders = false;
		for (const pattern of placeholderPatterns) {
			const matches = sql.match(pattern);
			if (matches && matches.length > 0) {
				hasPlaceholders = true;
				break;
			}
		}

		if (!hasPlaceholders && sql.includes(":")) {
			warnings.push("SQL contains colons but no recognized parameter placeholders");
		}
	}
}
