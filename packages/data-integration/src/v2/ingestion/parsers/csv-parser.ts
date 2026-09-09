import { IngestionError } from "../../kernel/errors";
import type { StructuredParser } from "../../kernel/parsers";
import type { StructuredSource } from "../../kernel/types";

/**
 * Parses CSV content (raw strings; empty fields become empty strings that the
 * schema mapper turns into null). Supports quoted fields with embedded commas,
 * doubled quotes, CRLF line endings, and a UTF-8 BOM.
 */
export function parseCsv(content: string): Record<string, unknown>[] {
	let text = content;
	if (text.charCodeAt(0) === 0xfeff) {
		text = text.slice(1);
	}

	const records = tokenizeCsv(text);
	if (records.length === 0) {
		return [];
	}

	const header = records[0];
	if (!header) {
		return [];
	}
	const columns = header.map((name) => name.trim());

	const rows: Record<string, unknown>[] = [];
	for (let index = 1; index < records.length; index += 1) {
		const record = records[index];
		if (!record || record.every((field) => field.trim() === "")) {
			continue;
		}
		const row: Record<string, unknown> = {};
		for (let column = 0; column < columns.length; column += 1) {
			const name = columns[column];
			if (name === undefined || name === "") {
				continue;
			}
			row[name] = record[column] ?? "";
		}
		rows.push(row);
	}
	return rows;
}

function tokenizeCsv(text: string): string[][] {
	const records: string[][] = [];
	let record: string[] = [];
	let field = "";
	let inQuotes = false;

	const pushField = () => {
		record.push(field);
		field = "";
	};
	const pushRecord = () => {
		if (record.length > 0 || field !== "") {
			pushField();
			records.push(record);
			record = [];
		}
	};

	for (let position = 0; position < text.length; position += 1) {
		const character = text[position];
		const next = text[position + 1];

		if (inQuotes) {
			if (character === '"' && next === '"') {
				field += '"';
				position += 1;
			} else if (character === '"') {
				inQuotes = false;
			} else {
				field += character;
			}
			continue;
		}

		if (character === '"') {
			inQuotes = true;
		} else if (character === ",") {
			pushField();
		} else if (character === "\n") {
			pushRecord();
		} else if (character === "\r") {
			if (next === "\n") {
				position += 1;
			}
			pushRecord();
		} else {
			field += character;
		}
	}
	pushRecord();

	return records;
}

export class CsvParser implements StructuredParser {
	readonly sourceTypes = ["csv"] as const;

	async parse(source: StructuredSource): Promise<Record<string, unknown>[]> {
		const content = await readSourceText(source);
		return parseCsv(content);
	}
}

export async function readSourceText(source: StructuredSource): Promise<string> {
	if (source.content !== undefined) {
		return source.content;
	}
	if (source.path !== undefined && source.path !== "") {
		try {
			return await Bun.file(source.path).text();
		} catch (error) {
			throw new IngestionError(`Failed to read source file "${source.path}"`, { cause: error });
		}
	}
	throw new IngestionError(`Structured source of type "${source.type}" requires "path" or "content"`);
}
