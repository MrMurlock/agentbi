import type { ColumnSchema } from "../kernel/types";
import { IngestionError } from "../kernel/errors";

/** Normalizes an arbitrary header into a safe SQL identifier. */
export function normalizeIdentifier(name: string): string {
	const normalized = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/_{2,}/g, "_")
		.replace(/^_+|_+$/g, "");
	return normalized.length > 0 ? normalized : "col";
}

export type InferredType = "BOOLEAN" | "BIGINT" | "DOUBLE" | "VARCHAR";

const BOOLEAN_VALUES = new Set(["true", "false"]);

function parseNumeric(value: string): number | undefined {
	const trimmed = value.trim();
	if (trimmed === "") {
		return undefined;
	}
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed)) {
		return undefined;
	}
	// Round-trip guard: "0176" would lose its leading zero, so it stays a string.
	return String(parsed) === trimmed ? parsed : undefined;
}

function inferColumnType(values: string[]): InferredType {
	const meaningful = values.filter((value) => value !== "");
	if (meaningful.length === 0) {
		return "VARCHAR";
	}
	if (meaningful.every((value) => BOOLEAN_VALUES.has(value.trim().toLowerCase()))) {
		return "BOOLEAN";
	}
	const numbers = meaningful.map(parseNumeric);
	if (numbers.every((value) => value !== undefined)) {
		const nonUndefined = numbers.filter((value) => value !== undefined);
		const allIntegers = nonUndefined.every((value) => Number.isInteger(value));
		return allIntegers ? "BIGINT" : "DOUBLE";
	}
	return "VARCHAR";
}

function coerceValue(value: string, type: InferredType): string | number | boolean | null {
	if (value === "") {
		return null;
	}
	if (type === "BOOLEAN") {
		return value.trim().toLowerCase() === "true";
	}
	if (type === "BIGINT" || type === "DOUBLE") {
		return parseNumeric(value) ?? null;
	}
	return value;
}

export interface MappedData {
	columns: string[];
	rows: Record<string, unknown>[];
	schema: ColumnSchema[];
}

/**
 * Maps raw parsed rows onto safe column names (custom mapping first, then
 * normalization), infers one type per column, and coerces values accordingly.
 * Empty strings become null; unknown structures are supported (schema-agnostic).
 */
export function mapIngestedData(rawRows: Record<string, unknown>[], columnMapping?: Record<string, string>): MappedData {
	const rawColumns: string[] = [];
	for (const row of rawRows) {
		for (const key of Object.keys(row)) {
			if (!rawColumns.includes(key)) {
				rawColumns.push(key);
			}
		}
	}
	if (rawColumns.length === 0) {
		throw new IngestionError("Source data has no columns");
	}

	const columns = rawColumns.map((key) => {
		const custom = columnMapping?.[key];
		return custom !== undefined ? normalizeIdentifier(custom) : normalizeIdentifier(key);
	});

	const seen = new Set<string>();
	for (const column of columns) {
		if (seen.has(column)) {
			throw new IngestionError(`Column name collision after mapping: "${column}"`);
		}
		seen.add(column);
	}

	const stringRows = rawRows.map((row) => {
		const mapped: Record<string, string | null> = {};
		for (let index = 0; index < rawColumns.length; index += 1) {
			const sourceKey = rawColumns[index];
			const target = columns[index];
			if (sourceKey === undefined || target === undefined) {
				continue;
			}
			const value = row[sourceKey];
			if (value === null || value === undefined) {
				mapped[target] = null;
			} else {
				mapped[target] = String(value);
			}
		}
		return mapped;
	});

	const types = columns.map((column) => inferColumnType(stringRows.map((row) => row[column] ?? "")));
	const schema: ColumnSchema[] = columns.map((column, index) => ({
		name: column,
		type: types[index] ?? "VARCHAR",
	}));

	const rows: Record<string, unknown>[] = stringRows.map((row) => {
		const coerced: Record<string, unknown> = {};
		for (let index = 0; index < columns.length; index += 1) {
			const column = columns[index];
			const type = types[index];
			if (column === undefined || type === undefined) {
				continue;
			}
			const value = row[column];
			coerced[column] = value === null || value === undefined ? null : coerceValue(value, type);
		}
		return coerced;
	});

	return { columns, rows, schema };
}

/** Derives a table name from the source file name (normalized); a provided sheet is appended so multi-sheet workbooks never collide. Falls back to the base id. */
export function defaultTableName(source: { path?: string; sheet?: string }, baseId: string): string {
	if (source.path) {
		const fileName = source.path.split(/[\\/]/).pop() ?? "";
		const withoutExtension = fileName.replace(/\.[^.]+$/, "");
		if (withoutExtension.trim() !== "") {
			const base = normalizeIdentifier(withoutExtension);
			const sheet = source.sheet !== undefined && source.sheet.trim() !== "" ? normalizeIdentifier(source.sheet) : undefined;
			return sheet !== undefined ? `${base}_${sheet}` : base;
		}
	}
	return normalizeIdentifier(baseId);
}
